import { createPrivateKey, type KeyObject } from 'node:crypto'
import { createError } from 'h3'
import { createConsola } from 'consola'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'

const logger = createConsola().withTag('veerify').withTag('github')

/**
 * The Veerify GitHub App, configured from env (`docs/github-app.md`). All six variables, or GitHub is off.
 * Nothing in here is ever logged or returned.
 */
export interface GithubAppConfig {
  appId: string
  slug: string
  clientId: string
  clientSecret: string
  privateKey: KeyObject
  webhookSecret: string
  /** REST base, `https://api.github.com` (overridable for tests and GitHub Enterprise). */
  apiUrl: string
  /** Web base, `https://github.com`. */
  webUrl: string
}

export const GITHUB_APP_ENV = [
  'GITHUB_APP_ID',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_WEBHOOK_SECRET',
] as const

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,99}$/

/** The PEM as pasted (`\n` escapes allowed) or the base64 of the `.pem` file. */
export function parsePrivateKey(raw: string): KeyObject | null {
  let pem = raw.trim().replace(/\\n/g, '\n')
  if (!pem.includes('-----BEGIN')) {
    if (!/^[A-Za-z0-9+/=\s]+$/.test(pem)) return null
    pem = Buffer.from(pem, 'base64').toString('utf8').trim()
    if (!pem.includes('-----BEGIN')) return null
  }
  try {
    const key = createPrivateKey(pem)
    return key.asymmetricKeyType === 'rsa' ? key : null
  } catch {
    return null
  }
}

/** An absolute http(s) base without query or fragment, normalised (lowercase scheme and host, no trailing slash). */
function baseUrl(value: string | undefined, fallback: string): string | null {
  try {
    const raw = value?.trim() || fallback
    if (/[?#]/.test(raw)) return null
    const url = new URL(raw)
    if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
      return null
    }
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
  } catch {
    return null
  }
}

let cached: { signature: string; config: GithubAppConfig | null } | null = null

/** Reads the App config from `env`. `null` when GitHub is not set up (a partial setup is logged once). */
export function readGithubAppConfig(env: NodeJS.ProcessEnv = process.env): GithubAppConfig | null {
  const values = GITHUB_APP_ENV.map((name) => env[name]?.trim() ?? '')
  const signature = [...values, env.GITHUB_API_URL ?? '', env.GITHUB_WEB_URL ?? ''].join('\u0000')
  if (env === process.env && cached?.signature === signature) return cached.config

  const [appId, slug, clientId, clientSecret, privateKeyRaw, webhookSecret] = values
  const present = values.filter(Boolean).length
  let config: GithubAppConfig | null = null
  let problem: string | null = null

  if (present === 0) {
    problem = null
  } else if (present < values.length) {
    problem = `missing ${GITHUB_APP_ENV.filter((_, i) => !values[i]).join(', ')}`
  } else if (!/^\d+$/.test(appId)) {
    problem = 'GITHUB_APP_ID must be the numeric App ID'
  } else if (!SLUG_PATTERN.test(slug)) {
    problem = 'GITHUB_APP_SLUG must be the slug from github.com/apps/<slug>'
  } else {
    const privateKey = parsePrivateKey(privateKeyRaw)
    const apiUrl = baseUrl(env.GITHUB_API_URL, 'https://api.github.com')
    const webUrl = baseUrl(env.GITHUB_WEB_URL, 'https://github.com')
    if (!privateKey) {
      problem = 'GITHUB_APP_PRIVATE_KEY is not an RSA private key (PEM, or base64 of the .pem file)'
    } else if (!apiUrl) {
      problem = 'GITHUB_API_URL must be an absolute http(s) URL without query or fragment'
    } else if (!webUrl) {
      problem = 'GITHUB_WEB_URL must be an absolute http(s) URL without query or fragment'
    } else {
      config = { appId, slug, clientId, clientSecret, privateKey, webhookSecret, apiUrl, webUrl }
    }
  }

  if (env === process.env) {
    if (problem && cached?.signature !== signature) logger.warn(`GitHub App is not configured: ${problem}`)
    cached = { signature, config }
  }
  return config
}

/** The App config, or 503 `GITHUB_NOT_CONFIGURED`. */
export function requireGithubApp(): GithubAppConfig {
  const config = readGithubAppConfig()
  if (!config) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Service Unavailable',
      data: createErrorResponse(ErrorCode.GITHUB_NOT_CONFIGURED, 'GitHub is not set up on this server'),
    })
  }
  return config
}
