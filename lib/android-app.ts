/**
 * The Android app's ids and sign-in links, shared by the server and the web app
 * (`docs/plans/2026-12-25-android-app.md`, stage 2).
 */

/** Release and debug builds. An app id is also the URL scheme the app answers to. */
export const ANDROID_APP_IDS = ['io.veerify.app', 'io.veerify.app.debug'] as const

export type AndroidAppId = (typeof ANDROID_APP_IDS)[number]

export function isAndroidAppId(value: unknown): value is AndroidAppId {
  return (ANDROID_APP_IDS as readonly unknown[]).includes(value)
}

/** A base64url SHA-256 (the PKCE S256 challenge) or 256 random bits (the handoff code): 43 characters. */
export const BASE64URL_256_BITS = /^[A-Za-z0-9_-]{43}$/

/**
 * `<app id>://signed-in?code=…`. Compared as text: older Chromium WebViews parse a custom scheme's host into the path,
 * so `new URL(…).hostname` cannot be relied on.
 */
export function signedInUrlPrefix(app: AndroidAppId): string {
  return `${app}://signed-in?`
}
