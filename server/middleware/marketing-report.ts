import { findSharedSite } from '~/server/services/marketing/reports/store'

const PAGE = '/marketing-report/'

/** The shared report page: 404 for a revoked or expired link, and never indexed, cached or named as a referrer. */
export default defineEventHandler(async (event) => {
  const { pathname } = getRequestURL(event)
  if (!pathname.startsWith(PAGE)) return
  setHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
  setHeader(event, 'Referrer-Policy', 'no-referrer')
  setHeader(event, 'Cache-Control', 'no-store')
  if (!(await findSharedSite(pathname.slice(PAGE.length).replace(/\/$/, '')))) setResponseStatus(event, 404)
})
