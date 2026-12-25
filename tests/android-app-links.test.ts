import { describe, expect, it } from 'vitest'
import { androidAssetLinks } from '~/server/utils/android-app-links'

const A = Array(32).fill('AB').join(':')
const B = Array(32).fill('0F').join(':')

describe('androidAssetLinks', () => {
  it('lists each app once with all its certificates', () => {
    const links = androidAssetLinks(
      ` io.veerify.app.debug=${B} , io.veerify.app=${A.toLowerCase()},io.veerify.app=${B},io.veerify.app=${A}`
    )
    expect(links).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'io.veerify.app', sha256_cert_fingerprints: [A, B] },
      },
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'io.veerify.app.debug', sha256_cert_fingerprints: [B] },
      },
    ])
  })

  it('drops anything that is not exactly an app id and a SHA-256 fingerprint', () => {
    for (const value of [
      undefined,
      '',
      `com.evil.app=${A}`,
      `io.veerify.app=${A.slice(3)}`,
      `io.veerify.app=${A}:AB`,
      `io.veerify.app=${A.replace(/:/g, '')}`,
      `io.veerify.app=${A}=x`,
      'io.veerify.app',
    ]) {
      expect(androidAssetLinks(value), String(value)).toEqual([])
    }
  })
})
