/** Android App Links from `ANDROID_APP_LINKS` (`<app id>=<SHA-256 of the signing certificate>`, comma separated). */

import { ANDROID_APP_IDS, isAndroidAppId } from '~/lib/android-app'

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/

export interface AssetLink {
  relation: string[]
  target: { namespace: 'android_app'; package_name: string; sha256_cert_fingerprints: string[] }
}

/** The `assetlinks.json` statements; entries that do not parse exactly are dropped. */
export function androidAssetLinks(value: string | undefined): AssetLink[] {
  const fingerprints = new Map<string, Set<string>>()
  for (const entry of (value ?? '').split(',')) {
    const [app, fingerprint, ...rest] = entry.split('=').map((part) => part.trim())
    const normalized = fingerprint?.toUpperCase() ?? ''
    if (rest.length || !isAndroidAppId(app) || !FINGERPRINT.test(normalized)) continue
    fingerprints.set(app, (fingerprints.get(app) ?? new Set()).add(normalized))
  }
  return ANDROID_APP_IDS.filter((app) => fingerprints.has(app)).map((app) => ({
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: app, sha256_cert_fingerprints: [...fingerprints.get(app)!] },
  }))
}
