import { describe, expect, it } from 'vitest'
import {
  SIGNUP_DOMAIN_LIMIT,
  checkClaimDomain,
  checkJoinCapacity,
  emailDomain,
  isPublicEmailDomain,
  normalizeSignupDomain,
  readNotifyAdmins,
} from '~/server/services/organization-signup-domain-rules'

const code = (denial: { code: string } | null) => denial?.code ?? null

describe('normalizeSignupDomain', () => {
  it('trims, lower-cases, strips one trailing dot and punycodes', () => {
    expect(normalizeSignupDomain(' FrogByte.IO. ')).toBe('frogbyte.io')
    expect(normalizeSignupDomain('bücher.de')).toBe('xn--bcher-kva.de')
  })

  it('refuses anything that is not a dotted hostname', () => {
    for (const input of ['localhost', '-a.com', 'a-.com', 'a..com', 'http://a.com', 'a@b.com', 'a b.com', '']) {
      expect(normalizeSignupDomain(input)).toBeNull()
    }
    expect(normalizeSignupDomain(`${'a'.repeat(250)}.com`)).toBeNull()
  })

  it('refuses suffixed hostnames and embedded whitespace instead of silently dropping them', () => {
    for (const input of [
      'example.com/path',
      'example.com?query',
      'example.com#frag',
      'example.com:8080',
      'example.com\\x.com',
      'exa\tmple.com',
      'exa\nmple.com',
      'exa mple.com',
      'example.com\u0000',
      'user@example.com',
    ]) {
      expect(normalizeSignupDomain(input)).toBeNull()
    }
    expect(emailDomain('a@example.com/path')).toBeNull()
  })
})

describe('emailDomain', () => {
  it('reads the normalised part after the last @', () => {
    expect(emailDomain('Jane@FrogByte.IO')).toBe('frogbyte.io')
    expect(emailDomain('a@b@frogbyte.io')).toBe('frogbyte.io')
    expect(emailDomain('no-at')).toBeNull()
  })
})

describe('isPublicEmailDomain', () => {
  it('knows public mail providers', () => {
    expect(isPublicEmailDomain('gmail.com')).toBe(true)
    expect(isPublicEmailDomain('gmx.de')).toBe(true)
    expect(isPublicEmailDomain('yandex.ru')).toBe(true)
    expect(isPublicEmailDomain('frogbyte.io')).toBe(false)
  })

  // The whole intended list: a provider missing here or in the rules is a claimable public domain.
  it.each([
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
    'gmx.de',
    'gmx.net',
    'gmx.com',
    'yandex.ru',
    'yandex.com',
  ])('treats %s as a public provider', (domain) => {
    expect(isPublicEmailDomain(domain)).toBe(true)
  })

  it.each(['frogbyte.io', 'mymail.ru', 'gmail.co', 'company.com'])('does not treat %s as public', (domain) => {
    expect(isPublicEmailDomain(domain)).toBe(false)
  })

  it.each(['proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me'])('knows Proton domain %s', (domain) => {
    expect(isPublicEmailDomain(domain)).toBe(true)
    expect(
      code(
        checkClaimDomain({
          actorRole: 'owner',
          actorEmail: `a@${domain}`,
          actorEmailVerified: true,
          domain,
          existingCount: 0,
        })
      )
    ).toBe('PUBLIC_EMAIL_DOMAIN')
  })
})

describe('checkClaimDomain', () => {
  const ok = {
    actorRole: 'admin',
    actorEmail: 'a@frogbyte.io',
    actorEmailVerified: true,
    domain: 'frogbyte.io',
    existingCount: 9,
  }

  it('allows a verified owner or admin on their own domain', () => {
    expect(checkClaimDomain(ok)).toBeNull()
    expect(checkClaimDomain({ ...ok, actorRole: 'owner' })).toBeNull()
  })

  it('refuses public domains first', () => {
    const denial = checkClaimDomain({ ...ok, actorRole: 'member', actorEmail: 'a@gmail.com', domain: 'gmail.com' })
    expect(denial?.code).toBe('PUBLIC_EMAIL_DOMAIN')
    expect(denial?.statusCode).toBe(400)
  })

  it('refuses plain members', () => {
    const denial = checkClaimDomain({ ...ok, actorRole: 'member' })
    expect(code(denial)).toBe('FORBIDDEN')
    expect(denial?.statusCode).toBe(403)
  })

  it('refuses unverified emails and other domains', () => {
    expect(code(checkClaimDomain({ ...ok, actorEmailVerified: false }))).toBe('DOMAIN_NOT_YOURS')
    expect(code(checkClaimDomain({ ...ok, domain: 'other.com' }))).toBe('DOMAIN_NOT_YOURS')
  })

  it('refuses beyond the limit', () => {
    expect(SIGNUP_DOMAIN_LIMIT).toBe(10)
    expect(code(checkClaimDomain({ ...ok, existingCount: 10 }))).toBe('SIGNUP_DOMAIN_LIMIT_REACHED')
  })
})

describe('checkJoinCapacity', () => {
  it('stops at the membership limit', () => {
    expect(checkJoinCapacity(49)).toBeNull()
    expect(checkJoinCapacity(50)?.code).toBe('MEMBERSHIP_LIMIT_REACHED')
  })
})

describe('readNotifyAdmins', () => {
  it('defaults to true', () => {
    expect(readNotifyAdmins(null)).toBe(true)
    expect(readNotifyAdmins(undefined)).toBe(true)
    expect(readNotifyAdmins({})).toBe(true)
    expect(readNotifyAdmins({ signupDomainNotifyAdmins: false })).toBe(false)
  })
})
