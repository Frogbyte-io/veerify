/**
 * Is `value` a path on the app's own origin (`/x`)? Refuses full URLs, protocol-relative `//x`, `/\x` (browsers read
 * the backslash as a slash) and control characters (URL parsers strip tabs and newlines, turning `/\t/x` into `//x`).
 * Used for notification links, on the server before sending and in the app before navigating.
 */
export function isAppRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/')) return false
  if (value[1] === '/' || value[1] === '\\') return false
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(value)
}
