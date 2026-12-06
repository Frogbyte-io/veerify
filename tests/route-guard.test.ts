import { describe, expect, it } from 'vitest'
import {
  isProtectedRoute,
  isPublicHostAppRoute,
  legacyChangelogRedirect,
  legacySupportRedirect,
  legacyRoadmapRedirect,
  resolvePublicHostRedirect,
} from '~/lib/route-guard'

describe('public hosts (custom domains and team subdomains)', () => {
  it('lets /changelog and /changelog/<slug> through to the public catch-all page', () => {
    expect(resolvePublicHostRedirect('/changelog')).toBeNull()
    expect(resolvePublicHostRedirect('/changelog/v1-0')).toBeNull()
    expect(resolvePublicHostRedirect('/acme-app/changelog')).toBeNull()
    expect(resolvePublicHostRedirect('/roadmap')).toBeNull()
    expect(resolvePublicHostRedirect('/testimonials')).toBeNull()
  })

  it('still bounces dashboard routes, including the dashboard changelog', () => {
    expect(resolvePublicHostRedirect('/dashboard')).toBe('/')
    expect(resolvePublicHostRedirect('/dashboard/changelog')).toBe('/')
    expect(resolvePublicHostRedirect('/dashboard/changelog/abc')).toBe('/')
    expect(resolvePublicHostRedirect('/dashboard/roadmap')).toBe('/')
    expect(resolvePublicHostRedirect('/marketing/reviews')).toBe('/')
    expect(isPublicHostAppRoute('/login')).toBe(true)
  })
})

describe('app host', () => {
  it('protects the dashboard changelog through the /dashboard prefix', () => {
    expect(isProtectedRoute('/dashboard/changelog')).toBe(true)
    expect(isProtectedRoute('/dashboard/changelog/new')).toBe(true)
  })

  it('does not treat bare /changelog as a dashboard page', () => {
    expect(isProtectedRoute('/changelog')).toBe(false)
  })

  it('keeps the token-based feedback edit page public', () => {
    expect(isProtectedRoute('/feedback/abc/edit')).toBe(false)
    expect(isProtectedRoute('/feedback')).toBe(true)
  })

  it('forwards old /changelog links to /dashboard/changelog, keeping the query', () => {
    expect(legacyChangelogRedirect('/changelog', '?product=acme')).toBe('/dashboard/changelog?product=acme')
    expect(legacyChangelogRedirect('/changelog/e1', '?product=acme')).toBe('/dashboard/changelog/e1?product=acme')
    expect(legacyChangelogRedirect('/changelogs')).toBeNull()
    expect(legacyChangelogRedirect('/dashboard/changelog')).toBeNull()
  })

  it('forwards old /support links to /inbox, keeping the rest of the path and the query', () => {
    expect(legacySupportRedirect('/support', '?conversationId=c1')).toBe('/inbox?conversationId=c1')
    expect(legacySupportRedirect('/support/settings', '?inboxId=i1')).toBe('/inbox/settings?inboxId=i1')
    expect(legacySupportRedirect('/support/contacts/k1')).toBe('/inbox/contacts/k1')
    expect(legacySupportRedirect('/supportive')).toBeNull()
    expect(legacySupportRedirect('/api/support/conversations')).toBeNull()
  })

  it('protects the dashboard roadmap and keeps bare /roadmap out of the protected set', () => {
    expect(isProtectedRoute('/dashboard/roadmap')).toBe(true)
    expect(isProtectedRoute('/roadmap')).toBe(false)
  })

  it('forwards bare /roadmap to /dashboard/roadmap, keeping the query', () => {
    expect(legacyRoadmapRedirect('/roadmap', '?product=acme')).toBe('/dashboard/roadmap?product=acme')
    expect(legacyRoadmapRedirect('/roadmaps')).toBeNull()
    expect(legacyRoadmapRedirect('/dashboard/roadmap')).toBeNull()
    expect(legacyRoadmapRedirect('/acme-app/roadmap')).toBeNull()
  })
})

describe('tasks routes', () => {
  it('protects the tasks pages and keeps them off public hosts', () => {
    expect(isProtectedRoute('/tasks')).toBe(true)
    expect(isProtectedRoute('/tasks/VEER-1')).toBe(true)
    expect(isPublicHostAppRoute('/tasks')).toBe(true)
    expect(resolvePublicHostRedirect('/tasks/settings')).toBe('/')
  })
})
