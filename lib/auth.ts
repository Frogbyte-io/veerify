import { betterAuth } from 'better-auth'
import { APIError } from 'better-auth/api'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { magicLink, multiSession, organization, testUtils, twoFactor } from 'better-auth/plugins'
import { db } from '../server/database/drizzle'
import * as schema from '../server/database/schema/index'
import { isReservedSlug } from '../server/utils/reserved-slugs'
import { claimImportedActivityInBackground, isVerificationPath } from '../server/services/imports/claim'
import { restoreLastContext } from '../server/utils/last-context'
import { critterAvatarUrl, randomCritterSeed } from './critter-avatar'
import { betterAuthSecrets } from '../server/utils/auth-secrets'
import { readGithubAppConfig } from '../server/services/github/config'
import { withAccountConflicts } from '../server/services/auth/account-adapter'
import {
  forgetGithubIdentity,
  recordGithubIdentity,
  rememberGithubProfile,
} from '../server/services/auth/github-identity'
import {
  allowGithubAccountCreate,
  finishGithubMoveCallback,
  onVerifiedGithubProfile,
  runInGithubCallbackScope,
} from '../server/services/auth/github-move'
import { nativeAppSignIn } from '../server/services/auth/native-app-plugin'
import {
  sendEmailVerificationEmail,
  sendMagicLinkEmail,
  sendOrganizationInvitationEmail,
  sendPasswordResetEmail,
} from './email'
import { createConsola } from 'consola'
import { isAuthRateLimitDisabledForE2e, isDirectLoopbackRequest } from './e2e-auth-rate-limit'

const logger = createConsola().withTag('veerify').withTag('auth')

// The membership service is loaded lazily so this module's import graph stays small.
const loadMembership = () => import('../server/services/organization-membership')

async function liftSignupBlock(organizationId: string, userId: string, memberId: string) {
  try {
    const { clearSignupBlock } = await loadMembership()
    await clearSignupBlock({ organizationId, userId, memberId })
  } catch (error) {
    logger.error('Failed to clear signup block', { organizationId, userId, memberId, error })
  }
}

const appDomain = process.env.APP_DOMAIN || 'localhost'
const defaultAppBaseUrl = process.env.BETTER_AUTH_URL || 'http://localhost:3000'
const supportsCrossSubdomainCookies = appDomain !== 'localhost' && appDomain !== '127.0.0.1' && appDomain !== '[::1]'
// Pinned rather than left to Better Auth's per-request protocol sniffing. Route-issued
// cookies see the proxied request protocol while programmatic `auth.api.getSession()`
// calls have no request to sniff, so the two disagree on the `__Secure-` prefix whenever
// local development is fronted by an HTTPS reverse proxy (for example, Tailscale Serve).
// Production stays fail-safe: secure cookies are forced regardless of how the base URL
// is configured, matching the default this replaces.
const useSecureCookies = defaultAppBaseUrl.startsWith('https://') || process.env.NODE_ENV === 'production'
const betterAuthSecret =
  process.env.BETTER_AUTH_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'veerify-dev-auth-secret-v1')

// Pinning `useSecureCookies` removed Better Auth's per-request protocol sniff,
// which would previously have noticed HTTPS on its own. A deployment served over
// TLS but started without `NODE_ENV=production` and without an HTTPS
// BETTER_AUTH_URL now issues cookies with no `Secure` attribute, so a single
// downgraded request would expose the session. That combination is always a
// misconfiguration; say so loudly at startup rather than failing silently.
// (The shipped Dockerfile sets NODE_ENV=production, so this targets the
// hand-rolled `node .output/server/index.mjs` shape.)
if (!useSecureCookies && process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
  logger.warn(
    'Session cookies will be issued without the Secure attribute. Set BETTER_AUTH_URL to your public https:// origin (or NODE_ENV=production) before serving over TLS.',
    { betterAuthUrl: defaultAppBaseUrl, nodeEnv: process.env.NODE_ENV ?? 'unset' }
  )
}

if (!betterAuthSecret) {
  throw new Error('BETTER_AUTH_SECRET is required in production')
}

// End-to-end runs only (lib/e2e-auth-rate-limit.ts): Playwright signs everyone in from 127.0.0.1, which Better-Auth's
// sign-in limit (3 per 10 s per IP) refuses from the third login on. Needs an E2E build, the flag, a loopback http app
// URL and, in a production build, CI=1 or true.
const authRateLimitDisabledForE2e = isAuthRateLimitDisabledForE2e()
if (authRateLimitDisabledForE2e) {
  logger.warn(
    'E2E_DISABLE_AUTH_RATE_LIMIT is active: Better-Auth rate limiting is OFF for requests sent straight to a loopback address. This must only happen in an end-to-end test run.'
  )
} else if (process.env.E2E_DISABLE_AUTH_RATE_LIMIT) {
  logger.warn(
    'E2E_DISABLE_AUTH_RATE_LIMIT is set but ignored here (not an end-to-end build or setup); Better-Auth rate limiting stays on. Remove it from this environment.'
  )
}

// "Sign in with GitHub" runs on the Veerify GitHub App's OAuth client (docs/github-app.md), and only when the whole
// App config is valid. Existing GitHub users keep their Veerify user: better-auth finds their account row by the
// numeric GitHub user id (`account.accountId`), which is the same for the App as it was for the old OAuth app.
const githubApp = readGithubAppConfig()

function resolveInvitationBaseUrl(request?: Request) {
  if (request?.url) {
    try {
      return new URL(request.url).origin
    } catch {
      // Ignore malformed request URLs and fall back to configured app URL.
    }
  }

  return defaultAppBaseUrl
}

export const auth = betterAuth({
  // Dynamic base URL: resolves from incoming request headers (x-forwarded-host / x-forwarded-proto)
  // so the same config works across local dev, staging, preview deployments, and production.
  baseURL: {
    allowedHosts: [appDomain, `*.${appDomain}`],
    fallback: process.env.BETTER_AUTH_URL || 'http://localhost:3000',
    protocol: 'auto',
  },
  trustedOrigins: process.env.BETTER_AUTH_TRUSTED_ORIGINS
    ? process.env.BETTER_AUTH_TRUSTED_ORIGINS.split(',')
    : (req?: Request) => {
        if (!req) return []
        const origin = req.headers.get('origin') || ''
        if (!origin) return []
        try {
          const { hostname } = new URL(origin)
          if (hostname === appDomain || hostname.endsWith('.' + appDomain)) {
            return [origin]
          }
        } catch {
          // invalid URL — not a trusted origin
        }
        return []
      },
  // Skips the limit only for requests that came straight to a loopback address (the Playwright browser).
  ...(authRateLimitDisabledForE2e
    ? { rateLimit: { customRules: { '/**': (request, rule) => (isDirectLoopbackRequest(request) ? false : rule) } } }
    : {}),
  advanced: {
    useSecureCookies,
    crossSubDomainCookies: {
      // Browsers reject a Domain=.localhost cookie for sibling localhost hosts.
      // Local public boards use the auth handoff flow instead of a shared cookie.
      enabled: supportsCrossSubdomainCookies,
      domain: '.' + appDomain,
    },
  },
  // `secret` is kept as legacy fallback for decrypting bare-hex payloads created before 1.5.
  // New data is encrypted using the envelope format defined by `secrets` below.
  secret: betterAuthSecret,
  // Versioned secrets for non-destructive rotation: each key keeps its version for as long as data encrypted with it
  // exists (OAuth tokens, two-factor secrets). Versions come from env; rotation steps in server/utils/auth-secrets.ts.
  secrets: betterAuthSecrets(betterAuthSecret),
  database: withAccountConflicts(
    drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        organization: schema.organization,
        member: schema.member,
        invitation: schema.invitation,
        twoFactor: schema.twoFactor,
      },
    })
  ),
  // Claim imported posts, comments and votes only on a verification event (server/services/imports/claim.ts):
  // - `emailVerification.afterEmailVerification` (below): the verify-email link, including a confirmed email change;
  // - `create.after`: a user created already verified (social sign-up asserting a verified email, magic-link sign-up);
  // - `update.after`, only while handling `/magic-link/verify`: magic-link sign-in flips an existing unverified user to
  //   verified without calling afterEmailVerification. Better-Auth passes the endpoint context (with `path`) to
  //   database hooks; any other update (2FA toggle, update-user, internal adapter calls) never claims.
  // Fire-and-forget: a failed claim is logged and never blocks sign-up or verification. The claim is idempotent.
  // Workspace membership changes go through /api/orgs/{slug}/... (server/services/organization-membership.ts), which
  // applies stricter rules under a workspace lock; Better-Auth's own write endpoints would bypass both.
  // OAuth tokens never reach a browser: `/get-access-token` and `/refresh-token` return a user's decrypted access token
  // (and refresh it) over HTTP. Server code still uses them through `auth.api.getAccessToken` /
  // `auth.api.refreshToken`, which bypass the router this list applies to.
  disabledPaths: [
    '/get-access-token',
    '/refresh-token',
    '/organization/invite-member',
    '/organization/update-member-role',
    '/organization/remove-member',
    '/organization/cancel-invitation',
  ],
  databaseHooks: {
    user: {
      create: {
        // Everyone starts with a critter avatar (lib/critter-avatar.ts) unless sign-up brought a picture (GitHub).
        before: async (user) => (user.image ? undefined : { data: { image: critterAvatarUrl(randomCritterSeed()) } }),
        after: async (user) => claimImportedActivityInBackground(user),
      },
      update: {
        after: async (user, context) => {
          if (isVerificationPath(context?.path)) claimImportedActivityInBackground(user)
        },
      },
    },
    // A new sign-in starts where the user left off: the workspace and project (or All projects) they
    // used last. server/utils/project-context.ts validates and repairs it on first use.
    // `user.githubId` follows the user's GitHub account row (server/services/auth/github-identity.ts).
    account: {
      // One GitHub account per user (server/services/auth/github-move.ts).
      create: {
        before: async (account) => ((await allowGithubAccountCreate(account)) ? undefined : false),
        // Null when the database refused a second GitHub account (account-adapter.ts).
        after: async (account: Parameters<typeof recordGithubIdentity>[0] | null) => {
          if (account) await recordGithubIdentity(account)
        },
      },
      update: {
        after: async (account) => {
          if (account.providerId && account.accountId && account.userId) await recordGithubIdentity(account)
        },
      },
      delete: { after: async (account) => forgetGithubIdentity(account) },
    },
    session: {
      create: {
        before: async (newSession) => {
          const restored = await restoreLastContext(newSession)
          return restored ? { data: restored } : undefined
        },
      },
    },
  },
  user: {
    additionalFields: {
      // Filled from the GitHub profile on sign-up with GitHub; never from client input.
      githubId: { type: 'string', required: false, input: false },
      githubLogin: { type: 'string', required: false, input: false },
    },
  },
  account: {
    // OAuth access, refresh and id tokens are stored encrypted with better-auth's versioned secrets (`secrets`
    // below, from BETTER_AUTH_SECRET); better-auth still reads rows written before this, and
    // server/plugins/encrypt-oauth-tokens.ts encrypts those at start.
    encryptOAuthTokens: true,
    accountLinking: {
      enabled: true,
      // Never link a GitHub identity to an existing user because the emails match (an account pre-registered under
      // someone's email would otherwise receive their GitHub sign-in). Linking only happens explicitly, by the
      // signed-in user, from Settings → Integrations (better-auth `linkSocial`). A GitHub account that belongs to
      // another user moves only after a fresh GitHub callback (server/services/auth/github-move.ts).
      disableImplicitLinking: true,
      // Settings → Security links a GitHub account to the signed-in user, who consents on GitHub; its email may
      // differ from the Veerify email.
      allowDifferentEmails: true,
      // A signed-in user's explicit Connect GitHub proves the GitHub account by OAuth, so its email needn't be
      // verified. This only affects explicit links (implicit linking stays off above), and it means nothing after
      // `mapProfileToUser` can refuse a Connect GitHub, which a GitHub move relies on (github-move.ts).
      trustedProviders: ['github'],
    },
  },
  session: {
    // The project the user is working in; resolved and repaired server-side by
    // server/utils/project-context.ts. Never set from client input.
    additionalFields: {
      activeProjectId: { type: 'string', required: false, input: false },
      // 'all' while the user works in All projects (activeProjectId keeps the last single project).
      activeProjectScope: { type: 'string', required: false, input: false },
    },
  },
  emailAndPassword: {
    enabled: true,
    sendResetPassword: async ({ user, url, token }, _request) => {
      await sendPasswordResetEmail({
        to: user.email,
        name: user.name,
        resetUrl: url,
      })
    },
  },
  emailVerification: {
    sendVerificationEmail: async ({ user, url, token }, _request) => {
      void sendEmailVerificationEmail({
        to: user.email,
        name: user.name || user.email.split('@')[0],
        verificationUrl: url,
      }).catch((error) => {
        logger.error('Failed to send verification email', {
          userId: user.id,
          error: error instanceof Error ? error.message : error,
        })
      })
    },
    sendOnSignUp: true,
    afterEmailVerification: async (user) => claimImportedActivityInBackground(user),
  },
  socialProviders: githubApp
    ? {
        github: {
          clientId: githubApp.clientId,
          clientSecret: githubApp.clientSecret,
          // Called with the profile GitHub returned in every callback (sign-in and Connect GitHub): remember its
          // login for the account hooks of that callback, which have no profile.
          mapProfileToUser: async (profile) => {
            rememberGithubProfile(profile)
            // A requested move of this GitHub account to the linking user (server/services/auth/github-move.ts).
            await onVerifiedGithubProfile(profile)
            return { githubId: String(profile.id), githubLogin: profile.login }
          },
        },
      }
    : {},
  plugins: [
    organization({
      allowUserToCreateOrganization: true,
      organizationLimit: 5,
      membershipLimit: 50,
      sendInvitationEmail: async (data, request) => {
        const invitationUrl = new URL(
          `/accept-invitation?id=${encodeURIComponent(data.id)}`,
          resolveInvitationBaseUrl(request)
        ).toString()

        await sendOrganizationInvitationEmail({
          to: data.email,
          organizationName: data.organization.name,
          inviterName: data.inviter.user.name || data.inviter.user.email,
          inviteUrl: invitationUrl,
          role: data.role,
        })
      },
      organizationHooks: {
        // The organization slug is the workspace's public subdomain
        // (<slug>.APP_DOMAIN): refuse reserved names, then register the hostname.
        async beforeCreateOrganization({ organization: org }) {
          if (org.slug && isReservedSlug(org.slug)) {
            throw new APIError('BAD_REQUEST', { message: 'This workspace URL is reserved. Choose another one.' })
          }
        },
        // Someone removed by an admin cannot rejoin through a signup domain; being re-added lifts that block
        // (server/services/organization-membership.ts). The membership is already written when this runs, so a
        // failure is logged rather than failing the request.
        async afterAddMember({ organization: org, user, member }) {
          await liftSignupBlock(org.id, user.id, member.id)
        },
        // Invitations are accepted through POST /api/invitations/{id}/accept (`acceptOrganizationInvitation`), which
        // checks one workspace per person and the member cap under the same locks as joining by email domain.
        // Better-Auth's own accept route checks them outside any lock, so it is refused. `beforeAddMember` is not
        // used: Better-Auth also runs it when someone creates an additional workspace, which stays allowed.
        async beforeAcceptInvitation() {
          throw new APIError('FORBIDDEN', {
            code: 'ACCEPT_THROUGH_APP',
            message: 'Accept this invitation in Veerify at /accept-invitation.',
          })
        },
      },
    }),
    magicLink({
      sendMagicLink: async ({ email, url }) => {
        await sendMagicLinkEmail({ to: email, magicLinkUrl: url })
      },
    }),
    twoFactor({
      issuer: 'Veerify',
    }),
    multiSession(),
    // The Android app's half of signing in through the browser (POST /native-app/sign-in).
    nativeAppSignIn(),
    // Test utilities: exposes `ctx.test` helpers for programmatic user/session creation.
    // Only active outside production to avoid exposing an unauthenticated test surface.
    ...(process.env.NODE_ENV !== 'production' ? [testUtils()] : []),
  ],
})

/**
 * Every HTTP request to better-auth goes through here (`server/api/auth/[...all].ts`). A GitHub callback runs in a scope
 * that knows its OAuth state, so a requested move of a GitHub account to the linking user can happen inside that
 * callback (`server/services/auth/github-move.ts`).
 */
export function handleAuthRequest(request: Request): Promise<Response> {
  return runInGithubCallbackScope(request, async (scope) =>
    finishGithubMoveCallback(scope, await auth.handler(request))
  )
}
