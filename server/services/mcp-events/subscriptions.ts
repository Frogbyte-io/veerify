/**
 * MCP Events on the OAuth connection: `events/list`, `events/subscribe`, `events/unsubscribe`
 * (https://developers.openai.com/plugins/build/mcp-events, draft
 * https://github.com/modelcontextprotocol/experimental-ext-triggers-events). Webhook delivery only. A subscription
 * belongs to the user and client of the grant; its id is derived from (user, client, URL, name, arguments).
 */
import { createHash, randomBytes } from 'node:crypto'
import { and, asc, count, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { listAccessibleProjectsForUser, resolveProjectRole } from '~/server/utils/project-access'
import { lockMembership } from '~/server/services/oauth/membership-lock'
import { isModuleEnabled } from '~/lib/modules'
import { db } from '~/server/database/drizzle'
import { oauthEventSubscription, oauthGrant } from '~/server/database/schema/oauth'
import { grantCoversProject } from '~/server/services/oauth/grant-projects'
import { project } from '~/server/database/schema/feedback'
import type { ModuleKey } from '~/lib/modules'
import { resolveTarget, safeHttpRequest, type ResolvedTarget } from '~/server/services/status/net'
import { decryptSecret, encryptSecret } from '~/server/utils/secrets'
import {
  requireGrantProject,
  requireLiveGrant,
  requireLiveToken,
  type ConnectionContext,
} from '~/server/mcp/connection/context'
import { canonicalJson, findMcpEvent, MCP_EVENTS, type McpEventDefinition } from './catalog'
import { decodeWebhookSecret, signatureHeader } from './signing'

export const DEFAULT_TTL_MS = 24 * 3600_000
export const MAX_TTL_MS = 7 * 24 * 3600_000
export const MIN_TTL_MS = 60_000
export const MAX_SUBSCRIPTIONS_PER_GRANT = 50
/** After a re-subscribe with a new secret, the old one also signs for this long. */
export const SECRET_ROTATION_GRACE_MS = 10 * 60_000
export const CALLBACK_TIMEOUT_MS = 10_000

/** JSON-RPC error codes: ChatGPT's doc for the callback, the draft for the rest. */
export const EVENT_ERRORS = {
  invalidParams: -32602,
  callback: -32015,
  notFound: -32023,
  forbidden: -32024,
  exhausted: -32025,
  unsupported: -32026,
} as const

export class McpEventError extends Error {
  readonly code: number
  readonly data?: Record<string, unknown>
  constructor(code: number, message: string, data?: Record<string, unknown>) {
    super(message)
    this.name = 'McpEventError'
    this.code = code
    this.data = data
  }
}

export type EventSender = (
  url: string,
  init: { body: string; headers: Record<string, string>; target?: ResolvedTarget }
) => Promise<{ status: number; body: string }>

/** Public addresses only, socket pinned to the checked address, no redirects, 10 s. */
const defaultSender: EventSender = async (url, init) => {
  const response = await safeHttpRequest(url, {
    method: 'POST',
    body: init.body,
    headers: init.headers,
    timeoutMs: CALLBACK_TIMEOUT_MS,
    maxRedirects: 0,
    maxBodyBytes: 4096,
    allowPrivate: false,
    target: init.target,
  })
  return { status: response.statusCode, body: response.body }
}

let sender: EventSender = defaultSender
/** Resolves and checks a callback host before authorization (tests replace it with the callback check). */
let resolver: (url: string) => Promise<ResolvedTarget | undefined> = async (url) =>
  resolveTarget(new URL(url).hostname, false)
export function eventResolver() {
  return resolver
}
/** Tests only: replace the HTTP sender (null restores the SSRF-safe default). */
export function setEventSenderForTests(next: EventSender | null): void {
  sender = next ?? defaultSender
}
export function eventSender(): EventSender {
  return sender
}

/** https, no credentials or fragment, and a host that resolves only to public addresses. */
export async function assertPublicCallback(raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || raw.length > 2000) {
    throw new McpEventError(EVENT_ERRORS.invalidParams, 'delivery.url must be an https URL')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new McpEventError(EVENT_ERRORS.invalidParams, 'delivery.url must be an https URL')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new McpEventError(EVENT_ERRORS.invalidParams, 'delivery.url must be an https URL without credentials')
  }
  try {
    await resolveTarget(url.hostname, false)
  } catch (error) {
    throw new McpEventError(EVENT_ERRORS.invalidParams, 'delivery.url must resolve to a public address', {
      reason: 'callback_not_allowed',
      detail: error instanceof Error ? error.message : 'refused',
    })
  }
  return url.toString()
}

let callbackCheck: (raw: unknown) => Promise<string> = assertPublicCallback
/** Tests only: replace the callback address check (null restores the real one). */
export function setCallbackCheckForTests(next: ((raw: unknown) => Promise<string>) | null): void {
  callbackCheck = next ?? assertPublicCallback
  resolver = next ? async () => undefined : async (url) => resolveTarget(new URL(url).hostname, false)
}

const MODULE_BY_SCOPE: Record<string, ModuleKey> = {
  'inbox:read': 'supportEnabled',
  'tasks:read': 'tasksEnabled',
  'feedback:read': 'feedbackEnabled',
}

function requireEvent(ctx: ConnectionContext, name: unknown): McpEventDefinition {
  const definition = findMcpEvent(name)
  if (!definition) throw new McpEventError(EVENT_ERRORS.notFound, 'Unknown event', { kind: 'event', name })
  if (!ctx.grant.scopes.includes(definition.scope)) {
    throw new McpEventError(EVENT_ERRORS.forbidden, `This connection was not granted ${definition.scope}`, {
      reason: 'missing_scope',
      scope: definition.scope,
    })
  }
  return definition
}

/** Validated arguments, with `project` turned into the project id (it must be one of the grant's, with the tool on). */
async function normalizeArguments(
  ctx: ConnectionContext,
  definition: McpEventDefinition,
  raw: unknown
): Promise<Record<string, unknown>> {
  const parsed = definition.arguments.safeParse(raw ?? {})
  if (!parsed.success) {
    throw new McpEventError(EVENT_ERRORS.invalidParams, parsed.error.issues.map((i) => i.message).join('; '))
  }
  const args = { ...parsed.data }
  if (typeof args.project === 'string') {
    try {
      const { project } = await requireGrantProject(ctx, args.project, MODULE_BY_SCOPE[definition.scope]!)
      args.project = project.id
    } catch {
      throw new McpEventError(EVENT_ERRORS.forbidden, 'That project is not available to this connection', {
        reason: 'project_not_allowed',
      })
    }
  }
  return args
}

export function subscriptionId(key: {
  userId: string
  clientId: string
  url: string
  name: string
  args: Record<string, unknown>
}): string {
  const digest = createHash('sha256')
    .update(canonicalJson([key.userId, key.clientId, key.url, key.name, key.args]))
    .digest('hex')
  return `sub_${digest.slice(0, 32)}`
}

const secretAad = (id: string) => `mcp-event:${id}`

export function encryptEventSecret(id: string, secret: string): string {
  return encryptSecret(secret, secretAad(id))
}
export function decryptEventSecret(id: string, payload: string): string {
  return decryptSecret(payload, secretAad(id))
}

/** POSTs the signed challenge and requires `{ "challenge": <same> }` back with a 2xx. */
async function verifyCallback(url: string, id: string, key: Buffer): Promise<void> {
  const challenge = randomBytes(24).toString('base64url')
  const body = JSON.stringify({ type: 'verification', challenge })
  const webhookId = `msg_verification_${randomBytes(8).toString('hex')}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  let response: { status: number; body: string }
  try {
    response = await sender(url, {
      body,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Veerify-MCP-Events/1.0',
        'webhook-id': webhookId,
        'webhook-timestamp': timestamp,
        'webhook-signature': signatureHeader([key], webhookId, timestamp, body),
        'x-mcp-subscription-id': id,
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'request failed'
    throw new McpEventError(EVENT_ERRORS.callback, 'The callback could not be reached', {
      reason: /within|timed out/i.test(message) ? 'timeout' : 'connection_refused',
    })
  }
  if (response.status < 200 || response.status >= 300) {
    throw new McpEventError(EVENT_ERRORS.callback, `The callback answered HTTP ${response.status}`, {
      reason: response.status >= 500 ? 'http_5xx' : 'http_4xx',
    })
  }
  let echoed: unknown
  try {
    echoed = (JSON.parse(response.body) as { challenge?: unknown }).challenge
  } catch {
    echoed = null
  }
  if (echoed !== challenge) {
    throw new McpEventError(EVENT_ERRORS.callback, 'The callback did not echo the challenge', {
      reason: 'challenge_failed',
    })
  }
}

export function listEvents(ctx: ConnectionContext) {
  return {
    events: MCP_EVENTS.filter((event) => ctx.grant.scopes.includes(event.scope)).map((event) => ({
      name: event.name,
      description: event.description,
      delivery: ['webhook'],
      inputSchema: event.inputSchema,
      payloadSchema: event.payloadSchema,
    })),
  }
}

type SubscribeParams = {
  name?: unknown
  arguments?: unknown
  delivery?: { mode?: unknown; url?: unknown; secret?: unknown }
  cursor?: unknown
  ttlMs?: unknown
}

export async function subscribe(ctx: ConnectionContext, params: SubscribeParams) {
  await requireLiveGrant(ctx).catch(() => {
    throw new McpEventError(EVENT_ERRORS.forbidden, 'This connection was disconnected', { reason: 'revoked' })
  })
  const definition = requireEvent(ctx, params.name)
  const args = await normalizeArguments(ctx, definition, params.arguments)
  const delivery = params.delivery ?? {}
  if (delivery.mode !== 'webhook') {
    throw new McpEventError(EVENT_ERRORS.unsupported, 'Only webhook delivery is supported', {
      feature: 'deliveryMode',
      value: delivery.mode ?? null,
    })
  }
  const key = decodeWebhookSecret(delivery.secret)
  if (!key) {
    throw new McpEventError(EVENT_ERRORS.invalidParams, 'delivery.secret must be a whsec_ secret of 24–64 bytes')
  }
  const url = await callbackCheck(delivery.url)
  const id = subscriptionId({ userId: ctx.user.id, clientId: ctx.grant.clientId, url, name: definition.name, args })

  // No delivery before the callback proves it is the subscriber's.
  await verifyCallback(url, id, key)

  const requested = params.ttlMs
  const ttl =
    typeof requested === 'number' && Number.isFinite(requested)
      ? Math.min(Math.max(requested, MIN_TTL_MS), MAX_TTL_MS)
      : requested === null
        ? MAX_TTL_MS
        : DEFAULT_TTL_MS
  const secret = delivery.secret as string

  // After the (slow, external) challenge: one short transaction re-checks the grant as it is now, takes the quota
  // under a lock per grant, and writes. A request from a grant revoked meanwhile (e.g. a reconnect) changes nothing.
  const refreshBefore = await db.transaction(async (tx) => {
    const [grant] = await tx
      .select()
      .from(oauthGrant)
      .where(and(eq(oauthGrant.id, ctx.grant.id), isNull(oauthGrant.revokedAt)))
      .limit(1)
      .for('share')
    if (!grant) {
      throw new McpEventError(EVENT_ERRORS.forbidden, 'This connection was disconnected', { reason: 'revoked' })
    }
    // The token this request was made with must still be live: a grant widened during the challenge ended it.
    await requireLiveToken(ctx, tx).catch(() => {
      throw new McpEventError(EVENT_ERRORS.forbidden, 'This access token is no longer valid', {
        reason: 'token_renewed',
      })
    })
    if (!grant.scopes.includes(definition.scope)) {
      throw new McpEventError(EVENT_ERRORS.forbidden, `This connection was not granted ${definition.scope}`, {
        reason: 'missing_scope',
        scope: definition.scope,
      })
    }
    if (typeof args.project === 'string' && !grantCoversProject(grant, args.project)) {
      throw new McpEventError(EVENT_ERRORS.forbidden, 'That project is not available to this connection', {
        reason: 'project_not_allowed',
      })
    }
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`mcp-events:grant:${grant.id}`}, 0))`)
    const [existing] = await tx
      .select()
      .from(oauthEventSubscription)
      .where(eq(oauthEventSubscription.id, id))
      .limit(1)
      .for('update')
    // Again after the quota and subscription waits, with a share lock until the write commits.
    const tokenExpiresAt = await requireLiveToken(ctx, tx, { lock: true }).catch(() => {
      throw new McpEventError(EVENT_ERRORS.forbidden, 'This access token is no longer valid', {
        reason: 'token_renewed',
      })
    })
    // Project access as it is now, after the callback challenge and the waits above, with each project's memberships
    // share-locked (in id order) until the write commits: a project the user lost is neither snapshotted nor accepted
    // as the filter. A filtered subscription also needs its tool on. Delivery re-checks all of this too.
    const filter = typeof args.project === 'string' ? args.project : null
    const openable = new Set<string>()
    // Candidates from the locked grant row as it is now: with All projects, the projects the user can open now (a
    // workspace joined during the challenge counts), otherwise its own list. A grant widened since the token was
    // issued ended that token (checked above), so the row never grants more than the request was issued with.
    const pool = grant.allProjects
      ? (await listAccessibleProjectsForUser(ctx.user.id, { includeWorkspace: true, executor: tx })).map((p) => p.id)
      : grant.projectIds
    const candidates = [...new Set(pool)].filter((projectId) => !filter || projectId === filter).sort()
    for (const projectId of candidates) {
      await lockMembership(tx, ctx.user.id, projectId)
      const [row] = await tx.select().from(project).where(eq(project.id, projectId)).limit(1)
      if (!row || !(await resolveProjectRole(row, ctx.user.id, tx))) continue
      if (
        filter &&
        !isModuleEnabled(row.settings as Record<string, unknown> | null, MODULE_BY_SCOPE[definition.scope]!)
      ) {
        continue
      }
      openable.add(projectId)
    }
    if (filter && !openable.has(filter)) {
      throw new McpEventError(EVENT_ERRORS.forbidden, 'That project is not available to this connection', {
        reason: 'project_not_allowed',
      })
    }
    // The token has not expired during those waits.
    if (tokenExpiresAt && tokenExpiresAt.getTime() <= Date.now()) {
      throw new McpEventError(EVENT_ERRORS.forbidden, 'This access token is no longer valid', {
        reason: 'token_renewed',
      })
    }
    const now = new Date()
    // What the connection could see when the client (re)subscribed; a later wider grant needs a new subscribe.
    // With "All projects" that is every project the user could open at this (re)subscribe; projects added later
    // join at the next renewal, which then starts a new generation like any other widening.
    // A subscription filtered to one project snapshots only that project (and never Personal), so an unrelated
    // project joining the grant does not count as widening it.
    const projectIds = candidates.filter((projectId) => openable.has(projectId))
    const includePersonal = !filter && grant.includePersonal && ctx.grant.includePersonal
    // A new, reactivated, expired or rebound subscription starts a new generation: only events from now on, no
    // deliveries queued for the earlier one, and no signing grace for the earlier secret. So does a renewal that
    // widens the snapshot (e.g. a project restored to the grant): events from the time it was excluded, queued or
    // produced late, are never delivered under the wider snapshot.
    const widened =
      Boolean(existing) &&
      (projectIds.some((projectId) => !existing!.projectIds.includes(projectId)) ||
        (includePersonal && !existing!.includePersonal))
    const restart =
      !existing ||
      !existing.active ||
      existing.grantId !== grant.id ||
      existing.refreshBefore.getTime() <= now.getTime() ||
      widened
    if (restart) {
      const [active] = await tx
        .select({ n: count() })
        .from(oauthEventSubscription)
        .where(
          and(
            eq(oauthEventSubscription.grantId, grant.id),
            eq(oauthEventSubscription.active, true),
            gt(oauthEventSubscription.refreshBefore, now),
            // A renewal replaces this row: it never needs a second slot.
            ne(oauthEventSubscription.id, id)
          )
        )
      if (Number(active?.n ?? 0) >= MAX_SUBSCRIPTIONS_PER_GRANT) {
        throw new McpEventError(EVENT_ERRORS.exhausted, 'Too many subscriptions on this connection', {
          limit: 'subscriptions',
          max: MAX_SUBSCRIPTIONS_PER_GRANT,
        })
      }
    }
    let previous: { encryptedPreviousSecret: string | null; previousSecretUntil: Date | null } = {
      encryptedPreviousSecret: null,
      previousSecretUntil: null,
    }
    if (existing && !restart) {
      const oldSecret = (() => {
        try {
          return decryptEventSecret(id, existing.encryptedSecret)
        } catch {
          return null
        }
      })()
      previous =
        oldSecret && oldSecret !== secret
          ? {
              encryptedPreviousSecret: existing.encryptedSecret,
              previousSecretUntil: new Date(now.getTime() + SECRET_ROTATION_GRACE_MS),
            }
          : {
              encryptedPreviousSecret: existing.encryptedPreviousSecret,
              previousSecretUntil: existing.previousSecretUntil,
            }
    }
    const refreshBefore = new Date(now.getTime() + ttl)
    const values = {
      grantId: grant.id,
      ...(restart ? { activeSince: now, generation: (existing?.generation ?? 0) + 1 } : {}),
      projectIds,
      includePersonal,
      encryptedSecret: encryptEventSecret(id, secret),
      ...previous,
      refreshBefore,
      active: true,
      disabledReason: null,
      updatedAt: now,
    }
    await tx
      .insert(oauthEventSubscription)
      .values({
        id,
        userId: ctx.user.id,
        clientId: ctx.grant.clientId,
        name: definition.name,
        arguments: args,
        callbackUrl: url,
        ...values,
      })
      .onConflictDoUpdate({ target: oauthEventSubscription.id, set: values })
    // Last, after the write's own lock waits (e.g. its user foreign key): a token that expired meanwhile rolls the
    // subscription back.
    if (tokenExpiresAt && tokenExpiresAt.getTime() <= Date.now()) {
      throw new McpEventError(EVENT_ERRORS.forbidden, 'This access token is no longer valid', {
        reason: 'token_renewed',
      })
    }
    return refreshBefore
  })
  // No replay: events are delivered from now on.
  return { id, refreshBefore: refreshBefore.toISOString(), cursor: null, truncated: false }
}

/**
 * The ids `unsubscribe` may mean: its arguments as subscribe stored them, without requiring current access to the
 * project (a user who lost access, or a tool switched off, must still be able to stop a subscription). A project
 * argument is matched against the grant's own projects by id or slug.
 */
async function unsubscribeIds(
  ctx: ConnectionContext,
  definition: McpEventDefinition,
  raw: unknown,
  url: string
): Promise<string[]> {
  const parsed = definition.arguments.safeParse(raw ?? {})
  if (!parsed.success) return []
  const args = { ...parsed.data }
  const key = (a: Record<string, unknown>) =>
    subscriptionId({ userId: ctx.user.id, clientId: ctx.grant.clientId, url, name: definition.name, args: a })
  if (typeof args.project !== 'string') return [key(args)]
  const wanted = args.project
  const named = or(eq(project.id, wanted), eq(project.slug, wanted))
  // "All projects" covers projects the user can no longer open too (their subscriptions must still be endable).
  const candidates = ctx.grant.allProjects
    ? await db.select({ id: project.id }).from(project).where(named)
    : ctx.grant.projectIds.length
      ? await db
          .select({ id: project.id })
          .from(project)
          .where(and(inArray(project.id, ctx.grant.projectIds), named))
      : []
  // An exact project id wins; a slug that names several projects must not end subscriptions in several workspaces.
  const exact = candidates.find((candidate) => candidate.id === wanted)
  if (exact) return [key({ ...args, project: exact.id })]
  const keys = candidates.map((candidate) => key({ ...args, project: candidate.id }))
  if (keys.length <= 1) return keys
  const live = await db
    .select({ id: oauthEventSubscription.id })
    .from(oauthEventSubscription)
    .where(and(inArray(oauthEventSubscription.id, keys), eq(oauthEventSubscription.active, true)))
  if (live.length > 1) {
    throw new McpEventError(
      EVENT_ERRORS.invalidParams,
      'That project name matches subscriptions in more than one workspace. Pass the project id.'
    )
  }
  return live.map((row) => row.id)
}

/** Idempotent: an unknown key is fine. */
export async function unsubscribe(ctx: ConnectionContext, params: SubscribeParams) {
  const tokenGone = () =>
    new McpEventError(EVENT_ERRORS.forbidden, 'This access token is no longer valid', { reason: 'token_renewed' })
  await requireLiveToken(ctx).catch(() => {
    throw tokenGone()
  })
  const definition = findMcpEvent(params.name)
  if (!definition) return {}
  let url: string
  try {
    url = new URL(String(params.delivery?.url ?? '')).toString()
  } catch {
    return {}
  }
  const ids = await unsubscribeIds(ctx, definition, params.arguments, url)
  if (!ids.length) return {}
  // Lock order: grant, subscription, token. The token is checked last, after every wait (e.g. behind an event POST
  // holding the subscription), so a request whose token was revoked meanwhile changes nothing.
  // Only this connection's own subscription (a request from a replaced grant leaves the new one alone).
  // Deactivated, not deleted: the row keeps its generation, so a later re-subscribe starts a newer one and nothing
  // queued for this activation can be sent under it.
  await db.transaction(async (tx) => {
    await tx.select({ id: oauthGrant.id }).from(oauthGrant).where(eq(oauthGrant.id, ctx.grant.id)).for('share')
    const rows = await tx
      .select({ id: oauthEventSubscription.id })
      .from(oauthEventSubscription)
      .where(
        and(
          inArray(oauthEventSubscription.id, ids),
          eq(oauthEventSubscription.userId, ctx.user.id),
          eq(oauthEventSubscription.grantId, ctx.grant.id)
        )
      )
      .orderBy(asc(oauthEventSubscription.id))
      .for('update')
    const expiresAt = await requireLiveToken(ctx, tx, { lock: true }).catch(() => {
      throw tokenGone()
    })
    if (!rows.length) return
    await tx
      .update(oauthEventSubscription)
      .set({ active: false, disabledReason: 'unsubscribed', updatedAt: new Date() })
      .where(
        inArray(
          oauthEventSubscription.id,
          rows.map((row) => row.id)
        )
      )
    // The update can wait (a table lock taken for maintenance, for one): a token that expired meanwhile rolls it back.
    if (expiresAt && expiresAt.getTime() <= Date.now()) throw tokenGone()
  })
  return {}
}
