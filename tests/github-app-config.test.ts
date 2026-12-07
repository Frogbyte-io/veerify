import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { parsePrivateKey, readGithubAppConfig } from '../server/services/github/config'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    GITHUB_APP_ID: '123456',
    GITHUB_APP_SLUG: 'veerify-test',
    GITHUB_APP_CLIENT_ID: 'Iv23liTEST',
    GITHUB_APP_CLIENT_SECRET: 'client-secret',
    GITHUB_APP_PRIVATE_KEY: pem.replace(/\n/g, '\\n'),
    GITHUB_APP_WEBHOOK_SECRET: 'webhook-secret',
    ...overrides,
  }
}

describe('GitHub App config', () => {
  it('reads all six variables, with the PEM written with \\n escapes', () => {
    const config = readGithubAppConfig(env())
    expect(config).toMatchObject({
      appId: '123456',
      slug: 'veerify-test',
      clientId: 'Iv23liTEST',
      webhookSecret: 'webhook-secret',
      apiUrl: 'https://api.github.com',
      webUrl: 'https://github.com',
    })
    expect(config?.privateKey.asymmetricKeyType).toBe('rsa')
  })

  it('accepts the private key as base64 of the .pem file', () => {
    const config = readGithubAppConfig(env({ GITHUB_APP_PRIVATE_KEY: Buffer.from(pem).toString('base64') }))
    expect(config?.privateKey.asymmetricKeyType).toBe('rsa')
  })

  it('is off when nothing or only part of it is set', () => {
    expect(readGithubAppConfig({})).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_APP_WEBHOOK_SECRET: '' }))).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_APP_CLIENT_SECRET: '   ' }))).toBeNull()
  })

  it('refuses a non-numeric App ID, a bad slug and a key that is not an RSA private key', () => {
    expect(readGithubAppConfig(env({ GITHUB_APP_ID: 'veerify' }))).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_APP_SLUG: 'Not A Slug' }))).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_APP_PRIVATE_KEY: 'not-a-key' }))).toBeNull()
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' })
    expect(parsePrivateKey(ec.toString())).toBeNull()
  })

  it('takes API and web URLs from env without a trailing slash', () => {
    const config = readGithubAppConfig(
      env({ GITHUB_API_URL: 'https://ghe.example/api/v3/', GITHUB_WEB_URL: 'https://ghe.example/' })
    )
    expect(config).toMatchObject({ apiUrl: 'https://ghe.example/api/v3', webUrl: 'https://ghe.example' })
  })
})
