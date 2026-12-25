import { randomUUID } from 'node:crypto'
import { hasProjectAccess } from '~/server/utils/project-access'
import { listProjectUserIds } from '~/server/utils/support-access'
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm'
import {
  automationRule,
  automationRuleRun,
  cannedResponse,
  contact,
  conversation,
  conversationMessage,
  conversationTag,
  supportTag,
  type AutomationRuleAction,
  type AutomationRuleTrigger,
  type AutomationConditionGroup,
  type AutomationRunProgress,
} from '~/server/database/schema/support'
import { db } from '~/server/database/drizzle'
import { executeAutomationActions, type AutomationActionRegistry } from '~/server/utils/automation-actions'
import { evaluateAutomationConditions, type AutomationConversationContext } from '~/server/utils/automation-conditions'
import { applyConversationStatusTransition, lockConversationInOrder } from '~/server/utils/conversation-activity'
import { postWebhookJson } from '~/server/utils/webhook-url'
import { helpdeskAppliesTo, helpdeskConversationFilter } from '~/server/utils/conversation-behaviour'
import { notHeldForUndo } from '~/server/utils/support-held-replies'

export const DEFAULT_AUTOMATION_CASCADE_DEPTH = 3

export type AutomationRunInput = {
  conversationId: string
  trigger: AutomationRuleTrigger
  depth?: number
  maxDepth?: number
  dryRun?: boolean
  actorUserId?: string | null
  /** The message the event is about (`message_created`): body conditions read it, not the newest message. */
  messageId?: string
  /**
   * Run each rule at most once for this event (a reply released after its Undo hold, #38), with its progress stored:
   * called again with the same key, the event goes on where it stopped (#242). An unexpected error is thrown, for the
   * caller to try again.
   */
  eventKey?: string
  /** With `eventKey`: the caller will not try again, so an action's unexpected error is recorded as its failure. */
  finalAttempt?: boolean
}

export type AutomationRuleEvaluation = {
  ruleId: string
  ruleName: string
  status: 'applied' | 'skipped' | 'failed'
  matched: boolean
  actions: AutomationRuleAction[]
  errors: string[]
  cascadeTruncated: boolean
}

export type AutomationRunResult = {
  conversationId: string
  trigger: AutomationRuleTrigger
  depth: number
  dryRun: boolean
  evaluations: AutomationRuleEvaluation[]
}

type ConversationAutomationState = {
  id: string
  projectId: string
  inboxId: string
  contactId: string
  subject: string | null
  status: string
  priority: string | null
  assigneeUserId: string | null
  companyId: string | null
  lastActivityAt: Date | null
  behaviour: string
  spamAt: Date | null
  deletedAt: Date | null
  tagIds: string[]
  latestBody: string | null
}

function actionValue(action: AutomationRuleAction, ...keys: string[]): unknown {
  for (const key of keys) {
    if (key in action) return action[key]
  }
  return undefined
}

function stringActionValue(action: AutomationRuleAction, ...keys: string[]): string | null {
  const value = actionValue(action, ...keys)
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function actionFailure(message: string) {
  return { success: false, error: message }
}

async function loadConversationState(
  conversationId: string,
  messageId?: string
): Promise<ConversationAutomationState | null> {
  const [row] = await db
    .select({
      id: conversation.id,
      projectId: conversation.projectId,
      inboxId: conversation.inboxId,
      contactId: conversation.contactId,
      subject: conversation.subject,
      status: conversation.status,
      priority: conversation.priority,
      assigneeUserId: conversation.assigneeUserId,
      companyId: contact.companyId,
      lastActivityAt: conversation.lastActivityAt,
      behaviour: conversation.behaviour,
      spamAt: conversation.spamAt,
      deletedAt: conversation.deletedAt,
    })
    .from(conversation)
    .innerJoin(contact, eq(contact.id, conversation.contactId))
    .where(eq(conversation.id, conversationId))
    .limit(1)

  if (!row) return null

  const [latestMessage] = await db
    .select({ body: conversationMessage.body })
    .from(conversationMessage)
    .where(
      and(
        eq(conversationMessage.conversationId, conversationId),
        // The event's own message; otherwise the newest one, never a reply still held for Undo (#38).
        messageId ? eq(conversationMessage.id, messageId) : notHeldForUndo()
      )
    )
    .orderBy(desc(conversationMessage.createdAt), desc(conversationMessage.id))
    .limit(1)
  const tags = await db
    .select({ tagId: conversationTag.tagId })
    .from(conversationTag)
    .where(eq(conversationTag.conversationId, conversationId))

  return {
    ...row,
    tagIds: tags.map((tag) => tag.tagId),
    latestBody: latestMessage?.body ?? null,
  }
}

function buildConditionContext(state: ConversationAutomationState): AutomationConversationContext {
  return {
    inboxId: state.inboxId,
    status: state.status,
    priority: state.priority,
    tagIds: state.tagIds,
    assigneeUserId: state.assigneeUserId,
    contactId: state.contactId,
    companyId: state.companyId,
    subject: state.subject,
    body: state.latestBody,
    channel: 'email',
    hoursSinceLastActivity: state.lastActivityAt
      ? Math.max(0, (Date.now() - state.lastActivityAt.getTime()) / 3_600_000)
      : null,
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
/** Runs one action's writes in a transaction; a once-per-event run stores the action's result in the same one. */
type ActionWriter = (write: (tx: Tx) => Promise<unknown>) => Promise<void>

const writeInTransaction: ActionWriter = async (write) => {
  await db.transaction(async (tx) => {
    await write(tx)
  })
}

/**
 * The action handlers for one conversation. Each does its reads first, then all its writes in one `write` call.
 * `idempotencyKey` is sent with a webhook that may go out again after a crash.
 */
function buildActionRegistry(
  state: ConversationAutomationState,
  actorUserId: string | null,
  write: ActionWriter = writeInTransaction,
  idempotencyKey?: string
): AutomationActionRegistry {
  const registry: Record<string, AutomationActionRegistry[string]> = {
    set_status: async (action) => {
      const status = stringActionValue(action, 'status', 'value')
      if (!status || !['open', 'pending', 'resolved', 'snoozed', 'closed'].includes(status)) {
        return actionFailure('A valid status is required')
      }
      await write(async (tx) => {
        await applyConversationStatusTransition(tx, {
          conversationId: state.id,
          projectId: state.projectId,
          inboxId: state.inboxId,
          toStatus: status,
          actorUserId,
          occurredAt: new Date(),
        })
      })
    },
    set_priority: async (action) => {
      const priority = stringActionValue(action, 'priority', 'value')
      if (!priority || !['low', 'normal', 'high', 'urgent'].includes(priority)) {
        return actionFailure('A valid priority is required')
      }
      await write((tx) =>
        tx
          .update(conversation)
          .set({ priority, updatedAt: new Date(), lastActivityAt: new Date() })
          .where(eq(conversation.id, state.id))
      )
    },
    assign_to_agent: async (action) => {
      const userId = stringActionValue(action, 'userId', 'assigneeUserId', 'value')
      if (!userId) return actionFailure('An assignee user id is required')
      if (!(await hasProjectAccess(state.projectId, userId)))
        return actionFailure('Assignee is not a member of the conversation project')
      await write((tx) =>
        tx
          .update(conversation)
          .set({ assigneeUserId: userId, updatedAt: new Date(), lastActivityAt: new Date() })
          .where(eq(conversation.id, state.id))
      )
    },
    assign_round_robin: async () => {
      const [assigneeId] = (await listProjectUserIds(state.projectId)).sort()
      if (!assigneeId) return actionFailure('No project member is available for assignment')
      await write((tx) =>
        tx
          .update(conversation)
          .set({ assigneeUserId: assigneeId, updatedAt: new Date(), lastActivityAt: new Date() })
          .where(eq(conversation.id, state.id))
      )
    },
    add_tag: async (action) => {
      const tagId = stringActionValue(action, 'tagId', 'value')
      if (!tagId) return actionFailure('A tag id is required')
      const [tag] = await db
        .select({ id: supportTag.id })
        .from(supportTag)
        .where(and(eq(supportTag.id, tagId), eq(supportTag.projectId, state.projectId)))
        .limit(1)
      if (!tag) return actionFailure('Tag is not part of the conversation project')
      await write((tx) =>
        tx
          .insert(conversationTag)
          .values({ id: randomUUID(), conversationId: state.id, tagId, createdAt: new Date() })
          .onConflictDoNothing()
      )
    },
    remove_tag: async (action) => {
      const tagId = stringActionValue(action, 'tagId', 'value')
      if (!tagId) return actionFailure('A tag id is required')
      await write((tx) =>
        tx
          .delete(conversationTag)
          .where(and(eq(conversationTag.conversationId, state.id), eq(conversationTag.tagId, tagId)))
      )
    },
    add_private_note: async (action) => {
      const body = stringActionValue(action, 'body', 'value')
      if (!body) return actionFailure('A private note body is required')
      await write((tx) =>
        tx.insert(conversationMessage).values({
          id: randomUUID(),
          conversationId: state.id,
          kind: 'note',
          body,
          bodyHtml: null,
          senderKind: actorUserId ? 'agent' : 'system',
          senderContactId: null,
          senderUserId: actorUserId,
          isPrivate: true,
          deliveryStatus: 'delivered',
          createdAt: new Date(),
        })
      )
    },
    call_webhook: async (action) => {
      const url = stringActionValue(action, 'url', 'value')
      if (!url) return actionFailure('A valid webhook URL is required')
      try {
        const status = await postWebhookJson(
          url,
          action.payload ?? { conversationId: state.id },
          undefined,
          idempotencyKey
        )
        if (status < 200 || status >= 300) return actionFailure(`Webhook returned HTTP ${status}`)
      } catch (error) {
        return actionFailure(error instanceof Error ? error.message : 'Webhook request failed')
      }
    },
    send_canned_reply: async (action) => {
      const cannedResponseId = stringActionValue(action, 'cannedResponseId', 'value')
      if (!cannedResponseId) return actionFailure('A canned response id is required')
      const [response] = await db
        .select({ id: cannedResponse.id })
        .from(cannedResponse)
        .where(and(eq(cannedResponse.id, cannedResponseId), eq(cannedResponse.projectId, state.projectId)))
        .limit(1)
      return response
        ? actionFailure('Canned reply delivery is not available to the automation worker yet')
        : actionFailure('Canned response not found')
    },
    run_macro: async () => actionFailure('Macro actions are not available to the automation worker yet'),
  }
  return registry
}

async function recordRuleRun(input: {
  ruleId: string
  conversationId: string
  status: 'applied' | 'skipped' | 'failed'
  matchedConditions: AutomationConditionGroup
  appliedActions: AutomationRuleAction[]
  error?: string
}): Promise<void> {
  await db.insert(automationRuleRun).values({
    id: randomUUID(),
    ruleId: input.ruleId,
    conversationId: input.conversationId,
    status: input.status,
    matchedConditions: input.matchedConditions,
    appliedActions: input.appliedActions,
    error: input.error ?? null,
    createdAt: new Date(),
  })
}

/** Actions that change the conversation, so its `conversation_updated` rules run after them. */
const STATE_CHANGING_ACTIONS = [
  'set_status',
  'set_priority',
  'assign_to_agent',
  'assign_round_robin',
  'add_tag',
  'remove_tag',
]
const changesState = (action: AutomationRuleAction) => STATE_CHANGING_ACTIONS.includes(action.type)

/** The enabled rules that listen to an event on this conversation, in order. */
function rulesFor(state: ConversationAutomationState, trigger: AutomationRuleTrigger) {
  return db
    .select()
    .from(automationRule)
    .where(
      and(
        eq(automationRule.projectId, state.projectId),
        eq(automationRule.trigger, trigger),
        eq(automationRule.isEnabled, true),
        or(isNull(automationRule.inboxId), eq(automationRule.inboxId, state.inboxId))
      )
    )
    .orderBy(asc(automationRule.sortOrder), asc(automationRule.createdAt), asc(automationRule.id))
}

const cascadeLimitError = (maxDepth: number) => `Automation cascade depth limit (${maxDepth}) reached`

/** The stored runs of one event on a conversation, in rule order. */
function eventRuns(conversationId: string, eventKey: string) {
  return db
    .select({ run: automationRuleRun, ruleName: automationRule.name })
    .from(automationRuleRun)
    .innerJoin(automationRule, eq(automationRule.id, automationRuleRun.ruleId))
    .where(and(eq(automationRuleRun.conversationId, conversationId), eq(automationRuleRun.eventKey, eventKey)))
    .orderBy(asc(automationRule.sortOrder), asc(automationRule.createdAt), asc(automationRule.id))
}

type StoredRun = Awaited<ReturnType<typeof eventRuns>>[number]['run']

/**
 * Store the plan of one event: a `running` run for every rule that matches the conversation now, all in one
 * statement. A later attempt goes by the plan, never by the conditions again: the actions already done may have
 * changed what they read.
 */
async function planEvent(
  state: ConversationAutomationState,
  input: AutomationRunInput & { eventKey: string },
  depth: number,
  maxDepth: number
): Promise<void> {
  const context = buildConditionContext(state)
  const matching = (await rulesFor(state, input.trigger)).filter((rule) =>
    evaluateAutomationConditions(rule.conditions, context)
  )
  if (matching.length === 0) return
  const truncated = depth >= maxDepth
  await db
    .insert(automationRuleRun)
    .values(
      matching.map((rule) => ({
        id: randomUUID(),
        ruleId: rule.id,
        conversationId: state.id,
        status: truncated ? 'skipped' : 'running',
        matchedConditions: rule.conditions,
        appliedActions: truncated ? [{ type: 'cascade_truncated', depth, maxDepth }] : [],
        error: truncated ? cascadeLimitError(maxDepth) : null,
        eventKey: input.eventKey,
        progress: truncated ? null : { actions: rule.actions, results: rule.actions.map(() => null) },
        createdAt: new Date(),
      }))
    )
    .onConflictDoNothing()
}

/** Store one action's result on its run, unless it has one already; true when it was stored. */
async function storeActionResult(
  tx: Tx,
  runId: string,
  index: number,
  result: NonNullable<AutomationRunProgress['results'][number]>
): Promise<boolean> {
  const [run] = await tx
    .select({ status: automationRuleRun.status, progress: automationRuleRun.progress })
    .from(automationRuleRun)
    .where(eq(automationRuleRun.id, runId))
    .for('update')
  if (!run?.progress || run.status !== 'running' || run.progress.results[index]) return false
  const results = [...run.progress.results]
  results[index] = result
  await tx
    .update(automationRuleRun)
    .set({ progress: { ...run.progress, results } })
    .where(eq(automationRuleRun.id, runId))
  return true
}

/**
 * Run the actions of a planned run that have no result yet, then close it. An action that writes to the database
 * stores its result in the same transaction, so it happens once whatever crashes. A webhook can only be stored after
 * it was sent: cut short in between it goes out again, with the same `Idempotency-Key`.
 */
async function runPlannedActions(state: ConversationAutomationState, run: StoredRun, input: AutomationRunInput) {
  const progress = run.progress!
  // Moved to Spam or Trash, or turned into plain mail, since it was planned: the rest is not run.
  const applies = helpdeskAppliesTo(state)
  for (const [index, action] of progress.actions.entries()) {
    if (progress.results[index]) continue
    const store = (result: NonNullable<AutomationRunProgress['results'][number]>) =>
      db.transaction((tx) => storeActionResult(tx, run.id, index, result))
    if (!applies) {
      await store({ status: 'failed', error: 'The conversation is no longer a support case' })
      continue
    }
    const writeOnce: ActionWriter = async (write) => {
      await db.transaction(async (tx) => {
        // The conversation before its run, the order deleting the conversation locks them in.
        if (!(await lockConversationInOrder(tx, state))) throw new Error('The conversation moved or is gone')
        if (await storeActionResult(tx, run.id, index, { status: 'applied' })) await write(tx)
      })
    }
    const registry = buildActionRegistry(state, input.actorUserId ?? null, writeOnce, `${run.id}:${index}`)
    const [execution] = await executeAutomationActions(
      [action],
      {
        conversationId: state.id,
        projectId: state.projectId,
        inboxId: state.inboxId,
        actorUserId: input.actorUserId ?? undefined,
        cascadeDepth: input.depth ?? 0,
      },
      registry
    )
    if (execution?.status === 'applied') {
      await store({ status: 'applied' })
    } else {
      // An action that threw (a database error) may work later; one that answered with a failure is final.
      if (execution?.thrown && !input.finalAttempt) throw new Error(execution.error)
      await store({ status: 'failed', error: execution?.error || 'Automation action failed' })
    }
  }

  await db.transaction(async (tx) => {
    // The rule before its run, the order deleting the rule locks them in.
    await tx
      .select({ id: automationRule.id })
      .from(automationRule)
      .where(eq(automationRule.id, run.ruleId))
      .for('no key update')
    const [locked] = await tx.select().from(automationRuleRun).where(eq(automationRuleRun.id, run.id)).for('update')
    if (!locked?.progress || locked.status !== 'running') return
    const { actions, results } = locked.progress
    const errors = results.flatMap((result) => (result?.status === 'failed' ? [result.error] : []))
    await tx
      .update(automationRuleRun)
      .set({
        status: errors.length > 0 ? 'failed' : 'applied',
        appliedActions: actions.filter((_, index) => results[index]?.status === 'applied'),
        error: errors.length > 0 ? errors.join('; ') : null,
      })
      .where(eq(automationRuleRun.id, run.id))
    await tx
      .update(automationRule)
      .set({ runCount: sql`${automationRule.runCount} + 1`, lastRunAt: new Date(), updatedAt: new Date() })
      .where(eq(automationRule.id, run.ruleId))
  })
}

/**
 * The rules of an event that must run once (`eventKey`), from its stored plan, then the `conversation_updated` rules
 * its changes set off, as an event of its own with a key derived from this one. Safe to call again at any point: what
 * has a stored result is not done again, and what has none is (#242).
 */
async function runEventOnce(
  state: ConversationAutomationState,
  input: AutomationRunInput & { eventKey: string },
  result: AutomationRunResult
): Promise<AutomationRunResult> {
  const depth = input.depth ?? 0
  const maxDepth = input.maxDepth ?? DEFAULT_AUTOMATION_CASCADE_DEPTH
  let runs = await eventRuns(state.id, input.eventKey)
  // Runs without progress are finished ones from before it was stored; the event's other rules may still be missing.
  if (!runs.some(({ run }) => run.progress) && helpdeskAppliesTo(state)) {
    await planEvent(state, input, depth, maxDepth)
    runs = await eventRuns(state.id, input.eventKey)
  }
  for (const { run } of runs) {
    if (run.status === 'running') await runPlannedActions(state, run, input)
  }

  const finished = await eventRuns(state.id, input.eventKey)
  for (const { run, ruleName } of finished) {
    const cascadeTruncated = run.appliedActions.some((action) => action.type === 'cascade_truncated')
    result.evaluations.push({
      ruleId: run.ruleId,
      ruleName,
      status: run.status as AutomationRuleEvaluation['status'],
      matched: true,
      actions: run.appliedActions,
      errors: run.error ? [run.error] : [],
      cascadeTruncated,
    })
  }
  if (finished.some(({ run }) => run.appliedActions.some(changesState))) {
    const nested = await runAutomationRules({
      conversationId: input.conversationId,
      trigger: 'conversation_updated',
      depth: depth + 1,
      maxDepth,
      actorUserId: input.actorUserId,
      eventKey: `${input.eventKey}:cascade`,
      finalAttempt: input.finalAttempt,
    })
    result.evaluations.push(...nested.evaluations)
  }
  return result
}

/**
 * Evaluate enabled rules for one committed event. The dry-run path only reads
 * state and returns the same action plan; it never inserts audit rows, updates
 * rules, or executes handlers.
 */
export async function runAutomationRules(input: AutomationRunInput): Promise<AutomationRunResult> {
  const depth = input.depth ?? 0
  const maxDepth = input.maxDepth ?? DEFAULT_AUTOMATION_CASCADE_DEPTH
  const dryRun = input.dryRun === true
  const state = await loadConversationState(input.conversationId, input.messageId)
  const result: AutomationRunResult = {
    conversationId: input.conversationId,
    trigger: input.trigger,
    depth,
    dryRun,
    evaluations: [],
  }
  if (state && input.eventKey && !dryRun) return runEventOnce(state, { ...input, eventKey: input.eventKey }, result)
  // Automation rules are helpdesk machinery: conversations started on a mail
  // address, and conversations in Spam or Trash, are never touched (dry runs
  // report the same empty plan).
  if (!state || !helpdeskAppliesTo(state)) return result

  const rules = await rulesFor(state, input.trigger)
  const conditionContext = buildConditionContext(state)
  let followUpRequired = false

  for (const rule of rules) {
    const matched = evaluateAutomationConditions(rule.conditions, conditionContext)
    if (!matched) {
      result.evaluations.push({
        ruleId: rule.id,
        ruleName: rule.name,
        status: 'skipped',
        matched: false,
        actions: [],
        errors: [],
        cascadeTruncated: false,
      })
      continue
    }

    if (depth >= maxDepth) {
      const truncation: AutomationRuleAction = { type: 'cascade_truncated', depth, maxDepth }
      const error = cascadeLimitError(maxDepth)
      if (!dryRun) {
        await recordRuleRun({
          ruleId: rule.id,
          conversationId: state.id,
          status: 'skipped',
          matchedConditions: rule.conditions,
          appliedActions: [truncation],
          error,
        })
      }
      result.evaluations.push({
        ruleId: rule.id,
        ruleName: rule.name,
        status: 'skipped',
        matched: true,
        actions: [truncation],
        errors: [error],
        cascadeTruncated: true,
      })
      continue
    }

    if (dryRun) {
      result.evaluations.push({
        ruleId: rule.id,
        ruleName: rule.name,
        status: 'applied',
        matched: true,
        actions: rule.actions,
        errors: [],
        cascadeTruncated: false,
      })
      continue
    }

    if (input.trigger === 'time_based') {
      // A threshold remains true on every scheduler tick. Execute it once per
      // conversation activity cycle so notes and webhooks do not repeat until
      // a later conversation activity gives the rule a new reason to run.
      const [previousAttempt] = await db
        .select({ id: automationRuleRun.id })
        .from(automationRuleRun)
        .where(
          and(
            eq(automationRuleRun.ruleId, rule.id),
            eq(automationRuleRun.conversationId, state.id),
            state.lastActivityAt ? gte(automationRuleRun.createdAt, state.lastActivityAt) : undefined
          )
        )
        .limit(1)
      if (previousAttempt) {
        result.evaluations.push({
          ruleId: rule.id,
          ruleName: rule.name,
          status: 'skipped',
          matched: true,
          actions: [],
          errors: [],
          cascadeTruncated: false,
        })
        continue
      }
    }

    const executions = await executeAutomationActions(
      rule.actions,
      {
        conversationId: state.id,
        projectId: state.projectId,
        inboxId: state.inboxId,
        actorUserId: input.actorUserId ?? undefined,
        cascadeDepth: depth,
      },
      buildActionRegistry(state, input.actorUserId ?? null)
    )
    const appliedActions = executions
      .filter((execution) => execution.status === 'applied')
      .map((execution) => execution.action)
    const errors = executions
      .filter((execution) => execution.status === 'failed')
      .map((execution) => execution.error || 'Automation action failed')
    followUpRequired ||= rule.actions.some(changesState) && appliedActions.length > 0
    const status = errors.length > 0 ? 'failed' : 'applied'
    await recordRuleRun({
      ruleId: rule.id,
      conversationId: state.id,
      status,
      matchedConditions: rule.conditions,
      appliedActions,
      error: errors.length > 0 ? errors.join('; ') : undefined,
    })
    await db
      .update(automationRule)
      .set({ runCount: rule.runCount + 1, lastRunAt: new Date(), updatedAt: new Date() })
      .where(eq(automationRule.id, rule.id))
    result.evaluations.push({
      ruleId: rule.id,
      ruleName: rule.name,
      status,
      matched: true,
      actions: appliedActions,
      errors,
      cascadeTruncated: false,
    })
  }

  if (followUpRequired && !dryRun) {
    const nested = await runAutomationRules({
      conversationId: input.conversationId,
      trigger: 'conversation_updated',
      depth: depth + 1,
      maxDepth,
      actorUserId: input.actorUserId,
    })
    result.evaluations.push(...nested.evaluations)
  }

  return result
}

export async function triggerAutomationEvent(input: Omit<AutomationRunInput, 'dryRun'>): Promise<void> {
  try {
    await runAutomationRules(input)
  } catch {
    // Automation must never turn a committed support write into a 500. Every
    // action failure is audited by the engine; this guard covers unexpected
    // persistence/configuration failures around the audit itself.
  }
}

/** Run enabled time-based rules against active conversations once per sweep. */
export async function runTimeBasedAutomationSweep(): Promise<{
  scanned: number
  evaluations: number
  failures: number
}> {
  const rules = await db
    .select({ projectId: automationRule.projectId, inboxId: automationRule.inboxId })
    .from(automationRule)
    .where(and(eq(automationRule.trigger, 'time_based'), eq(automationRule.isEnabled, true)))

  const conversationIds = new Set<string>()
  for (const rule of rules) {
    const rows = await db
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        and(
          eq(conversation.projectId, rule.projectId),
          rule.inboxId ? eq(conversation.inboxId, rule.inboxId) : undefined,
          inArray(conversation.status, ['open', 'pending', 'snoozed']),
          helpdeskConversationFilter()
        )
      )
    for (const row of rows) conversationIds.add(row.id)
  }

  let evaluations = 0
  let failures = 0
  for (const conversationId of conversationIds) {
    const result = await runAutomationRules({ conversationId, trigger: 'time_based' })
    evaluations += result.evaluations.length
    failures += result.evaluations.filter((evaluation) => evaluation.status === 'failed').length
  }

  return { scanned: conversationIds.size, evaluations, failures }
}
