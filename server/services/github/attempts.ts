/**
 * Recognising what Veerify created on GitHub (Stage 07B). Before posting an issue or a comment the worker records an
 * attempt (when, as which login, and a random id) and appends the id to the posted text as a hidden marker
 * (`<!-- veerify:<id> -->`, not rendered by GitHub). Only an object carrying that marker is ever taken as Veerify's own,
 * whether it arrives as a webhook echo or is found after an answer was lost; the marker is never part of what is
 * compared or shown in Veerify.
 */

const MARKER = /\s*<!-- veerify:([A-Za-z0-9-]{8,64}) -->\s*$/
const SKEW_MS = 60_000

export function withAttemptMarker(text: string, id: string): string {
  return `${text}\n\n<!-- veerify:${id} -->`
}

/** The attempt id a GitHub text ends with, or null. */
export function attemptMarkerOf(text: string | null | undefined): string | null {
  return MARKER.exec(text ?? '')?.[1] ?? null
}

export function stripAttemptMarker(text: string): string {
  return text.replace(MARKER, '')
}

/** Where a listing of possible earlier attempts starts (GitHub's clock may differ a little from ours). */
export function attemptListingSince(at: Date): Date {
  return new Date(at.getTime() - SKEW_MS)
}
