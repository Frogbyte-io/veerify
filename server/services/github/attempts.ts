/**
 * Recognising what Veerify created on GitHub (Stage 07B). Before posting an issue or a comment, the worker records when
 * it started and the GitHub login it posts as; only an object by that login, created since then (give or take a
 * minute of clock skew), is ever taken as Veerify's own, whether it arrives as a webhook echo or is found after an
 * answer was lost. Someone else's issue with the same title, or an older comment with the same text, never is.
 */

const ATTEMPT_SKEW_MS = 60_000

export function madeByAttempt(
  object: { user?: { login?: unknown } | null; created_at?: unknown },
  attempt: { at: Date | null; by: string | null }
): boolean {
  if (!attempt.at || !attempt.by) return false
  const login = typeof object.user?.login === 'string' ? object.user.login : null
  const created = typeof object.created_at === 'string' ? Date.parse(object.created_at) : Number.NaN
  return (
    login !== null &&
    login.toLowerCase() === attempt.by.toLowerCase() &&
    Number.isFinite(created) &&
    created >= attempt.at.getTime() - ATTEMPT_SKEW_MS
  )
}

/** Where a listing of possible earlier attempts starts. */
export function attemptListingSince(at: Date): Date {
  return new Date(at.getTime() - ATTEMPT_SKEW_MS)
}
