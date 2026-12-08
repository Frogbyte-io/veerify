import { generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isGithubNotConfigured } from '../lib/github-install'
import { parsePrivateKey, readGithubAppConfig, requireGithubApp } from '../server/services/github/config'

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

afterEach(() => {
  vi.unstubAllEnvs()
})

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

  it('answers 503 GITHUB_NOT_CONFIGURED without the App env, and the client recognises it', () => {
    vi.stubEnv('GITHUB_APP_ID', '')
    let error: unknown
    try {
      requireGithubApp()
    } catch (err) {
      error = err
    }
    expect(error).toMatchObject({ statusCode: 503, data: { error: { code: 'GITHUB_NOT_CONFIGURED' } } })
    // As $fetch reports it: Nitro nests the createError data under data.data.
    expect(isGithubNotConfigured({ data: { data: (error as { data: unknown }).data } })).toBe(true)
    expect(isGithubNotConfigured({ data: { data: { error: { code: 'FORBIDDEN' } } } })).toBe(false)
  })

  it('takes API and web URLs from env without a trailing slash', () => {
    const config = readGithubAppConfig(
      env({ GITHUB_API_URL: 'https://ghe.example/api/v3/', GITHUB_WEB_URL: 'https://ghe.example/' })
    )
    expect(config).toMatchObject({ apiUrl: 'https://ghe.example/api/v3', webUrl: 'https://ghe.example' })
  })

  it('refuses API and web URLs that are not absolute http(s) URLs', () => {
    expect(readGithubAppConfig(env({ GITHUB_API_URL: 'ghe.example/api/v3' }))).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_WEB_URL: 'ftp://ghe.example' }))).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_API_URL: 'https://ghe.example/api/v3?x=1' }))).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_API_URL: 'https://ghe.example/api/v3?' }))).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_WEB_URL: 'https://ghe.example#' }))).toBeNull()
    expect(readGithubAppConfig(env({ GITHUB_WEB_URL: 'HTTPS://GHE.example/' }))).toMatchObject({
      webUrl: 'https://ghe.example',
    })
  })
})
