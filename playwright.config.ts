import { createHash, generateKeyPairSync } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { E2E_GITHUB } from './tests/e2e/helpers/github-app'
import { FAKE_LLM } from './tests/e2e/helpers/fake-llm'

const PORT = Number(process.env.PLAYWRIGHT_PORT || 4173)
const baseURL = process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${PORT}`
const betterAuthSecret = process.env.BETTER_AUTH_SECRET || 'playwright-e2e-secret'
const trustedOrigins = Array.from(
  new Set([baseURL, `http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, `http://preview-org.localhost:${PORT}`])
)

/** This checkout's folder name plus a hash of its full path: two worktrees with the same name stay apart. */
function localRunFolder() {
  const cwd = process.cwd()
  return `${basename(cwd)}-${createHash('sha256').update(cwd).digest('hex').slice(0, 8)}`
}

// The e2e server always runs a throwaway GitHub App (tests/e2e/helpers/github-app.ts), overriding any GITHUB_APP_*
// or GitHub URL a local .env holds, so the GitHub App flows never use a real App or reach GitHub. A key is generated
// per run. (The older GitHub OAuth login and integration, GITHUB_CLIENT_ID/SECRET, are not covered by this.)
// This env only reaches a server Playwright starts in this run (its webhook secret and slug carry a per-run marker):
// with PLAYWRIGHT_BASE_URL or a server already listening on the port (reuseExistingServer, local runs), every GitHub
// spec stops in its first beforeAll (requireFakeGithubApp).
const e2eGithubApp: Record<string, string> = {
  GITHUB_APP_ID: E2E_GITHUB.appId,
  GITHUB_APP_SLUG: E2E_GITHUB.slug,
  GITHUB_APP_CLIENT_ID: E2E_GITHUB.clientId,
  GITHUB_APP_CLIENT_SECRET: E2E_GITHUB.clientSecret,
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs1', format: 'pem' })
    .toString(),
  GITHUB_APP_WEBHOOK_SECRET: E2E_GITHUB.webhookSecret,
  GITHUB_WEB_URL: E2E_GITHUB.webUrl,
  GITHUB_API_URL: E2E_GITHUB.apiUrl,
}

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 1 : undefined,
  maxFailures: process.env.CI ? 1 : undefined,
  timeout: process.env.CI ? 60_000 : 90_000,
  // The Neon-backed suite runs serially (120+ workflows) and takes 18-24 minutes
  // depending on Neon latency, so 24 minutes was hit intermittently. Leave a
  // buffer below the CI job's 45-minute `timeout-minutes` for artifact upload.
  globalTimeout: process.env.CI ? 40 * 60_000 : undefined,
  expect: {
    timeout: process.env.CI ? 10_000 : 15_000,
  },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  globalSetup: './tests/e2e/global.setup.ts',
  // Locally the app runs as `nuxt dev`, whose file watcher covers the repository: screenshots, videos and traces
  // written into the worktree during parallel runs made it regenerate its templates mid-run (pages then stalled for
  // a minute). Keep them outside the worktree there; CI (a built preview, artifacts uploaded from test-results)
  // keeps the default.
  outputDir: process.env.CI ? 'test-results' : join(tmpdir(), 'veerify-e2e', localRunFolder(), 'test-results'),
  use: {
    baseURL,
    trace: process.env.CI ? 'retain-on-failure' : 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        // PLAYWRIGHT_PREBUILT=1 serves an existing .output (CI downloads it from the Build job).
        command: process.env.CI
          ? `${process.env.PLAYWRIGHT_PREBUILT === '1' ? '' : 'yarn build && '}yarn preview --host localhost --port ${PORT}`
          : `yarn dev --host localhost --port ${PORT}`,
        url: `${baseURL}/login`,
        timeout: 300_000,
        reuseExistingServer: !process.env.CI,
        env: {
          ...process.env,
          BETTER_AUTH_SECRET: betterAuthSecret,
          BETTER_AUTH_URL: baseURL,
          BETTER_AUTH_TRUSTED_ORIGINS: trustedOrigins.join(','),
          NUXT_DEVTOOLS_ENABLED: 'false',
          // Customer sending domains run against the in-memory fake provider (never in production).
          // `??` keeps any value the caller already exported, including an explicit empty string.
          SUPPORT_SENDING_DOMAINS_ENABLED: process.env.SUPPORT_SENDING_DOMAINS_ENABLED ?? 'true',
          SUPPORT_SENDING_DOMAIN_PROVIDER: process.env.SUPPORT_SENDING_DOMAIN_PROVIDER ?? 'fake',
          // Test-only key so encrypted settings (Discord webhooks) can be saved; never a production value.
          SECRETS_ENCRYPTION_KEY: process.env.SECRETS_ENCRYPTION_KEY || 'e2e0'.repeat(16),
          // Better-Auth's own limiter allows 3 sign-ins per 10 s per IP, and every spec signs in from 127.0.0.1.
          // Test-only: ignored unless BETTER_AUTH_URL is loopback http and, on a production build, CI is set
          // (lib/e2e-auth-rate-limit.ts).
          E2E_DISABLE_AUTH_RATE_LIMIT: '1',
          // Compiles the bypass into the server `yarn build` / `yarn dev` makes here (nuxt.config.ts nitro.replace).
          E2E_AUTH_RATE_LIMIT_BYPASS_BUILD: '1',
          ...e2eGithubApp,
          // Workspace AI keys talk to a local fake (tests/e2e/helpers/fake-llm.ts), never a real provider.
          ANTHROPIC_API_BASE_URL: FAKE_LLM.url,
        },
      },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
})
