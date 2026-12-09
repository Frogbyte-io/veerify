/**
 * Recognising what Veerify created on GitHub (Stage 07B). Before posting an issue or a comment the worker records an
 * attempt (when, as whom, and a random id) and appends the id to the posted text as a hidden marker
 * (`<!-- veerify:<id> -->`, not rendered by GitHub). Only an object carrying that marker, written by whom the attempt
 * posted as and created after the attempt is ever taken as Veerify's own, whether it arrives as a webhook echo or is found after an answer was
 * lost (the marker is readable in the issue's source, so it alone is not proof); the marker is never part of what is
 * compared or shown in Veerify.
 */

// No leading whitespace in the pattern: that would make matching quadratic on long whitespace runs.
const MARKER = /<!-- veerify:([A-Za-z0-9-]{8,64}) -->\s*$/
const SKEW_MS = 60_000

export function withAttemptMarker(text: string, id: string): string {
  return `${text}\n\n<!-- veerify:${id} -->`
}

/** The attempt id a GitHub text ends with, or null. */
export function attemptMarkerOf(text: string | null | undefined): string | null {
  return MARKER.exec(text ?? '')?.[1] ?? null
}

export function stripAttemptMarker(text: string): string {
  const match = MARKER.exec(text)
  if (!match) return text
  const head = text.slice(0, match.index)
  return head.endsWith('\n\n') ? head.slice(0, -2) : head
}

/**
 * Whether a GitHub object (issue or comment) was written by whom an attempt posted as: `id:<n>` (a person, by their
 * immutable GitHub user id) or a login (the App's bot, or a person whose id was not known).
 */
export function writtenByAttempt(
  object: { user?: { id?: unknown; login?: unknown } | null },
  by: string | null
): boolean {
  if (!by) return false
  if (by.startsWith('id:')) {
    const id = object.user?.id
    return (typeof id === 'number' || typeof id === 'string') && String(id) === by.slice(3)
  }
  const login = typeof object.user?.login === 'string' ? object.user.login : null
  return Boolean(login && login.toLowerCase() === by.toLowerCase())
}

/**
 * Whether a GitHub object can be the one an attempt posted: not created before the attempt was recorded (allowing for
 * clock skew), so an older object someone edited the marker into is never adopted.
 */
export function createdAfterAttempt(object: { created_at?: unknown }, at: Date | null): boolean {
  const created = typeof object.created_at === 'string' ? Date.parse(object.created_at) : NaN
  return Boolean(at && Number.isFinite(created) && created >= attemptListingSince(at).getTime())
}

/** Where a listing of possible earlier attempts starts (GitHub's clock may differ a little from ours). */
export function attemptListingSince(at: Date): Date {
  return new Date(at.getTime() - SKEW_MS)
}
