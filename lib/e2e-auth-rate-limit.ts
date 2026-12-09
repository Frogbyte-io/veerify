/**
 * Test-only switch that turns off Better-Auth's built-in rate limiter for end-to-end runs.
 *
 * Playwright signs in dozens of users from one address (127.0.0.1), and Better-Auth's sign-in rule
 * (3 requests per 10 s per client IP) answers 429 from the third login on. Real users each have their
 * own IP, so production keeps the limiter. The app's own limiter (`server/utils/rate-limit.ts`) is not
 * affected by this switch.
 *
 * Every condition must hold, so the switch cannot be turned on by one stray variable:
 * - `E2E_DISABLE_AUTH_RATE_LIMIT` is exactly `1`;
 * - the app URL (`BETTER_AUTH_URL`) is plain http on a loopback host (localhost, 127.0.0.1, ::1);
 * - `APP_DOMAIN` (the hosts Better-Auth serves) is unset or a loopback host, so a deployment that serves a public
 *   domain behind a proxy keeps the limiter even if the other variables leak into it;
 * - outside development and test (any production build, including `yarn preview`), `CI` is also set
 *   to `1` or `true`.
 *
 * Set only by `playwright.config.ts` (webServer env) and the CI E2E job. See `docs/agent/workflows.md`.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

type Env = Record<string, string | undefined>

function isLoopbackHttpUrl(value: string | undefined): boolean {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

/** Whether Better-Auth's rate limiter is switched off for an end-to-end run (see the module comment). */
export function isAuthRateLimitDisabledForE2e(env: Env = process.env): boolean {
  if (env.E2E_DISABLE_AUTH_RATE_LIMIT !== '1') return false
  if (!isLoopbackHttpUrl(env.BETTER_AUTH_URL)) return false
  if (env.APP_DOMAIN && !LOOPBACK_HOSTS.has(env.APP_DOMAIN)) return false
  const devOrTest = env.NODE_ENV === 'development' || env.NODE_ENV === 'test'
  if (!devOrTest && env.CI !== '1' && env.CI !== 'true') return false
  return true
}
