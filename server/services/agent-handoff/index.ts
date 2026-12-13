/**
 * Agent handoff: a workspace's webhook that receives a task to work on (for example a T3 Code webhook-triggered
 * task), signed with HMAC-SHA256. The agent reports back by commenting with its own personal API key.
 * Plan: docs/plans/2026-12-09-dot-connection.md (D7).
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { and, count, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { agentHandoff, agentWebhook, type AgentWebhookRow } from '~/server/database/schema/oauth'
import { recordTaskActivity } from '~/server/services/tasks/activity'
import { lockLiveTask } from '~/server/services/tasks/space'
import { task, taskProjectSettings } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { formatTaskKey } from '~/lib/tasks'
import { project } from '~/server/database/schema/feedback'
import { resolveProjectRole } from '~/server/utils/project-access'
import { lockMembership, lockProjectParents } from '~/server/services/oauth/membership-lock'
import { resolveTarget, safeHttpRequest, type ResolvedTarget } from '~/server/services/status/net'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { decryptSecret, encryptSecret, isSecretsConfigured } from '~/server/utils/secrets'
import { agentHandoffBlocker, agentHandoffBlockerText, buildAgentPrompt } from '~/lib/agent-prompt'
import {
  agentRuleOf,
  loadAgentPromptContext,
  loadPromptLinkedParts,
  type AgentPromptContext,
  type KnownPromptParts,
} from './prompt-context'

export const HANDOFF_EVENT = 'task.handoff'
export const HANDOFF_TIMEOUT_MS = 10_000
/** One handoff per task in this window, and this many per user per hour. */
export const HANDOFF_TASK_COOLDOWN_MS = 5 * 60_000
export const HANDOFF_USER_HOURLY_LIMIT = 30
const MAX_ERROR_LENGTH = 300

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const urlAad = (id: string) => `agent-webhook:${id}`
const secretAad = (id: string) => `agent-webhook-secret:${id}`

function fail(statusCode: number, code: string, message: string): never {
  throw createError({ statusCode, statusMessage: message, data: createErrorResponse(code, message) })
}

/** `AGENT_WEBHOOK_ALLOW_PRIVATE=true` lets the webhook reach private addresses (self-hosted agents on a LAN). */
export function agentWebhookPrivateAllowed(): boolean {
  return (process.env.AGENT_WEBHOOK_ALLOW_PRIVATE || '').trim().toLowerCase() === 'true'
}

/** An http(s) URL without credentials or fragment; https unless private targets are allowed. */
export function agentWebhookUrlProblem(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'Enter a full URL starting with https://'
  }
  if (url.username || url.password) return 'The URL must not contain a user name or password'
  if (url.protocol === 'https:') return null
  if (url.protocol === 'http:' && agentWebhookPrivateAllowed()) return null
  return 'The URL must start with https://'
}

function urlHintOf(value: string): string {
  const url = new URL(value)
  return `${url.host}${url.pathname.length > 1 ? '/…' : ''}`
}

export type AgentWebhookDto = {
  id: string
  name: string
  urlHint: string
  enabled: boolean
  lastStatus: number | null
  lastError: string | null
  lastDeliveredAt: string | null
  createdAt: string
  updatedAt: string
}

export function toAgentWebhookDto(row: AgentWebhookRow): AgentWebhookDto {
  return {
    id: row.id,
    name: row.name,
    urlHint: row.urlHint,
    enabled: row.enabled,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    lastDeliveredAt: row.lastDeliveredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function getAgentWebhook(organizationId: string): Promise<AgentWebhookRow | null> {
  const [row] = await db.select().from(agentWebhook).where(eq(agentWebhook.organizationId, organizationId)).limit(1)
  return row ?? null
}

function generateSigningSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`
}

function requireSecrets(): void {
  if (!isSecretsConfigured()) {
    fail(503, 'SERVICE_UNAVAILABLE', 'SECRETS_ENCRYPTION_KEY is not set, so webhooks cannot be stored')
  }
}

/**
 * Creates or updates the workspace's webhook. A new webhook (or `rotateSecret`) gets a fresh signing secret, which
 * is returned once as `secret`.
 */
export async function saveAgentWebhook(
  organizationId: string,
  actorUserId: string,
  input: { name?: string; url?: string; enabled?: boolean; rotateSecret?: boolean }
): Promise<{ webhook: AgentWebhookDto; secret: string | null }> {
  requireSecrets()
  if (input.url !== undefined) {
    const problem = agentWebhookUrlProblem(input.url)
    if (problem) fail(400, ErrorCode.VALIDATION_ERROR, problem)
  }
  const existing = await getAgentWebhook(organizationId)
  if (!existing) {
    if (!input.url) fail(400, ErrorCode.VALIDATION_ERROR, 'A webhook URL is required')
    const id = randomUUID()
    const secret = generateSigningSecret()
    const [row] = await db
      .insert(agentWebhook)
      .values({
        id,
        organizationId,
        name: input.name?.trim() || 'Agent',
        encryptedUrl: encryptSecret(input.url, urlAad(id)),
        urlHint: urlHintOf(input.url),
        encryptedSecret: encryptSecret(secret, secretAad(id)),
        enabled: input.enabled ?? true,
        createdByUserId: actorUserId,
      })
      .onConflictDoNothing({ target: agentWebhook.organizationId })
      .returning()
    if (!row) fail(409, ErrorCode.CONFLICT, 'The webhook was just created by someone else; reload')
    return { webhook: toAgentWebhookDto(row), secret }
  }
  const secret = input.rotateSecret ? generateSigningSecret() : null
  // One change at a time per webhook: the row is locked, so a concurrent edit, rotation or removal comes before or
  // after this one, and the secret returned is the one this write stored.
  const row = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: agentWebhook.id })
      .from(agentWebhook)
      .where(eq(agentWebhook.id, existing.id))
      .limit(1)
      .for('update')
    if (!locked) fail(409, ErrorCode.CONFLICT, 'The webhook was just removed by someone else; reload')
    const [updated] = await tx
      .update(agentWebhook)
      .set({
        ...(input.name !== undefined ? { name: input.name.trim() || 'Agent' } : {}),
        ...(input.url !== undefined
          ? { encryptedUrl: encryptSecret(input.url, urlAad(existing.id)), urlHint: urlHintOf(input.url) }
          : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(secret ? { encryptedSecret: encryptSecret(secret, secretAad(existing.id)) } : {}),
        updatedAt: new Date(),
      })
      .where(eq(agentWebhook.id, existing.id))
      .returning()
    return updated!
  })
  return { webhook: toAgentWebhookDto(row), secret }
}

export async function deleteAgentWebhook(organizationId: string): Promise<boolean> {
  const deleted = await db
    .delete(agentWebhook)
    .where(eq(agentWebhook.organizationId, organizationId))
    .returning({ id: agentWebhook.id })
  return deleted.length > 0
}

/** `sha256=<hex>` over `<timestamp>.<body>`. */
export function signHandoff(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`
}

/** For receivers (and tests): checks the signature and that the timestamp is within `toleranceSeconds`. */
export function verifyHandoffSignature(params: {
  secret: string
  timestamp: string
  body: string
  signature: string
  toleranceSeconds?: number
  now?: number
}): boolean {
  const seconds = Number(params.timestamp)
  if (!Number.isFinite(seconds)) return false
  const now = Math.floor((params.now ?? Date.now()) / 1000)
  if (Math.abs(now - seconds) > (params.toleranceSeconds ?? 300)) return false
  const expected = Buffer.from(signHandoff(params.secret, params.timestamp, params.body))
  const actual = Buffer.from(params.signature)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export type HandoffTask = {
  id: string
  key: string
  title: string
  description: string
  status: string
  priority: string
  dueDate: string | null
  url: string
  project: { id: string; name: string }
}

export type HandoffPayload = {
  type: typeof HANDOFF_EVENT
  id: string
  createdAt: string
  task: HandoffTask
  note: string | null
  requestedBy: { id: string; name: string }
  prompt: string
  reportBack: { method: 'POST'; url: string; body: { body: string }; auth: string }
}

/** `HandoffError` codes for the Start rule's reasons (personal and no webhook have their own paths). */
export const HANDOFF_BLOCKER_CODES = {
  personal: 'PERSONAL_TASK',
  done: 'TASK_DONE',
  blocked: 'TASK_BLOCKED',
  area: 'AGENT_AREA',
  no_webhook: 'NO_WEBHOOK',
} as const

/** The task's page, as the handoff and the prompt link it. */
export function taskPageUrl(baseUrl: string, key: string, projectId: string | null): string {
  const query = projectId ? `?project=${encodeURIComponent(projectId)}` : ''
  return `${baseUrl}/tasks/${encodeURIComponent(key)}${query}`
}

/** The task's comments route, where the agent reports back. */
export function taskCommentsUrl(baseUrl: string, space: string, key: string): string {
  return `${baseUrl}/api/tasks/projects/${encodeURIComponent(space)}/${encodeURIComponent(key)}/comments`
}

export function buildHandoffPayload(params: {
  deliveryId: string
  task: HandoffTask
  note: string | null
  requestedBy: { id: string; name: string }
  baseUrl: string
  /** Epic, labels, links (and what planning stages add), read with the task. */
  context?: AgentPromptContext
  /** An edited prompt for this handoff only; replaces the built one. */
  prompt?: string | null
}): HandoffPayload {
  const { task, note } = params
  const commentsUrl = taskCommentsUrl(params.baseUrl, task.project.id, task.key)
  const prompt =
    params.prompt?.trim() ||
    buildAgentPrompt({
      key: task.key,
      title: task.title,
      description: task.description,
      url: task.url,
      project: { name: task.project.name },
      commentsUrl,
      ...params.context,
      note: note ? { text: note, from: params.requestedBy.name } : null,
    })
  return {
    type: HANDOFF_EVENT,
    id: params.deliveryId,
    createdAt: new Date().toISOString(),
    task,
    note,
    requestedBy: params.requestedBy,
    prompt,
    reportBack: {
      method: 'POST',
      url: commentsUrl,
      body: { body: 'Markdown comment' },
      auth: "Authorization: Bearer <the agent's own Veerify personal API key>",
    },
  }
}

export type HandoffSender = (
  url: string,
  init: { body: string; headers: Record<string, string>; target?: ResolvedTarget }
) => Promise<{ status: number }>

const defaultSender: HandoffSender = async (url, init) => {
  const response = await safeHttpRequest(url, {
    method: 'POST',
    body: init.body,
    headers: init.headers,
    target: init.target,
    timeoutMs: HANDOFF_TIMEOUT_MS,
    maxRedirects: 0,
    maxBodyBytes: 0,
    allowPrivate: agentWebhookPrivateAllowed(),
  })
  return { status: response.statusCode }
}

let sender: HandoffSender = defaultSender
const defaultResolver = async (url: string): Promise<ResolvedTarget | undefined> =>
  resolveTarget(new URL(url).hostname, agentWebhookPrivateAllowed())
let resolver = defaultResolver

/** Tests only: replace the HTTP sender (null restores the SSRF-safe default; a test sender skips DNS). */
export function setHandoffSenderForTests(next: HandoffSender | null): void {
  sender = next ?? defaultSender
  resolver = next ? async () => undefined : defaultResolver
}

type Outcome = { ok: boolean; status: number | null; error: string | null }
type WebhookTarget = { url: string; secret: string }

/** The webhook's URL and secret, or why it cannot be used now (scheme rule as it is now, not as it was saved). */
function openWebhook(row: AgentWebhookRow): WebhookTarget | { error: string } {
  let url: string
  let secret: string
  try {
    url = decryptSecret(row.encryptedUrl, urlAad(row.id))
    secret = decryptSecret(row.encryptedSecret, secretAad(row.id))
  } catch {
    return { error: 'The webhook could not be decrypted; save it again' }
  }
  const problem = agentWebhookUrlProblem(url)
  if (problem) return { error: problem }
  return { url, secret }
}

/** Signs and POSTs a payload (to `target` when DNS was resolved beforehand). Never throws. */
async function postToWebhook(
  hook: WebhookTarget,
  payload: { id: string } & Record<string, unknown>,
  target?: ResolvedTarget
): Promise<Outcome> {
  const body = JSON.stringify(payload)
  const timestamp = String(Math.floor(Date.now() / 1000))
  try {
    const response = await sender(hook.url, {
      body,
      target,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Veerify-Webhooks/1.0',
        'x-veerify-event': String(payload.type ?? HANDOFF_EVENT),
        'x-veerify-delivery': payload.id,
        'x-veerify-timestamp': timestamp,
        'x-veerify-signature': signHandoff(hook.secret, timestamp, body),
      },
    })
    const ok = response.status >= 200 && response.status < 300
    return { ok, status: response.status, error: ok ? null : `The webhook answered HTTP ${response.status}` }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Request failed'
    return { ok: false, status: null, error: message.slice(0, MAX_ERROR_LENGTH) }
  }
}

async function recordWebhookOutcome(webhookId: string, outcome: Outcome): Promise<void> {
  await db
    .update(agentWebhook)
    .set({
      lastStatus: outcome.status,
      lastError: outcome.error,
      ...(outcome.ok ? { lastDeliveredAt: new Date() } : {}),
    })
    .where(eq(agentWebhook.id, webhookId))
}

/** Delivers a payload to a webhook row (the test ping). Never throws: returns the outcome. */
export async function deliverToWebhook(
  row: AgentWebhookRow,
  payload: { id: string } & Record<string, unknown>
): Promise<Outcome> {
  const hook = openWebhook(row)
  const outcome = 'error' in hook ? { ok: false, status: null, error: hook.error } : await postToWebhook(hook, payload)
  await recordWebhookOutcome(row.id, outcome)
  return outcome
}

export class HandoffError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'HandoffError'
    this.code = code
  }
}

/**
 * Hands a project task to the workspace's agent webhook. The caller has already checked that the user may open the
 * task. On success the task gets a `handed_to_agent` activity entry; every attempt is logged in `agent_handoff`.
 */
export async function handOffTask(params: {
  organizationId: string
  task: HandoffTask
  userId: string
  userName: string
  grantId: string | null
  note: string | null
  /** An edited prompt (the panel's Edit): sent instead of the built one, for this handoff only. */
  prompt?: string | null
  baseUrl: string
  /**
   * Runs inside the reservation transaction and again inside the send transaction, after their locks: the caller
   * re-checks (and share-locks) its credential. Throwing aborts the handoff before anything is sent.
   */
  authorize?: (tx: Tx) => Promise<void>
  /**
   * A token expiry check: runs in the reservation transaction right after the attempt is inserted (so an attempt whose
   * insert waited past expiry is rolled back and never counts toward the hourly limit), and in the send transaction
   * after every lock wait, right before the POST.
   */
  beforeSend?: () => void
}): Promise<{ deliveryId: string; webhook: string; status: number | null }> {
  const noWebhook = () =>
    new HandoffError(
      'NO_WEBHOOK',
      'No agent webhook is set up for this workspace. A workspace admin can add one in Workspace settings → Integrations.'
    )
  if (!(await getAgentWebhook(params.organizationId))?.enabled) throw noWebhook()
  const since = (ms: number) => new Date(Date.now() - ms)
  const deliveryId = randomUUID()

  /**
   * The task as it is now, where the user may still hand it off: live, in the same project of this workspace with
   * Tasks on, and the user still a member. With `lock`, the task row is share-locked (it cannot move or change until
   * the transaction ends) and so are the user's memberships.
   */
  let linked: Pick<KnownPromptParts, 'needs' | 'unlocks' | 'area'> | undefined
  const readLive = async (tx: Tx, lock: boolean): Promise<{ live: HandoffTask; context: AgentPromptContext }> => {
    const where = and(eq(task.id, params.task.id), eq(task.projectId, params.task.project.id), isNull(task.deletedAt))
    // The project before the task, the order a project deletion takes them in, so the two never deadlock.
    if (lock) await lockProjectParents(tx, params.task.project.id)
    const [taskRow] = lock
      ? await tx.select().from(task).where(where).limit(1).for('share')
      : await tx.select().from(task).where(where).limit(1)
    if (!taskRow) throw new HandoffError('TASK_NOT_FOUND', 'The task is no longer available.')
    await lockMembership(tx, params.userId, params.task.project.id)
    const [proj] = await tx.select().from(project).where(eq(project.id, params.task.project.id)).limit(1)
    if (
      !proj ||
      proj.organizationId !== params.organizationId ||
      !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled') ||
      !(await resolveProjectRole(proj, params.userId, tx))
    ) {
      throw new HandoffError('TASK_NOT_FOUND', 'The task is no longer available.')
    }
    const [settings] = await tx
      .select({ key: taskProjectSettings.key })
      .from(taskProjectSettings)
      .where(eq(taskProjectSettings.projectId, proj.id))
      .limit(1)
    if (!settings) throw new HandoffError('TASK_NOT_FOUND', 'The task is no longer available.')
    // The rule the panel shows Start by (`agentHandoffBlocker`), on the row as it is now; the webhook is checked apart.
    const blocker = agentHandoffBlocker({
      personal: false,
      status: taskRow.status,
      webhookActive: true,
      ...(await agentRuleOf(taskRow, tx)),
    })
    if (blocker) throw new HandoffError(HANDOFF_BLOCKER_CODES[blocker], agentHandoffBlockerText(blocker))
    const key = formatTaskKey(settings.key, taskRow.number)
    // Only the send needs the prompt's context; the reservation only checks.
    const context = lock ? await loadAgentPromptContext(taskRow, settings.key, tx, undefined, linked) : {}
    const live: HandoffTask = {
      id: taskRow.id,
      key,
      title: taskRow.title,
      description: taskRow.description,
      status: taskRow.status,
      priority: taskRow.priority,
      dueDate: taskRow.dueDate ?? null,
      url: taskPageUrl(params.baseUrl, key, proj.id),
      project: { id: proj.id, name: proj.name },
    }
    return { live, context }
  }

  // Reserve the attempt first (status `sending`), under locks per task and per user, so parallel calls cannot all
  // pass the cooldown and the hourly limit and start several agent runs.
  const webhook = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`agent-handoff:task:${params.task.id}`}, 0))`)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`agent-handoff:user:${params.userId}`}, 0))`)
    await params.authorize?.(tx)
    await readLive(tx, false)
    const [hook] = await tx
      .select()
      .from(agentWebhook)
      .where(eq(agentWebhook.organizationId, params.organizationId))
      .limit(1)
    if (!hook || !hook.enabled) throw noWebhook()
    const [recentForTask] = await tx
      .select({ value: count() })
      .from(agentHandoff)
      .where(
        and(
          eq(agentHandoff.taskId, params.task.id),
          inArray(agentHandoff.status, ['delivered', 'sending']),
          gt(agentHandoff.createdAt, since(HANDOFF_TASK_COOLDOWN_MS))
        )
      )
    if ((recentForTask?.value ?? 0) > 0) {
      throw new HandoffError('TOO_SOON', 'This task was handed to an agent in the last 5 minutes.')
    }
    const [recentForUser] = await tx
      .select({ value: count() })
      .from(agentHandoff)
      .where(and(eq(agentHandoff.userId, params.userId), gt(agentHandoff.createdAt, since(3600_000))))
    if ((recentForUser?.value ?? 0) >= HANDOFF_USER_HOURLY_LIMIT) {
      throw new HandoffError('RATE_LIMITED', `At most ${HANDOFF_USER_HOURLY_LIMIT} handoffs per hour.`)
    }
    await tx.insert(agentHandoff).values({
      id: deliveryId,
      taskId: params.task.id,
      projectId: params.task.project.id,
      userId: params.userId,
      grantId: params.grantId,
      status: 'sending',
    })
    // The insert can wait (on the user's row, for one); a credential that expired meanwhile rolls the attempt back.
    params.beforeSend?.()
    return hook
  })

  const settle = async (outcome: Outcome) => {
    await db.transaction(async (tx) => {
      // Workspace, project and task before the attempt row, the order a project deletion takes them in (it cascades
      // into the attempt): otherwise holding the attempt while waiting for the task can deadlock with it. A project
      // deleted meanwhile took the attempt with it; nothing is left to settle.
      if (!(await lockProjectParents(tx, params.task.project.id))) return
      // The task may have been deleted meanwhile: then only the log row remains.
      const live = outcome.ok ? await lockLiveTask(tx, params.task.project.id, params.task.id).catch(() => null) : null
      await tx
        .update(agentHandoff)
        .set({ status: outcome.ok ? 'delivered' : 'failed', responseStatus: outcome.status, error: outcome.error })
        .where(eq(agentHandoff.id, deliveryId))
      if (outcome.ok) {
        if (live) {
          await recordTaskActivity(tx, params.task.id, params.userId, [
            { kind: 'handed_to_agent', data: { agent: webhook.name, deliveryId } },
          ])
        }
      }
    })
  }

  // DNS first, outside any transaction: the POST below connects to this checked, pinned address.
  const opened = openWebhook(webhook)
  const hookTarget = 'error' in opened ? null : opened
  let target: ResolvedTarget | undefined
  let early: Outcome | null = 'error' in opened ? { ok: false, status: null, error: opened.error } : null
  if (hookTarget) {
    try {
      target = await resolver(hookTarget.url)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'could not resolve the webhook'
      early = { ok: false, status: null, error: message.slice(0, MAX_ERROR_LENGTH) }
    }
  }
  if (early || !hookTarget) {
    const failed = early ?? { ok: false, status: null, error: 'The webhook could not be used' }
    await settle(failed)
    await recordWebhookOutcome(webhook.id, failed)
    throw new HandoffError('DELIVERY_FAILED', failed.error ?? 'The webhook did not accept the task')
  }

  // The authorization point. In one transaction, after the DNS wait: the credential (caller), the task and the
  // user's access to it, and the workspace webhook (still on, still the URL and secret resolved above) are read again
  // and share-locked, and the POST starts inside it. A disconnect, a token revocation, a task move, a removed member
  // or a webhook change that completes therefore comes before the POST (and stops it), never between check and send.
  let outcome: Outcome
  try {
    // Needs, unlocks and area read through the pool before the transaction holds a connection (the prompt text only;
    // the Start rule is checked on the locked row inside).
    const [before] = await db.select().from(task).where(eq(task.id, params.task.id)).limit(1)
    linked = before ? await loadPromptLinkedParts(before, params.userId) : undefined
    outcome = await db.transaction(async (tx) => {
      await params.authorize?.(tx)
      const { live: current, context } = await readLive(tx, true)
      const [hook] = await tx
        .select()
        .from(agentWebhook)
        .where(eq(agentWebhook.organizationId, params.organizationId))
        .limit(1)
        .for('share')
      if (!hook || !hook.enabled) throw noWebhook()
      if (
        hook.id !== webhook.id ||
        hook.encryptedUrl !== webhook.encryptedUrl ||
        hook.encryptedSecret !== webhook.encryptedSecret
      ) {
        throw new HandoffError('WEBHOOK_CHANGED', 'The agent webhook was changed meanwhile. Try again.')
      }
      // The payload is built from the rows locked here, not from what the caller read before waiting.
      const payload = buildHandoffPayload({
        deliveryId,
        task: current,
        note: params.note,
        requestedBy: { id: params.userId, name: params.userName },
        baseUrl: params.baseUrl,
        context,
        prompt: params.prompt,
      })
      params.beforeSend?.()
      return await postToWebhook(hookTarget, payload, target)
    })
  } catch (error) {
    // Refused at the final check: nothing was sent.
    const message = error instanceof Error ? error.message : 'The handoff was refused'
    await db
      .update(agentHandoff)
      .set({ status: 'failed', error: message.slice(0, MAX_ERROR_LENGTH) })
      .where(eq(agentHandoff.id, deliveryId))
    throw error
  }
  await settle(outcome)
  await recordWebhookOutcome(webhook.id, outcome)
  if (!outcome.ok) throw new HandoffError('DELIVERY_FAILED', outcome.error ?? 'The webhook did not accept the task')
  return { deliveryId, webhook: webhook.name, status: outcome.status }
}

/** Sends a signed test event (`type: ping`) to the workspace's webhook. */
export async function testAgentWebhook(organizationId: string) {
  const webhook = await getAgentWebhook(organizationId)
  if (!webhook) fail(404, ErrorCode.NOT_FOUND, 'No agent webhook is set up')
  return await deliverToWebhook(webhook, { type: 'ping', id: randomUUID(), createdAt: new Date().toISOString() })
}
