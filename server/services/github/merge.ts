import type { TaskSyncField } from '~/server/database/schema/tasks'
import { normalizeGithubText, sortedIds, type IssueFields } from './mapping'

/**
 * The three-way merge between a task and its GitHub issue (Stage 07), used both ways: inbound (07A, a delivery or a
 * read) and outbound (07B, a push). Pure. Per field, `local` (the task in GitHub form), `remote` (the issue) and
 * `base` (the snapshot both agreed on last):
 * - `local == remote`: converge, the snapshot takes the value (this is also why echoes of our own writes are
 *   harmless: they carry the value the task already has);
 * - only `remote` differs from `base`: apply it to the task;
 * - only `local` differs from `base`: push it (07B), the snapshot stays until GitHub answers;
 * - both differ, from `base` and from each other: a conflict; neither side changes and the snapshot stays (with
 *   `remoteWins`, for a repository synced GitHub → Veerify only, GitHub's value is applied instead).
 * Assignees merge as sets, element by element, so they never conflict.
 */

export type ScalarField = Exclude<TaskSyncField, 'assignees'>

const SCALARS: ScalarField[] = ['title', 'description', 'open', 'type', 'priority']

export interface MergeResult {
  /** What to write to the task. */
  applyLocal: Partial<IssueFields>
  /** What to write to the issue (07B). */
  push: Partial<IssueFields>
  /** The new snapshot. */
  snapshot: IssueFields
  conflicts: Partial<Record<TaskSyncField, { veerify: unknown; github: unknown }>>
}

function sameSet(a: number[], b: number[]): boolean {
  const left = sortedIds(a)
  const right = sortedIds(b)
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/**
 * Assignee sets. `isMappable` tells which GitHub users are Veerify users who can open the project: only those are
 * compared with the task, so GitHub-only assignees are never "removed" by the task and stay on GitHub. Each user's
 * membership is merged on its own: whoever changed it from the base wins (both sides changing one user can only be
 * the same change). The snapshot is the issue's whole set: what is still to push stays visible as `local != base`.
 */
export function mergeAssignees(
  local: number[],
  remote: number[],
  base: number[],
  isMappable: (githubUserId: number) => boolean
): { merged: number[]; applyLocal: boolean; push: boolean; snapshot: number[] } {
  const remoteMapped = new Set(remote.filter(isMappable))
  const baseMapped = new Set(base.filter(isMappable))
  const localSet = new Set(local)
  const merged = sortedIds(
    [...new Set([...localSet, ...remoteMapped, ...baseMapped])].filter((id) =>
      baseMapped.has(id) ? localSet.has(id) && remoteMapped.has(id) : localSet.has(id) || remoteMapped.has(id)
    )
  )
  return {
    merged,
    applyLocal: !sameSet(merged, local),
    push: !sameSet(merged, [...remoteMapped]),
    snapshot: sortedIds(remote),
  }
}

/**
 * Mapped labels (Stage 08B), by GitHub label id: a set merge like `mergeAssignees`, never a conflict. All three sides
 * are already only mapped ids. Each label is merged on its own: whoever changed it from the base wins. The snapshot is
 * GitHub's side; what is still to push stays visible as `local != base`.
 */
export function mergeLabels(
  local: number[],
  remote: number[],
  base: number[]
): { merged: number[]; applyLocal: boolean; push: boolean; snapshot: number[] } {
  const localSet = new Set(local)
  const remoteSet = new Set(remote)
  const baseSet = new Set(base)
  const merged = sortedIds(
    [...new Set([...local, ...remote, ...base])].filter((id) =>
      baseSet.has(id) ? localSet.has(id) && remoteSet.has(id) : localSet.has(id) || remoteSet.has(id)
    )
  )
  return {
    merged,
    applyLocal: !sameSet(merged, local),
    push: !sameSet(merged, remote),
    snapshot: sortedIds(remote),
  }
}

/**
 * Merges every synced field. A `null` type or priority on the issue means "unknown" (no label or several) and counts
 * as unchanged; a `null` one in the snapshot counts as the task's value. `remoteWins` (a repository synced GitHub →
 * Veerify only) applies GitHub's value where both sides changed instead of recording a conflict.
 */
export function mergeIssue(
  local: IssueFields,
  remote: IssueFields,
  base: IssueFields,
  isMappable: (githubUserId: number) => boolean = () => true,
  options: { remoteWins?: boolean } = {}
): MergeResult {
  const result: MergeResult = { applyLocal: {}, push: {}, snapshot: { ...base }, conflicts: {} }
  // Scalars written by field name; the values come from the same field of the other objects.
  const applyLocal = result.applyLocal as Record<ScalarField, unknown>
  const push = result.push as Record<ScalarField, unknown>
  const snapshot = result.snapshot as unknown as Record<ScalarField, unknown>
  for (const field of SCALARS) {
    const localValue = local[field]
    const baseValue = base[field] ?? localValue
    const remoteValue = remote[field] ?? baseValue
    // Descriptions compare with `@login` case-folded (GitHub logins are case-insensitive): `@ALICE` written on GitHub
    // and `@alice` written back from Veerify are the same text. The values themselves are kept as written.
    const same = (a: unknown, b: unknown) =>
      field === 'description' ? normalizeGithubText(String(a)) === normalizeGithubText(String(b)) : a === b
    if (same(localValue, remoteValue)) {
      snapshot[field] = remoteValue
    } else if (same(localValue, baseValue)) {
      applyLocal[field] = remoteValue
      snapshot[field] = remoteValue
    } else if (same(remoteValue, baseValue)) {
      push[field] = localValue
      snapshot[field] = baseValue
    } else if (options.remoteWins) {
      // GitHub → Veerify only (07C): a field changed on both sides takes GitHub's value, never a conflict.
      applyLocal[field] = remoteValue
      snapshot[field] = remoteValue
    } else {
      result.conflicts[field] = { veerify: localValue, github: remoteValue }
      snapshot[field] = baseValue
    }
  }
  const assignees = mergeAssignees(local.assignees, remote.assignees, base.assignees, isMappable)
  if (assignees.applyLocal) result.applyLocal.assignees = assignees.merged
  // The push writes the issue's whole list: GitHub-only assignees stay on it.
  if (assignees.push) {
    result.push.assignees = sortedIds([...assignees.merged, ...remote.assignees.filter((id) => !isMappable(id))])
  }
  result.snapshot.assignees = assignees.snapshot
  if (local.labels && remote.labels && base.labels) {
    const labels = mergeLabels(local.labels, remote.labels, base.labels)
    // One-way (07C): GitHub's labels win, nothing is pushed.
    if (options.remoteWins) {
      if (!sameSet(labels.snapshot, local.labels)) result.applyLocal.labels = labels.snapshot
    } else {
      if (labels.applyLocal) result.applyLocal.labels = labels.merged
      if (labels.push) result.push.labels = labels.merged
    }
    result.snapshot.labels = labels.snapshot
  }
  return result
}

export type CommentMergeAction = 'converge' | 'apply_remote' | 'push'

/**
 * One comment, both sides in GitHub form: equal → converge; only one side changed from the snapshot → that side;
 * both changed → the newer `updatedAt` wins (GitHub on a tie). Mentions compare case-folded, like descriptions.
 */
export function mergeComment(
  local: { body: string; updatedAt: Date },
  remote: { body: string; updatedAt: Date },
  base: string
): { action: CommentMergeAction; snapshot: string } {
  const [localKey, remoteKey, baseKey] = [local.body, remote.body, base].map(normalizeGithubText)
  if (localKey === remoteKey) return { action: 'converge', snapshot: remote.body }
  if (localKey === baseKey) return { action: 'apply_remote', snapshot: remote.body }
  if (remoteKey === baseKey) return { action: 'push', snapshot: base }
  return local.updatedAt.getTime() > remote.updatedAt.getTime()
    ? { action: 'push', snapshot: base }
    : { action: 'apply_remote', snapshot: remote.body }
}
