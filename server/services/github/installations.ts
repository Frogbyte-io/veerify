import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq } from 'drizzle-orm'
import { createConsola } from 'consola'
import { db } from '~/server/database/drizzle'
import { member, organization } from '~/server/database/schema/auth'
import { githubInstallation, type GithubInstallationRow } from '~/server/database/schema/github'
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
import { newInstallState, nonceMatches, type InstallState } from './install-state'
import { forgetInstallationTokens } from './tokens'

const logger = createConsola().withTag('veerify').withTag('github')

/**
 * Linking App installations to workspaces. The only way in is the verified flow: Connect in Veerify → GitHub's
 * install page → Setup URL (`acceptSetup`) → OAuth round trip (`completeInstall`), which links the installation
 * only when GitHub confirms the signed-in user can access it and that it belongs to this App.
 */

export type InstallOutcome = 'connected' | 'cancelled' | 'requested' | 'denied' | 'taken' | 'expired' | 'failed'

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
  return withState
    ? { kind: 'authorize', state: { ...state, installationId, ready: true } }
    : { kind: 'confirm', state: { ...state, installationId, ready: false } }
}

export interface PendingInstall {
  installationId: number
  accountLogin: string
  accountType: string
  workspaceName: string
}

/**
 * What the confirmation page shows: the candidate's account as GitHub reports it to the App (so the user sees which
 * account they are about to connect) and the workspace it would join. `null` when there is nothing to confirm.
 */
export async function describePendingInstall(
  config: GithubAppConfig,
  state: InstallState | null,
  userId: string | null
): Promise<PendingInstall | null> {
  if (!state || !userId || state.userId !== userId || !state.installationId || state.ready) return null
  const installation = await getAppInstallation(config, state.installationId)
  if (!installation) return null
  const [workspace] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, state.organizationId))
  if (!workspace) return null
  return {
    installationId: installation.id,
    accountLogin: installation.accountLogin,
    accountType: installation.accountType,
    workspaceName: workspace.name,
  }
}

/** The user confirmed the candidate: it may go on to the OAuth check. `null` when there is nothing to confirm. */
export function confirmPendingInstall(state: InstallState | null, userId: string | null): InstallState | null {
  if (!state || !userId || state.userId !== userId || !state.installationId || state.ready) return null
  return { ...state, ready: true }
}

/**
 * The OAuth callback. Links `state.installationId` to `state.organizationId` only when: `state` matches the
 * cookie's nonce and user, the user is still a workspace owner/admin, GitHub lists the installation among the
 * user's (`/user/installations`), the App JWT reads it as this App's, and the user administers its account (is
 * the personal account, or an active admin of the organization). The user token is revoked afterwards
 * and never stored.
 */
export async function completeInstall(
  config: GithubAppConfig,
  state: InstallState | null,
  userId: string | null,
  query: { code?: unknown; state?: unknown; error?: unknown },
  redirectUri: string
): Promise<InstallOutcome> {
  if (!state || !userId || state.userId !== userId) return 'expired'
  if (!nonceMatches(state, typeof query.state === 'string' ? query.state : null)) return 'expired'
  if (query.error !== undefined || typeof query.code !== 'string' || !query.code) return 'cancelled'
  if (!state.installationId) return 'cancelled'
  // A candidate that arrived without our state and was never confirmed on Veerify's page links nothing.
  if (!state.ready) return 'expired'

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
    return await linkInstallation(state.organizationId, userId, installation)
  } catch (error) {
    if (!(error instanceof GithubApiError)) throw error
    logger.warn('GitHub install failed', { userId, organizationId: state.organizationId, status: error.status })
    return 'failed'
  } finally {
    if (userToken) await revokeUserToken(config, userToken)
  }
}

function detailsOf(installation: AppInstallation) {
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
 * longer a workspace owner/admin. The membership row is re-read and locked in the transaction that writes the
 * link, so a demotion during the GitHub calls (or concurrently with this write) never links.
 */
async function linkInstallation(
  organizationId: string,
  userId: string,
  installation: AppInstallation
): Promise<InstallOutcome> {
  return db.transaction(async (tx) => {
    const [membership] = await tx
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
      .for('update')
    if (!isOrganizationAdminRole(membership?.role)) {
      logger.warn('GitHub install refused: the user is no longer a workspace admin', { userId, organizationId })
      return 'denied'
    }

    const [inserted] = await tx
      .insert(githubInstallation)
      .values({
        id: randomUUID(),
        organizationId,
        installationId: installation.id,
        linkedByUserId: userId,
        ...detailsOf(installation),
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
    const details = detailsOf(installation)
    await tx
      .update(githubInstallation)
      .set({
        ...details,
        suspendedAt: details.suspendedAt ? (existing.suspendedAt ?? new Date()) : null,
        updatedAt: new Date(),
      })
      .where(eq(githubInstallation.id, existing.id))
    return 'connected'
  })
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
  const [removed] = await db
    .delete(githubInstallation)
    .where(and(eq(githubInstallation.id, id), eq(githubInstallation.organizationId, organizationId)))
    .returning({ id: githubInstallation.id })
  if (!removed) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'GitHub installation not found'),
    })
  }
  forgetInstallationTokens(removed.id)
}
