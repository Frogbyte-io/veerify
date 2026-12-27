import { describe, expect, it } from 'vitest'
import { firstPublicTab, projectPaths, shellTitle } from '~/lib/public-shell'
import { isModuleOffMessage } from '~/lib/changelog-editor'

describe('projectPaths', () => {
  it('addresses sub-pages without the project slug on a custom domain', () => {
    const paths = projectPaths('acme', true)
    expect(paths).toMatchObject({
      feedback: '/',
      roadmap: '/roadmap',
      changelog: '/changelog',
      status: '/status',
      testimonials: '/testimonials',
    })
    expect(paths.product('decker')).toBe('/decker')
    expect(paths.post({ id: '3f2b8c1e-6a4d-4e2f-9b1a-0c7d5e8f9a21', title: 'Dark mode' })).toBe(
      '/p/dark-mode-3f2b8c1e-6a4d-4e2f-9b1a-0c7d5e8f9a21'
    )
  })

  it('prefixes the project slug on workspace subdomains', () => {
    const paths = projectPaths('acme', false)
    expect(paths).toMatchObject({
      feedback: '/acme',
      roadmap: '/acme/roadmap',
      changelog: '/acme/changelog',
      status: '/acme/status',
      testimonials: '/acme/testimonials',
    })
    expect(paths.product('decker')).toBe('/acme/decker')
    expect(paths.post({ id: 'seed_1', title: 'X' })).toBe('/acme/p/seed_1')
  })

  it('spans two hosts when the status page has its own domain', () => {
    const onSite = projectPaths('acme', true, { statusUrl: 'https://status.acme.com' })
    expect(onSite).toMatchObject({ feedback: '/', roadmap: '/roadmap', status: 'https://status.acme.com' })
    const onStatus = projectPaths('acme', false, { siteUrl: 'https://org.veerify.io/acme', statusUrl: '/' })
    expect(onStatus).toMatchObject({
      feedback: 'https://org.veerify.io/acme',
      roadmap: 'https://org.veerify.io/acme/roadmap',
      status: '/',
    })
  })
})

describe('shellTitle', () => {
  it('builds list and entry titles, omitting unknown parts', () => {
    expect(shellTitle('changelog', 'Acme')).toBe('Changelog · Acme')
    expect(shellTitle('changelog', 'Acme', 'v1.2 released')).toBe('v1.2 released · Changelog · Acme')
    expect(shellTitle('testimonials', undefined)).toBe('Testimonials')
  })
})

describe('isModuleOffMessage', () => {
  it('separates "module off" from a non-member 403', () => {
    expect(isModuleOffMessage('Changelog is not enabled for this project')).toBe(true)
    expect(isModuleOffMessage('You do not have access to this project')).toBe(false)
    expect(isModuleOffMessage('')).toBe(false)
  })
})

describe('firstPublicTab', () => {
  it('opens the feedback board while Feedback is on', () => {
    expect(firstPublicTab({ feedbackEnabled: true, roadmapEnabled: true })).toBe('feedback')
  })

  it('falls back to the first other tool that is on, then the status page, then testimonials', () => {
    expect(firstPublicTab({ feedbackEnabled: false, roadmapEnabled: true, changelogEnabled: true })).toBe('roadmap')
    expect(firstPublicTab({ changelogEnabled: true })).toBe('changelog')
    expect(firstPublicTab({}, { hasStatusPage: true, hasTestimonials: true })).toBe('status')
    expect(firstPublicTab({}, { hasTestimonials: true })).toBe('testimonials')
  })

  it('has nothing to open when no public tool is on', () => {
    expect(firstPublicTab({ feedbackEnabled: false })).toBeNull()
    expect(firstPublicTab(null)).toBeNull()
  })
})
