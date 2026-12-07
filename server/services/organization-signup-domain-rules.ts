/**
 * Pure rules for email-domain self-signup: a workspace claims a mail domain and verified users on it can join.
 * The services that read and write the tables apply these under the per-workspace lock.
 */
import { domainToASCII } from 'node:url'
import { ORGANIZATION_MEMBERSHIP_LIMIT, hasRole, type MembershipDenial } from './organization-membership-rules'

/** Claimed domains per workspace. */
export const SIGNUP_DOMAIN_LIMIT = 10

const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

/**
 * `domainToASCII` parses its input as a URL host and silently drops a path, query or embedded tab, so refuse
 * URL syntax, whitespace and control characters up front. Non-ASCII letters (IDN) pass.
 */
function isBareHostname(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0)!
    if (code <= 0x20 || code === 0x7f || /\s/.test(ch) || '/?#@:\\[]%'.includes(ch)) return false
  }
  return true
}

/** Trim, lower-case, strip one trailing dot, punycode. Null unless it is a hostname with at least one dot. */
export function normalizeSignupDomain(input: string): string | null {
  let value = (input ?? '').trim().toLowerCase()
  if (value.endsWith('.')) value = value.slice(0, -1)
  if (!value || !isBareHostname(value)) return null
  const ascii = domainToASCII(value)
  if (!ascii || ascii.length > 253) return null
  const labels = ascii.split('.')
  if (labels.length < 2) return null
  if (!labels.every((label) => label.length <= 63 && LABEL.test(label))) return null
  return ascii
}

/** The normalised part after the last `@`, or null. */
export function emailDomain(email: string): string | null {
  const at = (email ?? '').lastIndexOf('@')
  if (at < 0) return null
  return normalizeSignupDomain(email.slice(at + 1))
}

/** Public mail providers nobody may claim. Extend this list (and its table test) when a provider is missing. */
const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'protonmail.ch',
  'pm.me',
  'mail.com',
  'zoho.com',
  'hey.com',
  'fastmail.com',
  'mail.ru',
  'list.ru',
  'bk.ru',
  'inbox.ru',
])

export function isPublicEmailDomain(domain: string): boolean {
  return PUBLIC_EMAIL_DOMAINS.has(domain) || domain.startsWith('gmx.') || domain.startsWith('yandex.')
}

export function checkClaimDomain(p: {
  actorRole: string
  actorEmail: string
  actorEmailVerified: boolean
  domain: string
  existingCount: number
}): MembershipDenial | null {
  if (isPublicEmailDomain(p.domain)) {
    return {
      statusCode: 400,
      code: 'PUBLIC_EMAIL_DOMAIN',
      message: 'Public mail domains such as gmail.com cannot be claimed.',
    }
  }
  if (!hasRole(p.actorRole, 'owner') && !hasRole(p.actorRole, 'admin')) {
    return {
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Only workspace owners and admins can manage signup domains.',
    }
  }
  if (!p.actorEmailVerified || emailDomain(p.actorEmail) !== p.domain) {
    return {
      statusCode: 403,
      code: 'DOMAIN_NOT_YOURS',
      message: 'You can only claim the domain of your own verified email address.',
    }
  }
  if (p.existingCount >= SIGNUP_DOMAIN_LIMIT) {
    return {
      statusCode: 409,
      code: 'SIGNUP_DOMAIN_LIMIT_REACHED',
      message: `This workspace has reached its limit of ${SIGNUP_DOMAIN_LIMIT} signup domains.`,
    }
  }
  return null
}

/** Joining only checks the member cap; pending invitations do not count. */
export function checkJoinCapacity(memberCount: number): MembershipDenial | null {
  if (memberCount >= ORGANIZATION_MEMBERSHIP_LIMIT) {
    return {
      statusCode: 409,
      code: 'MEMBERSHIP_LIMIT_REACHED',
      message: `This workspace has reached its limit of ${ORGANIZATION_MEMBERSHIP_LIMIT} members.`,
    }
  }
  return null
}

/** Admins are told about domain joins unless the workspace switched it off. */
export function readNotifyAdmins(settings: Record<string, any> | null | undefined): boolean {
  return settings?.signupDomainNotifyAdmins !== false
}
