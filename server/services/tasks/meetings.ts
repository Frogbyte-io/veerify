/**
 * Stage 12H: a project's weekly meeting. Settings (name, weekday, time), the summary behind the meeting card, starting
 * (or resuming) a meeting with its agenda frozen, decisions written to the tasks as they are taken, Undo, the end with
 * the recap to Discord, and the history.
 *
 * Task writes go through `runTaskBulk`, so each one is authorized, logged, notified and published like any bulk change.
 * Every item carries `expectUpdatedAt` from the read that gave its `before`, so `before` is exactly what was replaced,
 * and Undo requires the task unchanged since the decision.
 */
import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { taskMeeting, taskMeetingSettings, type TaskMeetingRow } from '~/server/database/schema/task-meetings'
import { queueDiscordEvent } from '~/server/services/discord'
import type { ProjectRow } from '~/server/utils/project-access'
import { createLogger } from '~/server/utils/logger'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { isUniqueViolation } from '~/server/utils/support-errors'
import type { TaskMeetingDecisionInput, TaskMeetingSettingsInput } from '~/server/utils/task-input'
import { userDisplayName } from '~/server/utils/user-display-name'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import {
  changedFields,
  dateInZone,
  decisionText,
  defaultMeetingName,
  isValidTimeZone,
  MEETING_DEFAULT_SINCE_DAYS,
  MEETING_DEFAULTS,
  MEETING_MAX_SINCE_DAYS,
  MEETING_STALE_HOURS,
  meetingProgress,
  meetingRecap,
  nextMeetingAt,
  takerOf,
  type MeetingAgenda,
  type MeetingDecision,
  type MeetingDecisionItem,
  type MeetingPatch,
  type MeetingRecap,
} from '~/lib/task-meeting'
import { runTaskBulk, type BulkItemResult } from './bulk'
import { postEpicRecaps } from './epic-comments'
import { projectSpace } from './space'
import { agendaTaskIds, buildMeetingAgenda } from './meeting-agenda'
import { listSortPeople, loadOwnerHints, type SortPersonDto } from './sort-rounds'
import { listProjectTaskDtos, type TaskDto } from './tasks'

type Actor = { id: string; name: string }

const log = createLogger('tasks')

function fail(statusCode: number, code: string, message: string): never {
  const statusMessage = { 400: 'Bad Request', 404: 'Not Found', 409: 'Conflict' }[statusCode] ?? 'Error'
  throw createError({ statusCode, statusMessage, data: createErrorResponse(code, message) })
}

// ---------- settings ----------

export type MeetingSettingsDto = {
  name: string
  weekday: number
  time: string
  timeZone: string
  /** False: nobody set the meeting up yet (these are the defaults). */
  configured: boolean
}

export async function getMeetingSettings(proj: ProjectRow): Promise<MeetingSettingsDto> {
  const [row] = await db.select().from(taskMeetingSettings).where(eq(taskMeetingSettings.projectId, proj.id))
  if (!row) return { name: defaultMeetingName(proj.name), ...MEETING_DEFAULTS, configured: false }
  return { name: row.name, weekday: row.weekday, time: row.time, timeZone: row.timeZone, configured: true }
}

export async function saveMeetingSettings(
  proj: ProjectRow,
  actorUserId: string,
  input: TaskMeetingSettingsInput
): Promise<MeetingSettingsDto> {
  const values = { ...input, updatedByUserId: actorUserId, updatedAt: new Date() }
  await db
    .insert(taskMeetingSettings)
    .values({ projectId: proj.id, ...values })
    .onConflictDoUpdate({ target: taskMeetingSettings.projectId, set: values })
  return getMeetingSettings(proj)
}

// ---------- reading ----------

async function lastEndedMeeting(projectId: string): Promise<TaskMeetingRow | undefined> {
  const [last] = await db
    .select()
    .from(taskMeeting)
    .where(and(eq(taskMeeting.projectId, projectId), isNotNull(taskMeeting.endedAt)))
    .orderBy(desc(taskMeeting.endedAt))
    .limit(1)
  return last
}

/** Where "since last meeting" starts: the previous meeting's end, else a week back; never more than 31 days back. */
export function meetingSince(last: Pick<TaskMeetingRow, 'endedAt'> | undefined, now: Date): Date {
  const floor = now.getTime() - MEETING_MAX_SINCE_DAYS * 86_400_000
  const start = last?.endedAt ? last.endedAt.getTime() : now.getTime() - MEETING_DEFAULT_SINCE_DAYS * 86_400_000
  return new Date(Math.max(start, floor))
}

function agendaContext(since: Date, now: Date, timeZone: string) {
  return { since, now, today: dateInZone(now, isValidTimeZone(timeZone) ? timeZone : 'UTC') }
}

function agendaCounts(agenda: MeetingAgenda) {
  const counts = {
    wins: agenda.wins.length,
    stuck: agenda.stuck.length,
    unowned: agenda.unowned.length,
    new: agenda.new.length,
  }
  return { ...counts, cards: counts.stuck + counts.unowned + counts.new }
}

type MeetingRef = { id: string; name: string; startedAt: string; endedAt: string | null; decisions: number }

function meetingRef(row: TaskMeetingRow): MeetingRef {
  return {
    id: row.id,
    name: row.name,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    decisions: row.decisions.filter((d) => !d.undoneAt).length,
  }
}

/**
 * What the meeting card shows: the settings, the next time, the last and the open meeting, and how many items the
 * agenda has now.
 */
export async function meetingSummary(proj: ProjectRow, options: { now?: Date } = {}) {
  return (await summaryWithAgenda(proj, options.now ?? new Date())).summary
}

/** The summary plus the live agenda with its tasks and people: a preview (starting a meeting freezes its own). */
export async function meetingAgendaPreview(proj: ProjectRow, options: { now?: Date } = {}) {
  const { summary, agenda } = await summaryWithAgenda(proj, options.now ?? new Date())
  const [tasks, people] = await Promise.all([listProjectTaskDtos(proj.id, agendaTaskIds(agenda)), listSortPeople(proj)])
  return { ...summary, agenda, tasks, people }
}

async function summaryWithAgenda(proj: ProjectRow, now: Date) {
  const settings = await getMeetingSettings(proj)
  const [last, [open]] = await Promise.all([
    lastEndedMeeting(proj.id),
    db
      .select()
      .from(taskMeeting)
      .where(and(eq(taskMeeting.projectId, proj.id), isNull(taskMeeting.endedAt)))
      .limit(1),
  ])
  // A recap End held back for a decision that never finished (a crash) goes out late rather than never.
  if (last?.inFlight.length) await flushHeldRecap(proj, last.id, now)
  const since = meetingSince(last, now)
  const agenda = await buildMeetingAgenda(proj.id, agendaContext(since, now, settings.timeZone))
  const summary = {
    settings,
    nextAt: nextMeetingAt(settings, now).toISOString(),
    since: since.toISOString(),
    last: last ? meetingRef(last) : null,
    open: open ? meetingRef(open) : null,
    counts: agendaCounts(agenda),
  }
  return { summary, agenda }
}

export type MeetingDto = {
  id: string
  projectId: string
  name: string
  startedAt: string
  endedAt: string | null
  startedBy: { id: string; name: string } | null
  since: string
  agenda: MeetingAgenda
  decisions: MeetingDecision[]
  progress: { decided: number; total: number }
  recap: MeetingRecap
}

export type MeetingView = {
  meeting: MeetingDto
  /** The agenda's tasks as they are now (deleted ones left out). */
  tasks: TaskDto[]
  /** Who can be assigned. */
  people: SortPersonDto[]
  /** Per task on "Ready, nobody on it": who worked on its epic or type lately. */
  suggestedOwners: Record<string, string>
}

async function namesFor(userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)].filter(Boolean)
  if (!ids.length) return new Map()
  const rows = await db.select({ id: user.id, name: userDisplayName }).from(user).where(inArray(user.id, ids))
  return new Map(rows.map((row) => [row.id, row.name]))
}

function decisionUserIds(decisions: MeetingDecision[]): string[] {
  const ids: string[] = []
  for (const decision of decisions) {
    if (decision.who) ids.push(decision.who)
    if (decision.byUserId) ids.push(decision.byUserId)
    for (const item of decision.items) ids.push(...(item.after.assigneeIds ?? []), ...(item.before.assigneeIds ?? []))
  }
  return ids
}

function meetingUserIds(row: TaskMeetingRow): string[] {
  return [...decisionUserIds(row.decisions), row.startedByUserId ?? '']
}

async function toMeetingDto(
  row: TaskMeetingRow,
  names?: Map<string, string>,
  now: Date = new Date()
): Promise<MeetingDto> {
  names ??= await namesFor(meetingUserIds(row))
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    startedBy: row.startedByUserId
      ? { id: row.startedByUserId, name: names.get(row.startedByUserId) ?? 'Someone' }
      : null,
    since: row.since.toISOString(),
    agenda: row.agenda,
    decisions: row.decisions,
    progress: meetingProgress(row),
    recap: meetingRecap({ ...row, startedAt: row.startedAt, endedAt: row.endedAt }, names, now),
  }
}

async function loadMeeting(projectId: string, meetingId: string): Promise<TaskMeetingRow> {
  const [row] = await db
    .select()
    .from(taskMeeting)
    .where(and(eq(taskMeeting.id, meetingId), eq(taskMeeting.projectId, projectId)))
  if (!row) fail(404, ErrorCode.NOT_FOUND, 'Meeting not found')
  return row
}

export async function getMeetingView(proj: ProjectRow, meetingId: string): Promise<MeetingView> {
  return viewOf(proj, await loadMeeting(proj.id, meetingId))
}

/**
 * The meeting with its tasks and people. `suggestedOwners` is read only when asked (start and GET): it does not change
 * during a meeting, so decision answers leave it out (`{}`) and the screen keeps the one it has.
 */
async function viewOf(
  proj: ProjectRow,
  row: TaskMeetingRow,
  options: { suggestOwners?: boolean; people?: SortPersonDto[] } = {}
): Promise<MeetingView> {
  const suggest = options.suggestOwners !== false && row.agenda.unowned.length > 0
  const [meeting, tasks, people, hints] = await Promise.all([
    toMeetingDto(row),
    listProjectTaskDtos(proj.id, agendaTaskIds(row.agenda)),
    options.people ?? listSortPeople(proj),
    suggest ? loadOwnerHints(proj.id) : null,
  ])
  const suggestedOwners: Record<string, string> = {}
  if (hints) {
    const members = new Set(people.map((person) => person.userId))
    const unowned = new Set(row.agenda.unowned)
    for (const dto of tasks) {
      if (!unowned.has(dto.id)) continue
      const owner = (dto.epicId && hints.owners.byEpic[dto.epicId]) || hints.owners.byType[dto.type]
      if (owner && members.has(owner)) suggestedOwners[dto.id] = owner
    }
  }
  return { meeting, tasks, people, suggestedOwners }
}

export async function listMeetings(
  proj: ProjectRow,
  options: { before?: Date; limit?: number } = {}
): Promise<{ meetings: MeetingDto[]; nextBefore: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50)
  const rows = await db
    .select()
    .from(taskMeeting)
    .where(
      and(eq(taskMeeting.projectId, proj.id), options.before ? lt(taskMeeting.startedAt, options.before) : undefined)
    )
    .orderBy(desc(taskMeeting.startedAt))
    .limit(limit + 1)
  const page = rows.slice(0, limit)
  return {
    meetings: await (async () => {
      // One name lookup for the whole page.
      const names = await namesFor(page.flatMap(meetingUserIds))
      return Promise.all(page.map((row) => toMeetingDto(row, names)))
    })(),
    nextBefore: rows.length > limit ? page[page.length - 1].startedAt.toISOString() : null,
  }
}

// ---------- start ----------

async function findOpen(projectId: string): Promise<TaskMeetingRow | undefined> {
  const [row] = await db
    .select()
    .from(taskMeeting)
    .where(and(eq(taskMeeting.projectId, projectId), isNull(taskMeeting.endedAt)))
  return row
}

function lastActivityAt(row: TaskMeetingRow): Date {
  const times = row.decisions.map((decision) => Date.parse(decision.at)).filter((t) => !Number.isNaN(t))
  return new Date(Math.max(row.startedAt.getTime(), ...times))
}

/**
 * Starts the project's meeting, or returns the one already open (two screens join the same meeting). One open for
 * longer than `MEETING_STALE_HOURS` is closed first, without a recap.
 */
export async function startMeeting(
  proj: ProjectRow,
  actor: Actor,
  now: Date = new Date()
): Promise<{ view: MeetingView; resumed: boolean }> {
  const open = await findOpen(proj.id)
  if (open) {
    if (open.startedAt.getTime() > now.getTime() - MEETING_STALE_HOURS * 3_600_000) {
      return { view: await viewOf(proj, open), resumed: true }
    }
    await db
      .update(taskMeeting)
      // Closed without a recap: entries still in flight must not post one when they finish.
      .set({ endedAt: lastActivityAt(open), inFlight: [] })
      .where(and(eq(taskMeeting.id, open.id), isNull(taskMeeting.endedAt)))
  }
  const settings = await getMeetingSettings(proj)
  const since = meetingSince(await lastEndedMeeting(proj.id), now)
  const agenda = await buildMeetingAgenda(proj.id, agendaContext(since, now, settings.timeZone))
  try {
    const [row] = await db
      .insert(taskMeeting)
      .values({
        id: randomUUID(),
        projectId: proj.id,
        organizationId: proj.organizationId,
        name: settings.name,
        startedByUserId: actor.id,
        startedAt: now,
        since,
        agenda,
        decisions: [],
      })
      .returning()
    return { view: await viewOf(proj, row), resumed: false }
  } catch (error) {
    // Someone else started it at the same moment: join theirs.
    if (!isUniqueViolation(error)) throw error
    const theirs = await findOpen(proj.id)
    if (!theirs) throw error
    return { view: await viewOf(proj, theirs), resumed: true }
  }
}

// ---------- decisions ----------

function currentFields(dto: TaskDto, patch: MeetingPatch): MeetingPatch {
  const before: MeetingPatch = {}
  if (patch.status !== undefined) before.status = dto.status
  if (patch.priority !== undefined) before.priority = dto.priority
  if (patch.dueDate !== undefined) before.dueDate = dto.dueDate
  if (patch.assigneeIds !== undefined) before.assigneeIds = dto.assignees.map((a) => a.id)
  return before
}

function requireOpen(row: TaskMeetingRow) {
  if (row.endedAt) fail(409, ErrorCode.CONFLICT, 'This meeting has ended')
}

function firstFailure(results: BulkItemResult[]): never {
  const failed = results.find((result) => !result.ok)
  const error = failed && !failed.ok ? failed.error : null
  fail(error?.statusCode ?? 409, error?.code ?? ErrorCode.CONFLICT, error?.message ?? 'The task could not be changed')
}

export type DecisionFailure = { taskId: string; key: string; statusCode: number; message: string }

/**
 * How long an in-flight entry holds back the recap after End. Decisions write their tasks in milliseconds; an older
 * entry was left behind by a crash and is ignored.
 */
export const MEETING_IN_FLIGHT_STALE_MS = 2 * 60_000

/** How long End's answer waits for decisions still writing their tasks. */
const END_WAIT_MS = 3_000
const END_WAIT_STEP_MS = 100

/** Whether End (at `endedAt`) waits for this in-flight entry before posting the recap. */
function heldBack(entry: { at: string }, endedAt: Date): boolean {
  return Date.parse(entry.at) > endedAt.getTime() - MEETING_IN_FLIGHT_STALE_MS
}

/**
 * Registers a decision or undo that is about to write tasks (#281), while the meeting is open: End, which runs under
 * the same row, then holds the recap back until it is released. No lock or connection is held while the tasks are
 * written (the bulk service uses its own transactions).
 */
async function claimSlot(
  projectId: string,
  meetingId: string,
  now: Date
): Promise<{ row: TaskMeetingRow; slot: string }> {
  const entry = { id: randomUUID(), at: now.toISOString() }
  const [row] = await db
    .update(taskMeeting)
    .set({ inFlight: sql`${taskMeeting.inFlight} || ${JSON.stringify([entry])}::jsonb` })
    .where(and(eq(taskMeeting.id, meetingId), eq(taskMeeting.projectId, projectId), isNull(taskMeeting.endedAt)))
    .returning()
  if (!row) {
    requireOpen(await loadMeeting(projectId, meetingId))
    fail(409, ErrorCode.CONFLICT, 'This meeting has ended')
  }
  return { row, slot: entry.id }
}

/**
 * Releases a slot, applying `change` to the decisions under the same row lock. When End came in while this was
 * writing and this was the last entry it waited for, the recap goes out now, with this decision in it.
 */
async function releaseSlot(
  proj: ProjectRow,
  meetingId: string,
  slot: string,
  change?: (decisions: MeetingDecision[]) => MeetingDecision[]
): Promise<{ row: TaskMeetingRow; view: MeetingView | null }> {
  const { row, postRecap } = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(taskMeeting).where(eq(taskMeeting.id, meetingId)).for('update')
    if (!locked) fail(404, ErrorCode.NOT_FOUND, 'Meeting not found')
    const own = locked.inFlight.find((entry) => entry.id === slot)
    const inFlight = locked.inFlight.filter((entry) => entry.id !== slot)
    const [updated] = await tx
      .update(taskMeeting)
      .set({ inFlight, ...(change ? { decisions: change(locked.decisions) } : {}) })
      .where(eq(taskMeeting.id, meetingId))
      .returning()
    const endedAt = locked.endedAt
    return {
      row: updated,
      postRecap: Boolean(endedAt && own && heldBack(own, endedAt) && !inFlight.some((e) => heldBack(e, endedAt))),
    }
  })
  if (!postRecap) return { row, view: null }
  const view = await viewOf(proj, row, { suggestOwners: false })
  queueMeetingRecap(proj, row, view)
  return { row, view }
}

/**
 * Posts the recap of an ended meeting whose End held it back for entries that are now older than
 * `MEETING_IN_FLIGHT_STALE_MS` (their decision never finished), and clears them. Once: under the row lock.
 */
async function flushHeldRecap(proj: ProjectRow, meetingId: string, now: Date) {
  const cutoff = now.getTime() - MEETING_IN_FLIGHT_STALE_MS
  const row = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(taskMeeting).where(eq(taskMeeting.id, meetingId)).for('update')
    const endedAt = locked?.endedAt
    if (!endedAt || !locked.inFlight.length) return null
    if (locked.inFlight.some((entry) => Date.parse(entry.at) > cutoff)) return null
    await tx.update(taskMeeting).set({ inFlight: [] }).where(eq(taskMeeting.id, meetingId))
    // End held the recap back only for entries that were recent at that time.
    return locked.inFlight.some((entry) => heldBack(entry, endedAt)) ? locked : null
  })
  if (row) queueMeetingRecap(proj, row, await viewOf(proj, row, { suggestOwners: false }))
}

/** Releases a slot after a failure, without hiding the failure. */
async function releaseAfterFailure(proj: ProjectRow, meetingId: string, slot: string) {
  try {
    await releaseSlot(proj, meetingId, slot)
  } catch (error) {
    log.error('Could not release a meeting decision slot', { meetingId, error: String(error) })
  }
}

function queueMeetingRecap(proj: ProjectRow, row: TaskMeetingRow, view: MeetingView) {
  queueDiscordEvent(proj.id, {
    type: 'meeting_recap',
    meeting: { id: row.id, projectId: proj.id, name: row.name },
    recap: view.meeting.recap,
  })
  // Stage 12J: the decisions about each epic's tasks as a recap comment on that epic (best effort, once).
  void namesFor(meetingUserIds(row))
    .then((names) => postEpicRecaps(proj.id, row, names))
    .then((posted) => (posted ? publishTasksChanged(projectSpace(proj.id)) : undefined))
    .catch(() => undefined)
}

/**
 * Records one decision: writes the tasks first (a `change` or `sort`), then appends the decision with what each task
 * held before. Items that could not be written are left out of the decision and returned as `failed`; when none could
 * be written the call fails with the first item's error (409 when the task changed since it was read).
 */
export async function recordMeetingDecision(
  proj: ProjectRow,
  meetingId: string,
  actor: Actor,
  input: TaskMeetingDecisionInput,
  now: Date = new Date()
): Promise<{ decision: MeetingDecision; failed: DecisionFailure[]; view: MeetingView }> {
  const { row, slot } = await claimSlot(proj.id, meetingId, now)
  let result: { decision: MeetingDecision; failed: DecisionFailure[]; people: SortPersonDto[] }
  try {
    result = await decide(proj, row, actor, input, now)
  } catch (error) {
    await releaseAfterFailure(proj, row.id, slot)
    throw error
  }
  const { decision, failed, people } = result
  const released = await releaseSlot(proj, row.id, slot, (decisions) => [...decisions, decision])
  const view = released.view ?? (await viewOf(proj, released.row, { suggestOwners: false, people }))
  return { decision, failed, view }
}

/** Writes the tasks of one decision (the meeting is held open by the caller's slot) and builds the decision. */
async function decide(
  proj: ProjectRow,
  row: TaskMeetingRow,
  actor: Actor,
  input: TaskMeetingDecisionInput,
  now: Date
): Promise<{ decision: MeetingDecision; failed: DecisionFailure[]; people: SortPersonDto[] }> {
  const wanted: { taskId: string; patch: MeetingPatch; expectUpdatedAt?: string }[] =
    input.action === 'sort'
      ? (input.items ?? []).map((item) => ({ ...item, patch: item.patch as MeetingPatch }))
      : [{ taskId: input.taskId!, patch: (input.patch ?? {}) as MeetingPatch, expectUpdatedAt: input.expectUpdatedAt }]
  const dtos = await listProjectTaskDtos(
    proj.id,
    wanted.map((item) => item.taskId)
  )
  const byId = new Map(dtos.map((dto) => [dto.id, dto]))
  for (const item of wanted) {
    const dto = byId.get(item.taskId)
    if (!dto) fail(404, ErrorCode.NOT_FOUND, 'Task not found in this project')
    // The screen decided on the task as it showed it: a change made since (another screen, the board) wins.
    if (
      input.action !== 'sort' &&
      item.expectUpdatedAt &&
      Date.parse(item.expectUpdatedAt) !== Date.parse(dto.updatedAt)
    ) {
      fail(409, ErrorCode.CONFLICT, `${dto.key} changed since it was shown. Look at it again.`)
    }
  }

  const items: MeetingDecisionItem[] = []
  const failed: DecisionFailure[] = []
  if (input.action === 'note' || input.action === 'create') {
    const dto = byId.get(input.taskId!)!
    if (
      input.action === 'create' &&
      (Date.parse(dto.createdAt) < row.startedAt.getTime() || dto.createdByUserId !== actor.id)
    ) {
      fail(400, ErrorCode.VALIDATION_ERROR, 'Only tasks you created during the meeting can be logged as new')
    }
    items.push({ taskId: dto.id, key: dto.key, title: dto.title, before: {}, after: {}, updatedAt: dto.updatedAt })
  } else {
    const planned = wanted
      .map((item) => {
        const dto = byId.get(item.taskId)!
        const before = currentFields(dto, item.patch as MeetingPatch)
        return {
          dto,
          before,
          after: changedFields(before, item.patch as MeetingPatch),
          expectUpdatedAt: input.action === 'sort' ? item.expectUpdatedAt : undefined,
        }
      })
      .filter((entry) => Object.keys(entry.after).length > 0)
    if (!planned.length) fail(400, ErrorCode.VALIDATION_ERROR, 'Nothing changes: the task already is like that')
    const results = await runTaskBulk(actor, {
      action: 'update',
      items: planned.map((entry) => ({
        projectId: proj.id,
        taskId: entry.dto.id,
        patch: entry.after,
        // For a sort item, the time the screen saw (stale: 409 for that item); else the read above.
        expectUpdatedAt: entry.expectUpdatedAt ?? entry.dto.updatedAt,
      })),
    })
    if (!results.some((result) => result.ok)) firstFailure(results)
    for (const [index, result] of results.entries()) {
      const entry = planned[index]
      if (result.ok) {
        // Keep only the fields that were changed in `before`, so Undo writes back exactly those.
        const before = Object.fromEntries(
          Object.keys(entry.after).map((field) => [field, entry.before[field as keyof MeetingPatch]])
        ) as MeetingPatch
        items.push({
          taskId: entry.dto.id,
          key: entry.dto.key,
          title: entry.dto.title,
          before,
          after: entry.after,
          updatedAt: result.updatedAt,
        })
      } else {
        failed.push({
          taskId: entry.dto.id,
          key: entry.dto.key,
          statusCode: result.error.statusCode,
          message: result.error.message,
        })
      }
    }
  }

  const people = await listSortPeople(proj)
  const names = new Map(people.map((person) => [person.userId, person.name]))
  const base = {
    id: randomUUID(),
    step: input.step,
    kind: input.action,
    ...(input.note ? { note: input.note } : {}),
    items,
    byUserId: actor.id,
    at: now.toISOString(),
    undoneAt: null,
  }
  const decision: MeetingDecision = {
    ...base,
    text: decisionText(base, names),
    who: input.action === 'change' && items[0] ? takerOf(items[0].after) : null,
  }
  return { decision, failed, people }
}

/**
 * Undoes a decision: each item's `before` is written back while the task is still as the decision left it (a task
 * changed since is not reverted and is returned in `failed`); a task created during the meeting is deleted (restorable
 * for 24 hours like any delete); a note is just marked undone.
 */
export async function undoMeetingDecision(
  proj: ProjectRow,
  meetingId: string,
  decisionId: string,
  actor: Actor,
  options: { taskId?: string; now?: Date } = {}
): Promise<{ decision: MeetingDecision; failed: DecisionFailure[]; view: MeetingView }> {
  const now = options.now ?? new Date()
  const { row, slot } = await claimSlot(proj.id, meetingId, now)
  let outcome: { reverted: Set<string>; failed: DecisionFailure[] }
  try {
    outcome = await revert(proj, row, decisionId, actor, options.taskId)
  } catch (error) {
    await releaseAfterFailure(proj, row.id, slot)
    throw error
  }
  const { reverted, failed } = outcome
  let undone: MeetingDecision | undefined
  const released = await releaseSlot(proj, row.id, slot, (decisions) =>
    decisions.map((d) => {
      if (d.id !== decisionId) return d
      const items = d.items.map((item) => (reverted.has(item.taskId) ? { ...item, undone: true } : item))
      undone = { ...d, items, undoneAt: items.every((item) => item.undone) ? now.toISOString() : null }
      return undone
    })
  )
  const view = released.view ?? (await viewOf(proj, released.row, { suggestOwners: false }))
  return { decision: undone!, failed, view }
}

/** Writes back the tasks of one decision (the meeting is held open by the caller's slot). */
async function revert(
  proj: ProjectRow,
  row: TaskMeetingRow,
  decisionId: string,
  actor: Actor,
  taskId: string | undefined
): Promise<{ reverted: Set<string>; failed: DecisionFailure[] }> {
  const decision = row.decisions.find((d) => d.id === decisionId)
  if (!decision) fail(404, ErrorCode.NOT_FOUND, 'Decision not found')
  if (decision.undoneAt) fail(409, ErrorCode.CONFLICT, 'This decision was already undone')

  // `taskId`: only that task's part of the decision (one card of a board sort).
  const pending = decision.items.filter((item) => !item.undone && (!taskId || item.taskId === taskId))
  if (!pending.length) fail(404, ErrorCode.NOT_FOUND, 'Nothing of this decision is left to undo')
  const reverted = new Set<string>()
  const failed: DecisionFailure[] = []
  if (decision.kind === 'note') {
    for (const item of pending) reverted.add(item.taskId)
  } else {
    // A created task is deleted only while nobody changed it since it was logged.
    const deletable = new Set<string>()
    if (decision.kind === 'create') {
      const current = await listProjectTaskDtos(
        proj.id,
        pending.map((item) => item.taskId)
      )
      for (const dto of current) {
        const item = pending.find((entry) => entry.taskId === dto.id)
        if (item && (!item.updatedAt || Date.parse(item.updatedAt) === Date.parse(dto.updatedAt))) deletable.add(dto.id)
        else if (item) {
          failed.push({
            taskId: item.taskId,
            key: item.key,
            statusCode: 409,
            message: `${item.key} changed since, so it was not deleted`,
          })
        }
      }
      if (!deletable.size) fail(409, ErrorCode.CONFLICT, failed[0]?.message ?? 'The task is gone already')
    }
    const targets = decision.kind === 'create' ? pending.filter((item) => deletable.has(item.taskId)) : pending
    const results =
      decision.kind === 'create'
        ? await runTaskBulk(actor, {
            action: 'delete',
            items: targets.map((item) => ({ projectId: proj.id, taskId: item.taskId })),
          })
        : await runTaskBulk(actor, {
            action: 'update',
            items: pending.map((item) => ({
              projectId: proj.id,
              taskId: item.taskId,
              patch: item.before,
              ...(item.updatedAt ? { expectUpdatedAt: item.updatedAt } : {}),
            })),
          })
    for (const [index, result] of results.entries()) {
      const item = targets[index]
      if (result.ok) reverted.add(item.taskId)
      else {
        failed.push({
          taskId: item.taskId,
          key: item.key,
          statusCode: result.error.statusCode,
          message:
            result.error.statusCode === 409
              ? `${item.key} changed since, so it was left as it is`
              : result.error.message,
        })
      }
    }
    if (!reverted.size) firstFailure(results)
  }

  return { reverted, failed }
}

// ---------- end ----------

/**
 * Ends the meeting (once: a second call returns it as it is) and, for the call that ended it, posts the recap to the
 * project's Discord webhooks that take `meeting_recap`. Decisions and undos still writing their tasks are not cut
 * off: the recap then goes out when the last of them is recorded (`releaseSlot`).
 */
export async function endMeeting(
  proj: ProjectRow,
  meetingId: string,
  now: Date = new Date()
): Promise<{ view: MeetingView; ended: boolean }> {
  const { ended, postRecap } = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(taskMeeting)
      .where(and(eq(taskMeeting.id, meetingId), eq(taskMeeting.projectId, proj.id)))
      .for('update')
    if (!locked || locked.endedAt) return { ended: undefined, postRecap: false }
    const [row] = await tx.update(taskMeeting).set({ endedAt: now }).where(eq(taskMeeting.id, meetingId)).returning()
    // A decision or undo still writing its tasks (#281): the last of them posts the recap, with its change in it.
    return { ended: row, postRecap: !locked.inFlight.some((entry) => heldBack(entry, now)) }
  })
  if (ended && postRecap) {
    const view = await viewOf(proj, ended)
    queueMeetingRecap(proj, ended, view)
    return { view, ended: true }
  }
  // Decisions still writing (or a second End): show the meeting once they are recorded, so this screen's recap is
  // the one that goes to Discord. They take milliseconds; after END_WAIT_MS the meeting is shown as it is.
  let row = ended ?? (await loadMeeting(proj.id, meetingId))
  for (let waited = 0; row.inFlight.some((e) => heldBack(e, row.endedAt ?? now)) && waited < END_WAIT_MS; ) {
    await new Promise((resolve) => setTimeout(resolve, END_WAIT_STEP_MS))
    waited += END_WAIT_STEP_MS
    row = await loadMeeting(proj.id, meetingId)
  }
  return { view: await viewOf(proj, row), ended: Boolean(ended) }
}
