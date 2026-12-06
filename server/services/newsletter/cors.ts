import { setResponseHeaders, type H3Event } from 'h3'

/** CORS grant for one allowed origin on the browser signup endpoint. Never `*`, never credentials. */
export function setNewsletterCorsHeaders(event: H3Event, origin: string) {
  setResponseHeaders(event, {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  })
}
