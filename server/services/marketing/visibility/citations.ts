/** Reads what an AI engine cited: the site, and the page when the engine names it. */

import { bareHost } from '~/server/services/marketing/competitors/hosts'

/** Gemini links every source through this host; only the title names the site ("g2.com"). */
const REDIRECT_HOST = 'vertexaisearch.cloud.google.com'
const HOST_PATTERN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/
const TRACKING = /^(utm_.*|gclid|fbclid|msclkid|ref|ref_src|srsltid)$/i

export interface CitedSource {
  /** Bare host, without `www.` */
  domain: string
  /** The page without tracking parameters and fragment; null when the engine hides it behind a redirect */
  url: string | null
}

export function citedSource(citation: { url: string; title?: string | null }): CitedSource | null {
  let url: URL
  try {
    url = new URL(citation.url)
  } catch {
    return null
  }
  const domain = bareHost(url.hostname)
  if (!domain) return null
  if (domain === REDIRECT_HOST) {
    const named = bareHost(citation.title ?? '')
    return HOST_PATTERN.test(named) ? { domain: named, url: null } : null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { domain, url: null }
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key)
  const path = url.pathname.replace(/\/+$/, '')
  return { domain, url: `https://${url.host.toLowerCase().replace(/^www\./, '')}${path}${url.search}` }
}
