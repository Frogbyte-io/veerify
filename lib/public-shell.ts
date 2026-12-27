/** Pure helpers for the public project shell (PublicProjectShell.vue). */

import { FEEDBACK_POST_SEGMENT, feedbackPostRef } from './public-site-path'

export interface ProjectPaths {
  feedback: string
  roadmap: string
  changelog: string
  status: string
  testimonials: string
  /** `/<project>/<product>` (custom domain: `/<product>`) */
  // eslint-disable-next-line no-unused-vars
  product: (productSlug: string) => string
  /** A feedback item's own page: `/<project>/p/<title-slug>-<id>` (custom domain: `/p/...`) */
  // eslint-disable-next-line no-unused-vars
  post: (item: { id: string; title?: string | null }) => string
}

/**
 * Tab links of a project's public site. Custom domains address sub-pages
 * without the project slug (`/changelog`, `/<product>`), workspace subdomains
 * with it (`/<project>/changelog`, `/<project>/<product>`).
 *
 * A status page on its own domain splits the site over two hosts: `statusUrl` is where the status page lives when
 * that is another host, `siteUrl` the rest of the site when the visitor is on the status page's domain.
 */
export function projectPaths(
  projectSlug: string,
  onCustomDomain: boolean,
  { siteUrl, statusUrl }: { siteUrl?: string | null; statusUrl?: string | null } = {}
): ProjectPaths {
  const base = siteUrl || (onCustomDomain ? '' : `/${projectSlug}`)
  return {
    feedback: base || '/',
    roadmap: `${base}/roadmap`,
    changelog: `${base}/changelog`,
    status: statusUrl || `${base}/status`,
    testimonials: `${base}/testimonials`,
    product: (productSlug: string) => `${base}/${productSlug}`,
    post: (item) => `${base}/${FEEDBACK_POST_SEGMENT}/${feedbackPostRef(item)}`,
  }
}

const TAB_LABELS: Record<string, string> = {
  feedback: 'Feedback',
  roadmap: 'Roadmap',
  changelog: 'Changelog',
  status: 'Status',
  testimonials: 'Testimonials',
}

/** `<entry> · Changelog · <project>`, omitting what is not known yet. */
export function shellTitle(active: string, projectName?: string | null, pageTitle?: string | null): string {
  return [pageTitle, TAB_LABELS[active] ?? active, projectName].filter(Boolean).join(' · ')
}

/**
 * The tab a project's public site opens on: the feedback board while Feedback is on, else the first other tab
 * that has something to show, or `null` when the site has nothing public.
 */
export function firstPublicTab(
  modules: Partial<Record<'feedbackEnabled' | 'roadmapEnabled' | 'changelogEnabled', boolean>> | null | undefined,
  { hasStatusPage = false, hasTestimonials = false }: { hasStatusPage?: boolean; hasTestimonials?: boolean } = {}
): 'feedback' | 'roadmap' | 'changelog' | 'status' | 'testimonials' | null {
  if (modules?.feedbackEnabled) return 'feedback'
  if (modules?.roadmapEnabled) return 'roadmap'
  if (modules?.changelogEnabled) return 'changelog'
  if (hasStatusPage) return 'status'
  if (hasTestimonials) return 'testimonials'
  return null
}
