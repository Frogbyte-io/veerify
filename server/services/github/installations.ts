import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq } from 'drizzle-orm'
import { createConsola } from 'consola'
import { db } from '~/server/database/drizzle'
import { member, organization } from '~/server/database/schema/auth'
import {
  githubInstallation,
  githubInstallationState,
  type GithubInstallationRow,
} from '~/server/database/schema/github'
import { getOrganizationRole, isOrganizationAdminRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import {
  exchangeOAuthCode,
  getAppInstallation,
  revokeUserToken,
  userAdministersAccount,
  userCanAccessInstallation,
  type AppInstallation,
} from './app'
import type { GithubAppConfig } from './config'
import { GithubApiError } from './http'
import { migrateWorkspaceLegacyLater } from './legacy-migration'
import { flowIdMatches, newInstallState, nonceMatches, randomToken, type InstallState } from './install-state'
import { applyRepositorySelection } from './repo-access'
import {
  assertInstallationRepositoriesLocked,
  lockInstallationRepositories,
  RepositoryLocksChanged,
  withRepositoryLockRetry,
} from './repo-lock'
import { forgetInstallationTokens } from './tokens'

const logger = createConsola().withTag('veerify').withTag('github')

/**
 * Linking App installations to workspaces. The only way in is the verified flow: Connect in Veerify → GitHub's
 * install page → Setup URL (`acceptSetup`) → OAuth round trip (`completeInstall`), which links the installation
 * only when GitHub confirms the signed-in user can access it and that it belongs to this App.
 */

export type InstallOutcome =
  | 'connected'
  | 'cancelled'
  | 'requested'
  | 'denied'
  | 'taken'
  | 'removed'
  | 'expired'
  | 'failed'

/** Where the browser lands after the flow: Workspace settings → GitHub, with the outcome. */
export function installResultPath(outcome: InstallOutcome): string {
  return `/workspace?tab=github&github=${outcome}`
}

export const AUTHORIZE_PATH = '/api/github/app/authorize'

export function installPageUrl(config: GithubAppConfig, nonce: string): string {
  return `${config.webUrl}/apps/${config.slug}/installations/new?state=${encodeURIComponent(nonce)}`
}

/**
 * Starts an install for the workspace the caller's page shows (`organizationId` from the request, never the
 * session's active workspace, which another tab can switch). The caller must administer that exact workspace; it is
 * bound into the signed install state, and every later step uses the state's workspace.
 */
export async function startInstall(
  config: GithubAppConfig,
  userId: string,
  organizationId: string
): Promise<{ state: InstallState; url: string }> {
  const role = await getOrganizationRole(organizationId, userId)
  if (!isOrganizationAdminRole(role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
      data: createErrorResponse(ErrorCode.FORBIDDEN, 'Only workspace owners and admins can connect GitHub'),
    })
  }
  const state = newInstallState({ userId, organizationId })
  return { state, url: installPageUrl(config, state.nonce) }
}

export function oauthAuthorizeUrl(config: GithubAppConfig, nonce: string, redirectUri: string): string {
  const params = new URLSearchParams({ client_id: config.clientId, redirect_uri: redirectUri, state: nonce })
  return `${config.webUrl}/login/oauth/authorize?${params.toString()}`
}

/** Veerify's page where a Setup redirect without our `state` must be confirmed before anything continues. */
export const CONFIRM_PAGE_PATH = '/workspace/github-confirm'

export type SetupResult =
  | { kind: 'authorize'; state: InstallState }
  | { kind: 'confirm'; state: InstallState }
  | { kind: 'done'; outcome: InstallOutcome }

function positiveId(value: unknown): number | null {
  const text = Array.isArray(value) ? value[0] : value
  if (typeof text !== 'string' || !/^[1-9]\d{0,15}$/.test(text)) return null
  const id = Number(text)
  return Number.isSafeInteger(id) ? id : null
}

/**
 * GitHub's Setup URL. Needs the pending install of the same signed-in user. The installation id is only kept as a
 * candidate for `completeInstall` to verify. With our `state` (the nonce) the flow continues to the OAuth check;
 * without one (GitHub's redirect after saving an existing installation's settings, or a cross-site navigation that
 * swaps in another candidate) the user must first confirm it on Veerify's confirmation page. A wrong `state` ends
 * the flow.
 */
export function acceptSetup(
  state: InstallState | null,
  userId: string | null,
  query: { installation_id?: unknown; setup_action?: unknown; state?: unknown }
): SetupResult {
  if (!state || !userId || state.userId !== userId) return { kind: 'done', outcome: 'expired' }
  const withState = query.state !== undefined
  if (withState && !nonceMatches(state, typeof query.state === 'string' ? query.state : null)) {
    return { kind: 'done', outcome: 'expired' }
  }
  if (query.setup_action === 'request') return { kind: 'done', outcome: 'requested' }
  const installationId = positiveId(query.installation_id)
  if (!installationId) return { kind: 'done', outcome: 'cancelled' }
  const { account: _account, flowId: _flowId, ...rest } = state
  return withState
    ? { kind: 'authorize', state: { ...rest, installationId, stage: 'link' } }
    : { kind: 'confirm', state: { ...rest, installationId, stage: 'unconfirmed', flowId: randomToken() } }
}

/**
 * What the confirmation page shows. Before GitHub has verified the user (`start`): only the workspace, never the
 * candidate's GitHub account (the installation id came from the browser; revealing its account would let anyone
 * enumerate who installed the App). After verification (`final`): the verified account too. `null` when nothing
 * waits for confirmation.
 */
export type PendingInstall =
  | { step: 'start'; flowId: string; workspaceName: string }
  | { step: 'final'; flowId: string; workspaceName: string; account: { login: string; type: string } }

export async function describePendingInstall(
  state: InstallState | null,
  userId: string | null
): Promise<PendingInstall | null> {
  if (!state || !userId || state.userId !== userId || !state.installationId || !state.flowId) return null
  if (state.stage !== 'unconfirmed' && !(state.stage === 'verified' && state.account)) return null
  const [workspace] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, state.organizationId))
  if (!workspace) return null
  if (state.stage === 'unconfirmed') return { step: 'start', flowId: state.flowId, workspaceName: workspace.name }
  return {
    step: 'final',
    flowId: state.flowId,
    workspaceName: workspace.name,
    account: { login: state.account!.login, type: state.account!.type },
  }
}

/**
 * Continue on the confirmation page's first step: the candidate the page showed (`flowId`) goes on to the OAuth
 * check, which only verifies it (`checking`). The OAuth `state` is a new nonce bound to this confirmed candidate.
 * `null` when nothing waits for that step or another candidate replaced the one the page showed.
 */
export function confirmPendingInstall(
  state: InstallState | null,
  userId: string | null,
  flowId: unknown
): InstallState | null {
  if (!state || !userId || state.userId !== userId || !state.installationId || state.stage !== 'unconfirmed') {
    return null
  }
  if (!flowIdMatches(state, flowId)) return null
  const { flowId: _flowId, ...rest } = state
  return { ...rest, stage: 'checking', nonce: randomToken() }
}

/**
 * Links the installation; once it is linked, projects of the workspace still on the old GitHub integration move to the
 * App in the background (07C2, `legacy-migration.ts`).
 */
async function linkAndMigrate(
  config: GithubAppConfig,
  organizationId: string,
  userId: string,
  installation: Parameters<typeof linkInstallation>[2],
  checked: Parameters<typeof linkInstallation>[3]
): Promise<InstallOutcome> {
  const outcome = await linkInstallation(organizationId, userId, installation, checked)
  if (outcome === 'connected') migrateWorkspaceLegacyLater(config, organizationId)
  return outcome
}

/**
 * The final confirmation of a verified candidate: links it, re-reading the installation with the App JWT (it must
 * still be the verified account) and re-checking the workspace admin under a lock.
 */
export async function finishVerifiedInstall(
  config: GithubAppConfig,
  state: InstallState | null,
  userId: string | null,
  flowId: unknown
): Promise<InstallOutcome> {
  if (!state || !userId || state.userId !== userId || !state.installationId) return 'expired'
  if (state.stage !== 'verified' || !state.account || !flowIdMatches(state, flowId)) return 'expired'
  try {
    const checked = await checkpoint(state.installationId)
    const installation = await getAppInstallation(config, state.installationId)
    if (!installation || installation.accountId !== state.account.id) return 'denied'
    return await linkAndMigrate(config, state.organizationId, userId, installation, checked)
  } catch (error) {
    if (!(error instanceof GithubApiError)) throw error
    logger.warn('GitHub install failed', {
      userId,
      organizationId: state.organizationId,
      status: error.status,
      route: error.message.replace(/\d+/g, ':id'),
    })
    return 'failed'
  }
}

export type ConfirmStep =
  /** Nothing waits for confirmation for this user: 404, the cookie is left as it is. */
  | { kind: 'missing' }
  /** The page showed another candidate or step (a stale tab): 409, the cookie is left as it is. */
  | { kind: 'stale' }
  /** First step confirmed: continue to GitHub's OAuth check with this state. */
  | { kind: 'oauth'; state: InstallState; url: string }
  /** Final step done: the flow ends with `outcome` and its cookie is cleared. */
  | { kind: 'done'; outcome: InstallOutcome }

/**
 * `POST /api/github/app/confirm`. A flow id that is not the cookie's current one (a confirmation tab left open
 * from an earlier candidate or step) is rejected without touching the flow, so it never ends a newer one.
 */
export async function confirmInstallStep(
  config: GithubAppConfig,
  state: InstallState | null,
  userId: string,
  flowId: unknown,
  redirectUri: string
): Promise<ConfirmStep> {
  if (!state || state.userId !== userId || (state.stage !== 'unconfirmed' && state.stage !== 'verified')) {
    return { kind: 'missing' }
  }
  if (!flowIdMatches(state, flowId)) return { kind: 'stale' }
  if (state.stage === 'verified') {
    return { kind: 'done', outcome: await finishVerifiedInstall(config, state, userId, flowId) }
  }
  const next = confirmPendingInstall(state, userId, flowId)
  if (!next) return { kind: 'missing' }
  return { kind: 'oauth', state: next, url: oauthAuthorizeUrl(config, next.nonce, redirectUri) }
}

/**
 * The OAuth callback. Verifies `state.installationId` for `state.organizationId`: `state` matches the cookie's
 * nonce and user, the user is still a workspace owner/admin, GitHub lists the installation among the user's
 * (`/user/installations`), the App JWT reads it as this App's, and the user administers its account (is the
 * personal account, or an active admin of the organization). A `link` candidate is then linked; a `checking`
 * candidate comes back `verified` (with the account) for the final confirmation instead. The user token is revoked
 * afterwards and never stored.
 */
export async function completeInstall(
  config: GithubAppConfig,
  state: InstallState | null,
  userId: string | null,
  query: { code?: unknown; state?: unknown; error?: unknown },
  redirectUri: string
): Promise<InstallOutcome | { verified: InstallState }> {
  if (!state || !userId || state.userId !== userId) return 'expired'
  if (!nonceMatches(state, typeof query.state === 'string' ? query.state : null)) return 'expired'
  if (query.error !== undefined || typeof query.code !== 'string' || !query.code) return 'cancelled'
  if (!state.installationId) return 'cancelled'
  // A candidate that arrived without our state and was never confirmed on Veerify's page links nothing.
  if (state.stage !== 'link' && state.stage !== 'checking') return 'expired'

  const role = await getOrganizationRole(state.organizationId, userId)
  if (!isOrganizationAdminRole(role)) return 'denied'

  let userToken: string | null = null
  try {
    userToken = await exchangeOAuthCode(config, query.code, redirectUri)
    if (!userToken) return 'failed'
    if (!(await userCanAccessInstallation(config, userToken, state.installationId))) {
      logger.warn('GitHub install refused: the user cannot access the installation', {
        userId,
        organizationId: state.organizationId,
        installationId: state.installationId,
      })
      return 'denied'
    }
    const checked = await checkpoint(state.installationId)
    const installation = await getAppInstallation(config, state.installationId)
    if (!installation) return 'denied'
    if (!(await userAdministersAccount(config, userToken, installation))) {
      logger.warn('GitHub install refused: the user does not administer the GitHub account', {
        userId,
        organizationId: state.organizationId,
        installationId: state.installationId,
      })
      return 'denied'
    }
    if (state.stage === 'checking') {
      const account = { id: installation.accountId, login: installation.accountLogin, type: installation.accountType }
      return { verified: { ...state, stage: 'verified', account, flowId: randomToken() } }
    }
    return await linkAndMigrate(config, state.organizationId, userId, installation, checked)
  } catch (error) {
    if (!(error instanceof GithubApiError)) throw error
    logger.warn('GitHub install failed', {
      userId,
      organizationId: state.organizationId,
      status: error.status,
      route: error.message.replace(/\d+/g, ':id'),
    })
    return 'failed'
  } finally {
    if (userToken) await revokeUserToken(config, userToken)
  }
}

function detailsOf(installation: AppInstallation): {
  accountId: number
  accountLogin: string
  accountType: string
  repositorySelection: string
  suspendedAt: Date | null
} {
  return {
    accountId: installation.accountId,
    accountLogin: installation.accountLogin,
    accountType: installation.accountType,
    repositorySelection: installation.repositorySelection,
    suspendedAt: installation.suspended ? new Date() : null,
  }
}

/**
 * Links a verified installation; `taken` when another workspace already has it, `denied` when the user is no
 * longer a workspace owner/admin, `removed` when GitHub reported it deleted. The membership row is re-read and
 * locked in the transaction that writes the link, so a demotion during the GitHub calls (or concurrently with this
 * write) never links. So is the installation's lifecycle row (`github_installation_state`), which webhooks write
 * also for installations nobody has linked yet: a delete or suspend that arrives while the flow was checking
 * GitHub either commits first (seen here: refused, or linked as suspended) or waits for this link and then applies
 * to the linked row.
 */
/**
 * What Veerify knew just before reading an installation from GitHub: the time, and the linked row's repository access
 * revision (`null` when not linked). The link compares them under the lock to tell whether webhooks changed the
 * installation while GitHub was being read; their state is newer than that read and wins.
 */
interface Checkpoint {
  checkedAt: Date
  // The linked row itself: an unlink and relink in between makes a new row whose revision can match by chance.
  rowId: string | null
  accessRevision: number | null
}

async function checkpoint(installationId: number): Promise<Checkpoint> {
  const checkedAt = new Date()
  const [row] = await db
    .select({ id: githubInstallation.id, accessRevision: githubInstallation.repositoryAccessRevision })
    .from(githubInstallation)
    .where(eq(githubInstallation.installationId, installationId))
  return { checkedAt, rowId: row?.id ?? null, accessRevision: row?.accessRevision ?? null }
}

async function linkInstallation(
  organizationId: string,
  userId: string,
  installation: AppInstallation,
  checked: Checkpoint
): Promise<InstallOutcome> {
  const { checkedAt } = checked
  return withRepositoryLockRetry(() =>
    db.transaction(async (tx) => {
      // A relink may restore lost connections (`applyRepositorySelection`): the workspace repository locks come first,
      // read again under them (S20).
      const [linkedBefore] = await tx
        .select({ id: githubInstallation.id })
        .from(githubInstallation)
        .where(
          and(
            eq(githubInstallation.installationId, installation.id),
            eq(githubInstallation.organizationId, organizationId)
          )
        )
      let held: number[] = []
      if (linkedBefore) {
        const locked = await lockInstallationRepositories(tx, linkedBefore.id)
        if (locked && locked.organizationId !== organizationId) throw new RepositoryLocksChanged()
        held = locked?.repoIds ?? []
      }
      // Then the lifecycle row and the installation row, before the membership (S17): webhooks lock the lifecycle row
      // and then the installation row, and a repository connect locks the installation row and then membership.
      await tx
        .insert(githubInstallationState)
        .values({ installationId: installation.id, updatedAt: new Date(0) })
        .onConflictDoNothing({ target: githubInstallationState.installationId })
      const [lifecycle] = await tx
        .select()
        .from(githubInstallationState)
        .where(eq(githubInstallationState.installationId, installation.id))
        .for('update')
      const [current] = await tx
        .select({ id: githubInstallation.id, organizationId: githubInstallation.organizationId })
        .from(githubInstallation)
        .where(eq(githubInstallation.installationId, installation.id))
        .for('update')
      // Linked to this workspace since the repositories were locked (or a different row now): lock again from scratch.
      // With the row locked, every repository it touches must be among the ones held (S20).
      if (current && current.organizationId === organizationId) {
        if (current.id !== linkedBefore?.id) throw new RepositoryLocksChanged()
        await assertInstallationRepositoriesLocked(tx, current.id, held)
      }
      const [membership] = await tx
        .select({ role: member.role })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
        .for('update')
      if (!isOrganizationAdminRole(membership?.role)) {
        logger.warn('GitHub install refused: the user is no longer a workspace admin', { userId, organizationId })
        return 'denied'
      }

      // The lifecycle row was inserted as "never reported" (epoch) when no webhook had written it, and locked above.
      if (lifecycle?.deletedAt) {
        logger.warn('GitHub install refused: the installation was removed on GitHub', {
          organizationId,
          installationId: installation.id,
        })
        return 'removed'
      }
      // A suspend or unsuspend webhook that arrived after GitHub was read is newer than that read.
      const details = detailsOf(installation)
      if (lifecycle && lifecycle.updatedAt.getTime() >= checkedAt.getTime()) details.suspendedAt = lifecycle.suspendedAt

      const [inserted] = await tx
        .insert(githubInstallation)
        .values({
          id: randomUUID(),
          organizationId,
          installationId: installation.id,
          linkedByUserId: userId,
          ...details,
        })
        .onConflictDoNothing({ target: githubInstallation.installationId })
        .returning({ id: githubInstallation.id })
      if (inserted) return 'connected'

      const [existing] = await tx
        .select()
        .from(githubInstallation)
        .where(eq(githubInstallation.installationId, installation.id))
        .for('update')
      if (!existing || existing.organizationId !== organizationId) {
        logger.warn('GitHub install refused: the installation belongs to another workspace', {
          organizationId,
          installationId: installation.id,
        })
        return 'taken'
      }
      const { repositorySelection, ...rest } = details
      await tx
        .update(githubInstallation)
        .set({
          ...rest,
          suspendedAt: details.suspendedAt ? (existing.suspendedAt ?? details.suspendedAt) : null,
          updatedAt: new Date(),
        })
        .where(eq(githubInstallation.id, existing.id))
      // A switch to all repositories seen here first (before its webhook) restores lost connections, like the webhook.
      // But only if no webhook changed repository access since GitHub was read: then GitHub's answer is older than the
      // webhook's state, which wins (a stale `all` must not clear a newer removal).
      if (existing.id === checked.rowId && existing.repositoryAccessRevision === checked.accessRevision) {
        await applyRepositorySelection(tx, existing, repositorySelection)
      }
      return 'connected'
    })
  )
}

export interface InstallationDto {
  id: string
  installationId: number
  accountLogin: string
  accountType: string
  repositorySelection: string
  suspended: boolean
  /** The installation's settings on GitHub (repositories, permissions, uninstall). */
  settingsUrl: string
  createdAt: string
}

export function installationSettingsUrl(
  config: Pick<GithubAppConfig, 'webUrl'> | null,
  row: Pick<GithubInstallationRow, 'accountType' | 'accountLogin' | 'installationId'>
) {
  const web = config?.webUrl ?? 'https://github.com'
  return row.accountType === 'Organization'
    ? `${web}/organizations/${encodeURIComponent(row.accountLogin)}/settings/installations/${row.installationId}`
    : `${web}/settings/installations/${row.installationId}`
}

export async function listInstallations(
  organizationId: string,
  config: Pick<GithubAppConfig, 'webUrl'> | null
): Promise<InstallationDto[]> {
  const rows = await db
    .select()
    .from(githubInstallation)
    .where(eq(githubInstallation.organizationId, organizationId))
    .orderBy(asc(githubInstallation.createdAt), asc(githubInstallation.id))
  return rows.map((row) => ({
    id: row.id,
    installationId: row.installationId,
    accountLogin: row.accountLogin,
    accountType: row.accountType,
    repositorySelection: row.repositorySelection,
    suspended: Boolean(row.suspendedAt),
    settingsUrl: installationSettingsUrl(config, row),
    createdAt: row.createdAt.toISOString(),
  }))
}

/** Forgets an installation in Veerify (the App stays installed on GitHub). 404 when it is not this workspace's. */
export async function unlinkInstallation(organizationId: string, id: string) {
  // Its connections go with it, and its links lose their installation: under the locks of every workspace repository it
  // touches (connections and links, S21), taken first and read again under them (S20).
  const [removed] = await withRepositoryLockRetry(() =>
    db.transaction(async (tx) => {
      const locked = await lockInstallationRepositories(tx, id)
      if (!locked || locked.organizationId !== organizationId) return []
      // With the row locked nothing new is connected or moved through it: the locks held must cover everything (S20).
      const [row] = await tx.select().from(githubInstallation).where(eq(githubInstallation.id, id)).for('update')
      if (!row) return []
      if (row.organizationId !== organizationId) throw new RepositoryLocksChanged()
      await assertInstallationRepositoriesLocked(tx, id, locked.repoIds)
      return tx
        .delete(githubInstallation)
        .where(and(eq(githubInstallation.id, id), eq(githubInstallation.organizationId, organizationId)))
        .returning({ id: githubInstallation.id })
    })
  )
  if (!removed) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'GitHub installation not found'),
    })
  }
  forgetInstallationTokens(removed.id)
}
