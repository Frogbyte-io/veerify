#!/usr/bin/env node
// Reads your tasks and inbox counts from Veerify and posts a summary to a TRMNL webhook plugin.
// Read-only against Veerify; one POST to TRMNL per run. Requires Node 22+, no dependencies.
//
//   VEERIFY_API_KEY_FILE=... TRMNL_WEBHOOK_URL_FILE=... node publish.mjs
//   VEERIFY_API_KEY_FILE=... node publish.mjs --dry-run    # print what would be sent, post nothing
//
// See README.md for every setting.
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { collect } from './collect.mjs'
import { MAX_PAYLOAD_BYTES, summarize, webhookBody } from './summary.mjs'

const POST_TIMEOUT_MS = 15_000
const env = process.env

try {
  await main()
} catch (error) {
  console.error(`veerify-trmnl: ${error.message}`)
  process.exitCode = 1
}

async function main() {
  const { values: flags } = parseArgs({ options: { 'dry-run': { type: 'boolean', default: false } } })
  const url = secureUrl('VEERIFY_URL', env.VEERIFY_URL || 'https://app.veerify.io').href.replace(/\/+$/, '')
  const key = secret('VEERIFY_API_KEY', 'veerify-key')

  const input = await collect({ url, key })
  const summary = summarize(input, {
    now: Date.now(),
    timeZone: env.VEERIFY_TRMNL_TIME_ZONE || undefined,
    titles: env.VEERIFY_TRMNL_TITLES !== '0',
  })
  const body = webhookBody(summary, Number(env.VEERIFY_TRMNL_MAX_BYTES) || MAX_PAYLOAD_BYTES)
  if (flags['dry-run']) {
    console.log(JSON.stringify(summary, null, 2))
    return
  }

  const webhook = secureUrl('The TRMNL webhook URL', secret('TRMNL_WEBHOOK_URL', 'trmnl-webhook'))
  await post(webhook, body)
  // A failed section is on the screen as "No data"; the exit code makes it visible in systemd too.
  if (summary.errors.length) throw new Error(`posted without ${summary.errors.join('; ')}`)
  console.log('veerify-trmnl: posted')
}

async function post(webhook, body) {
  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  }).catch(() => {
    throw new Error('the TRMNL webhook could not be reached')
  })
  if (response.ok) return
  // Never echo the URL: it is the only credential for writing to the screen.
  const hints = {
    403: ' (the account needs a device with Developer edition)',
    422: ' (payload too large)',
    429: ' (rate limited: 12 posts an hour, 30 with TRMNL+)',
  }
  throw new Error(`the TRMNL webhook answered HTTP ${response.status}${hints[response.status] ?? ''}`)
}

/** `NAME_FILE`, else the systemd credential, else `NAME` itself. */
function secret(name, credential) {
  const file =
    env[`${name}_FILE`] || (env.CREDENTIALS_DIRECTORY ? `${env.CREDENTIALS_DIRECTORY}/${credential}` : undefined)
  let value = env[name]
  if (file) {
    try {
      value = readFileSync(file, 'utf8')
    } catch (error) {
      throw new Error(`cannot read ${name}_FILE: ${error.code}`, { cause: error })
    }
  }
  if (!value?.trim()) throw new Error(`set ${name}_FILE (or ${name})`)
  return value.trim()
}

/** Both URLs carry a credential: https only, except for a server on this machine. */
function secureUrl(name, value) {
  const url = URL.canParse(value) ? new URL(value) : null
  const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!url || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error(`${name} must be an https URL`)
  }
  return url
}
