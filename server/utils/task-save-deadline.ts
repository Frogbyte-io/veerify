/** Margin taken off a save's deadline: the client gives up a little after it, never before the server stops. */
export const SAVE_DEADLINE_MARGIN_MS = 2_000

/**
 * The latest moment (server clock) this save may still get the task lock, from what the client sends:
 * `X-Veerify-Save-Timeout` (ms the client waits, counted from arrival) and, when the client knows the server's clock,
 * `X-Veerify-Save-Deadline` (that moment itself, so a request held up on the way does not start a fresh deadline). The
 * earlier wins, minus a margin; a save that only gets the lock after it is refused, since the client gave it up.
 */
export function saveDeadline(headers: Record<string, unknown> | undefined, now = Date.now()): number | undefined {
  const candidates: number[] = []
  const timeout = Number(headers?.['x-veerify-save-timeout'])
  if (Number.isFinite(timeout) && timeout >= 1_000) candidates.push(now + Math.min(timeout, 120_000))
  const deadline = Number(headers?.['x-veerify-save-deadline'])
  // Only a plausible moment counts (a skewed or forged one is ignored, never extending the timeout).
  if (Number.isFinite(deadline) && deadline > now - 86_400_000 && deadline < now + 180_000) candidates.push(deadline)
  return candidates.length ? Math.min(...candidates) - SAVE_DEADLINE_MARGIN_MS : undefined
}
