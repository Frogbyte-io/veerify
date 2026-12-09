/**
 * What may be logged about an error whose message can carry user content: its name and a Postgres error code (SQLSTATE,
 * also when wrapped in `cause`). Database errors put the query's bound parameters in their message (issue titles,
 * notification text), so the message itself is never logged.
 */
export function safeErrorFields(error: unknown): { errorName: string; code?: string } {
  const errorName = error instanceof Error ? error.name : typeof error
  for (let current: unknown = error, depth = 0; current && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return { errorName, code }
    current = (current as { cause?: unknown }).cause
  }
  return { errorName }
}
