/**
 * Test-only switch that turns off Better-Auth's built-in rate limiter for end-to-end runs.
 *
 * Playwright signs in dozens of users from one address (127.0.0.1), and Better-Auth's sign-in rule
 * (3 requests per 10 s per client IP) answers 429 from the third login on. Real users each have their
 * own IP, so production keeps the limiter. The app's own limiter (`server/utils/rate-limit.ts`) is not
 * affected by this switch.
 *
 * The switch is compiled in only when the server itself was built with `E2E_AUTH_RATE_LIMIT_BYPASS_BUILD=1`
 * (`nitro.replace` in nuxt.config.ts), a build-only name that only Playwright's own server and CI's E2E build pass. A deployed build never has it, so
 * no runtime variable can turn it on there. In such a build, every condition below must also hold:
 * - `E2E_DISABLE_AUTH_RATE_LIMIT` is exactly `1`;
 * - the app URL (`BETTER_AUTH_URL`) is plain http on a loopback host (localhost, 127.0.0.1, ::1);
 * - `APP_DOMAIN` (the hosts Better-Auth serves) is unset or a loopback host, so a deployment that serves a public
 *   domain behind a proxy keeps the limiter even if the other variables leak into it;
 * - outside development and test (any production build, including `yarn preview`), `CI` is also set
 *   to `1` or `true`.
 *
 * Even then the limiter stays on for every request that did not come straight to a loopback address
 * (`isDirectLoopbackRequest`), so a deployed server behind a proxy keeps it for its real users even if all of the
 * above leak into its environment.
 *
 * Set only by `playwright.config.ts` (webServer env) and the CI E2E job. See `docs/agent/workflows.md`.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

type Env = Record<string, string | undefined>

function isLoopbackHost(value: string | null | undefined): boolean {
  if (!value) return false
  try {
    return LOOPBACK_HOSTS.has(new URL(`http://${value}`).hostname)
  } catch {
    return false
  }
}

function isLoopbackHttpUrl(value: string | undefined): boolean {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

declare const __E2E_AUTH_RATE_LIMIT_BYPASS_BUILD__: boolean | undefined

/** Whether this server was built for an end-to-end run (replaced at build time; undefined outside a Nitro build). */
const bypassBuiltIn: boolean =
  typeof __E2E_AUTH_RATE_LIMIT_BYPASS_BUILD__ !== 'undefined' && __E2E_AUTH_RATE_LIMIT_BYPASS_BUILD__ === true

/** Whether Better-Auth's rate limiter is switched off for an end-to-end run (see the module comment). */
export function isAuthRateLimitDisabledForE2e(env: Env = process.env, builtForE2e: boolean = bypassBuiltIn): boolean {
  if (!builtForE2e) return false
  if (env.E2E_DISABLE_AUTH_RATE_LIMIT !== '1') return false
  if (!isLoopbackHttpUrl(env.BETTER_AUTH_URL)) return false
  if (env.APP_DOMAIN && !LOOPBACK_HOSTS.has(env.APP_DOMAIN)) return false
  const devOrTest = env.NODE_ENV === 'development' || env.NODE_ENV === 'test'
  if (!devOrTest && env.CI !== '1' && env.CI !== 'true') return false
  return true
}

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * Whether a request came straight to a loopback address: its URL host and any `Host` / `X-Forwarded-Host` header are
 * loopback, and any `X-Forwarded-For` lists only loopback clients. A request a proxy forwarded for a public host or a
 * remote client fails this, so it keeps the limiter.
 */
export function isDirectLoopbackRequest(request: Request): boolean {
  let urlHost: string
  try {
    urlHost = new URL(request.url).hostname
  } catch {
    return false
  }
  if (!LOOPBACK_HOSTS.has(urlHost)) return false
  for (const name of ['host', 'x-forwarded-host']) {
    const value = request.headers.get(name)
    if (value !== null && !value.split(',').every((host) => isLoopbackHost(host.trim()))) return false
  }
  const forwardedFor = request.headers.get('x-forwarded-for')
  if (forwardedFor !== null && !forwardedFor.split(',').every((ip) => LOOPBACK_IPS.has(ip.trim()))) return false
  return true
}
