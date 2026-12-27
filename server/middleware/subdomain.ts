import { resolvePublicHost } from '~/server/utils/public-host'
import { maybeSendPublicPageMarkdown } from '~/server/services/public-site/negotiation'

// The OAuth endpoints (server/routes/oauth/*), exact paths: a public project slugged `oauth` keeps its pages.
const OAUTH_ENDPOINTS = new Set(['/oauth/authorize', '/oauth/token', '/oauth/register', '/oauth/revoke'])

function isPageRequest(pathname: string) {
  return (
    !pathname.startsWith('/api/') &&
    !pathname.startsWith('/_nuxt/') &&
    pathname !== '/favicon.ico' &&
    pathname !== '/mcp' &&
    !OAUTH_ENDPOINTS.has(pathname) &&
    !pathname.startsWith('/.well-known/oauth-')
  )
}

export default defineEventHandler(async (event) => {
  event.context.publicOrgSlug = null
  event.context.publicProjectSlug = null
  event.context.publicStatusDomain = false

  const pathname = getRequestURL(event).pathname
  if (!isPageRequest(pathname)) {
    return
  }

  const host = await resolvePublicHost(event)
  if (host.kind === 'custom-domain' || host.kind === 'status-domain') {
    event.context.publicOrgSlug = host.orgSlug
    event.context.publicProjectSlug = host.projectSlug
    event.context.publicStatusDomain = host.kind === 'status-domain'
  } else if (host.kind === 'subdomain') {
    event.context.publicOrgSlug = host.orgSlug
  } else {
    return
  }

  // Agents get the page's content as markdown (`<page>.md`, or `Accept: text/markdown`)
  // instead of the client-rendered app shell.
  setHeader(event, 'Vary', 'Accept')
  return maybeSendPublicPageMarkdown(event)
})
