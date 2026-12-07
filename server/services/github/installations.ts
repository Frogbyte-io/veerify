import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { and, asc, eq } from 'drizzle-orm'
import { createConsola } from 'consola'
import { db } from '~/server/database/drizzle'
import { githubInstallation, type GithubInstallationRow } from '~/server/database/schema/github'
import { getOrganizationRole, isOrganizationAdminRole } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import {
  exchangeOAuthCode,
  forgetInstallationTokens,
  getAppInstallation,
  revokeUserToken,
  userAdministersAccount,
  userCanAccessInstallation,
  type AppInstallation,
} from './app'
import type { GithubAppConfig } from './config'
import { GithubApiError } from './http'
import { nonceMatches, type InstallState } from './install-state'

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

export const SETUP_PATH = '/api/github/app/setup'
export const AUTHORIZE_PATH = '/api/github/app/authorize'

export function installPageUrl(config: GithubAppConfig, nonce: string): string {
  return `${config.webUrl}/apps/${config.slug}/installations/new?state=${encodeURIComponent(nonce)}`
}

export function oauthAuthorizeUrl(config: GithubAppConfig, nonce: string, redirectUri: string): string {
  const params = new URLSearchParams({ client_id: config.clientId, redirect_uri: redirectUri, state: nonce })
  return `${config.webUrl}/login/oauth/authorize?${params.toString()}`
}

export type SetupResult = { kind: 'authorize'; state: InstallState } | { kind: 'done'; outcome: InstallOutcome }

function positiveId(value: unknown): number | null {
  const text = Array.isArray(value) ? value[0] : value
  if (typeof text !== 'string' || !/^[1-9]\d{0,15}$/.test(text)) return null
  const id = Number(text)
  return Number.isSafeInteger(id) ? id : null
}

/**
 * GitHub's Setup URL. Needs the pending install of the same signed-in user; GitHub's `state`, when it sends one,
 * must be our nonce. The installation id is only kept as a candidate for `completeInstall` to verify.
 */
export function acceptSetup(
  state: InstallState | null,
  userId: string | null,
  query: { installation_id?: unknown; setup_action?: unknown; state?: unknown }
): SetupResult {
  if (!state || !userId || state.userId !== userId) return { kind: 'done', outcome: 'expired' }
  if (query.state !== undefined && !nonceMatches(state, typeof query.state === 'string' ? query.state : null)) {
    return { kind: 'done', outcome: 'expired' }
  }
  if (query.setup_action === 'request') return { kind: 'done', outcome: 'requested' }
  const installationId = positiveId(query.installation_id)
  if (!installationId) return { kind: 'done', outcome: 'cancelled' }
  return { kind: 'authorize', state: { ...state, installationId } }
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

/** Links a verified installation; `taken` when another workspace already has it. */
export async function linkInstallation(
  organizationId: string,
  userId: string,
  installation: AppInstallation
): Promise<InstallOutcome> {
  return db.transaction(async (tx) => {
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
    .returning({ installationId: githubInstallation.installationId })
  if (!removed) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'GitHub installation not found'),
    })
  }
  forgetInstallationTokens(removed.installationId)
}
