/**
 * Scopes of the OAuth connection for MCP clients (ChatGPT dots and others). Shared by the consent screen,
 * Connected apps and the server. Plan: docs/plans/2026-12-09-dot-connection.md.
 */
export const OAUTH_SCOPES = [
  'feedback:read',
  'tasks:read',
  'tasks:write',
  'agents:handoff',
  'inbox:read',
  'inbox:draft',
  'inbox:send',
] as const
export type OAuthScope = (typeof OAUTH_SCOPES)[number]

/** Accepted in requests and advertised (ChatGPT needs it to ask for refresh tokens), never stored. */
export const OFFLINE_ACCESS = 'offline_access'

export const OAUTH_SCOPE_INFO: Record<OAuthScope, { label: string; description: string }> = {
  'feedback:read': {
    label: 'Read feedback',
    description: 'See feedback and its comments in the projects you pick. No author emails, no Inbox content.',
  },
  'tasks:read': {
    label: 'Read tasks',
    description: 'See tasks, their comments and your reminders in the projects you pick.',
  },
  'tasks:write': {
    label: 'Change tasks',
    description: 'Create tasks, change their status, comment and set reminders, as you.',
  },
  'agents:handoff': {
    label: 'Hand tasks to an agent',
    description: "Send a task to your workspace's agent webhook (set up by a workspace admin).",
  },
  'inbox:read': {
    label: 'Read the inbox',
    description: 'See conversations and messages in the Inbox of the projects you pick, where you can work them.',
  },
  'inbox:draft': {
    label: 'Suggest replies',
    description: 'Save suggested replies as internal notes for you or your team to send. Nothing is sent.',
  },
  'inbox:send': {
    label: 'Reply by itself',
    description:
      'Reply to customers as you, on conversations that are unassigned or assigned to you. The team sees it was sent by this app.',
  },
}

/**
 * Scopes the consent screen leaves unticked until the user ticks them. Every Inbox scope is opt-in: Inbox content
 * comes from outside the company (a prompt-injection path) and with All projects it would cover every workspace.
 */
export const OAUTH_SCOPES_OFF_BY_DEFAULT: OAuthScope[] = ['inbox:read', 'inbox:draft', 'inbox:send']

/** Scopes that only make sense together with another one: the second must be granted too. */
export const OAUTH_SCOPE_REQUIRES: Partial<Record<OAuthScope, OAuthScope>> = {
  'tasks:write': 'tasks:read',
  'agents:handoff': 'tasks:read',
  'inbox:draft': 'inbox:read',
  'inbox:send': 'inbox:read',
}

export function isOAuthScope(value: string): value is OAuthScope {
  return (OAUTH_SCOPES as readonly string[]).includes(value)
}

/**
 * Parses a space-separated `scope` parameter. Unknown scopes are an error (`invalid_scope`); `offline_access` is
 * dropped. An empty or missing parameter means every scope (the consent screen still lets the user untick them).
 */
export function parseScopeParam(raw: string | null | undefined): { scopes: OAuthScope[] } | { error: string } {
  const parts = (raw ?? '').split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { scopes: [...OAUTH_SCOPES] }
  const scopes: OAuthScope[] = []
  for (const part of parts) {
    if (part === OFFLINE_ACCESS) continue
    if (!isOAuthScope(part)) return { error: `Unknown scope: ${part}` }
    if (!scopes.includes(part)) scopes.push(part)
  }
  return { scopes: scopes.length ? scopes : [...OAUTH_SCOPES] }
}

/**
 * The scopes actually granted: the user's choice limited to what was requested, in canonical order, with any scope
 * whose prerequisite is missing dropped.
 */
export function grantedScopes(requested: readonly string[], chosen: readonly string[]): OAuthScope[] {
  const picked = OAUTH_SCOPES.filter((scope) => requested.includes(scope) && chosen.includes(scope))
  return picked.filter((scope) => {
    const needs = OAUTH_SCOPE_REQUIRES[scope]
    return !needs || picked.includes(needs)
  })
}

export function hasScope(scopes: readonly string[], scope: OAuthScope): boolean {
  return scopes.includes(scope)
}
