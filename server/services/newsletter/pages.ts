/**
 * HTML pages for links opened straight from newsletter emails (confirm, manage, unsubscribe).
 */
import { setHeader, setResponseStatus, type H3Event } from 'h3'
import { escapeHtmlText, renderNoticePage } from '~/server/utils/marketing-notice-page'
import type { PreferenceView } from './preferences'

export function sendPage(event: H3Event, page: { title: string; body: string; status?: number }) {
  setHeader(event, 'content-type', 'text/html; charset=utf-8')
  setHeader(event, 'cache-control', 'no-store')
  setHeader(event, 'referrer-policy', 'no-referrer')
  if (page.status) setResponseStatus(event, page.status)
  return renderNoticePage({ title: page.title, body: page.body })
}

/**
 * A plain HTML form (the copy-paste website snippet) navigates to the response, so it gets a page, not JSON.
 * Script callers send JSON or ask for JSON and keep getting the JSON body.
 */
export function wantsSignupPage(event: H3Event): boolean {
  const headers = event.node.req.headers
  const contentType = String(headers['content-type'] ?? '').toLowerCase()
  return (
    contentType.startsWith('application/x-www-form-urlencoded') && String(headers.accept ?? '').includes('text/html')
  )
}

export function signupSentPage(event: H3Event) {
  return sendPage(event, {
    title: 'Check your email',
    body: '<p>Thanks! If this address can receive our emails, a confirmation link is on its way. Click it to finish subscribing.</p>',
  })
}

export function invalidLinkPage(event: H3Event) {
  return sendPage(event, {
    status: 404,
    title: 'This link does not work',
    body: '<p>It may have expired or been used already. If you still want to subscribe, sign up again.</p>',
  })
}

export function namesHtml(names: string[]): string {
  return names.map((name) => `<strong>${escapeHtmlText(name)}</strong>`).join(', ')
}

export function preferencesBody(view: PreferenceView): string {
  const active = view.lists.filter((list) => list.status !== 'unsubscribed')
  const project = escapeHtmlText(view.projectName)
  if (!active.length) {
    return `<p>You are not subscribed to any newsletter from <strong>${project}</strong>.</p>`
  }
  const rows = active
    .map(
      (list) => `<li style="margin:.5rem 0;display:flex;gap:1rem;align-items:center;justify-content:space-between">
<span>${escapeHtmlText(list.name)}${list.status === 'pending' ? ' <em>(not confirmed yet)</em>' : ''}</span>
<form method="post" style="margin:0"><input type="hidden" name="list" value="${escapeHtmlText(list.listId)}"><button type="submit">Unsubscribe</button></form>
</li>`
    )
    .join('')
  const all =
    active.length > 1
      ? `<form method="post"><input type="hidden" name="list" value="all"><button type="submit">Unsubscribe from all lists</button></form>`
      : ''
  return `<p>Newsletters you get from <strong>${project}</strong>:</p>
<ul style="list-style:none;padding:0">${rows}</ul>
${all}`
}

/**
 * Form fields of an unsubscribe POST. RFC 8058 receivers send `List-Unsubscribe=One-Click` as
 * `multipart/form-data` (preferred) or `application/x-www-form-urlencoded`; only plain text fields are read.
 */
export function parseUnsubscribeBody(contentType: string, raw: string): URLSearchParams {
  const params = new URLSearchParams()
  const boundary = /^multipart\/form-data\b.*?;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType.trim())
  if (!boundary) return new URLSearchParams(raw)
  const delimiter = `--${boundary[1] ?? boundary[2]}`
  for (const part of raw.split(delimiter).slice(1)) {
    if (part.startsWith('--')) break
    const split = part.indexOf('\r\n\r\n') >= 0 ? part.indexOf('\r\n\r\n') : part.indexOf('\n\n')
    if (split < 0) continue
    const headers = part.slice(0, split)
    const name = /content-disposition:[^\r\n]*\bname="([^"]*)"/i.exec(headers)?.[1]
    if (!name || /\bfilename=/i.test(headers)) continue
    const value = part
      .slice(split)
      .replace(/^(\r?\n){2}/, '')
      .replace(/\r?\n$/, '')
    params.append(name, value)
  }
  return params
}
