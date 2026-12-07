import { createHash, generateKeyPairSync } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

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

// A throwaway GitHub App for the e2e server (tests/e2e/tasks-github.spec.ts): a key generated per run and fake ids.
// The browser never reaches GitHub; specs intercept github.com. Never a real App.
const e2eGithubApp: Record<string, string> = process.env.GITHUB_APP_ID
  ? {}
  : {
      GITHUB_APP_ID: '424242',
      GITHUB_APP_SLUG: 'veerify-e2e',
      GITHUB_APP_CLIENT_ID: 'Iv23liE2E',
      GITHUB_APP_CLIENT_SECRET: 'e2e-client-secret',
      GITHUB_APP_PRIVATE_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 })
        .privateKey.export({ type: 'pkcs1', format: 'pem' })
        .toString(),
      GITHUB_APP_WEBHOOK_SECRET: 'e2e-webhook-secret',
      // Server-side GitHub API calls go nowhere: an e2e run never reaches GitHub.
      GITHUB_API_URL: 'http://127.0.0.1:9',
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
        command: process.env.CI
          ? `yarn build && yarn preview --host localhost --port ${PORT}`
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
          ...e2eGithubApp,
        },
      },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
})
