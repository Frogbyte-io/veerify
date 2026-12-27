/**
 * Veerify's own legal pages (`/privacy`, `/terms`, `/delete-account`). They speak for Frogbyte AS and the service at
 * app.veerify.io, so they exist only there: other people's installs answer 404 and don't mention them.
 */
export const LEGAL_HOST = 'app.veerify.io'

export const LEGAL_OPERATOR = 'Frogbyte AS'
export const LEGAL_EMAIL = 'post@frogbyte.io'
/** Change it with every change of substance to the texts. */
export const LEGAL_UPDATED = '27 December 2026'

/** `dashboardDomain` is the runtime config value; the Android app and the browser load the same host. */
export function hasLegalPages(dashboardDomain: unknown): boolean {
  return dashboardDomain === LEGAL_HOST
}
