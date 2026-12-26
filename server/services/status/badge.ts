import type { PublicComponentState, PublicOverallState } from '~/lib/public-status'

/** A small SVG badge (`status | operational`) for READMEs and footers. */

const BADGE_TEXT: Record<PublicOverallState | 'down', string> = {
  operational: 'operational',
  partial_outage: 'partial outage',
  major_outage: 'major outage',
  down: 'down',
  unknown: 'checking',
  paused: 'paused',
}

const GREEN = '#15803d'
const AMBER = '#b45309'
const RED = '#b91c1c'
const GREY = '#64748b'

const BADGE_COLOR: Record<PublicOverallState | 'down', string> = {
  operational: GREEN,
  partial_outage: AMBER,
  major_outage: RED,
  down: RED,
  unknown: GREY,
  paused: GREY,
}

const MAX_LABEL = 40

function escapeXml(value: string) {
  return (
    value
      // Control characters are not allowed in XML, even escaped
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f]/g, ' ')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  )
}

export function renderStatusBadge(label: string, state: PublicOverallState | PublicComponentState) {
  const chars = [...label]
  const left = chars.length > MAX_LABEL ? `${chars.slice(0, MAX_LABEL - 1).join('')}…` : label
  const right = BADGE_TEXT[state]
  // Estimated for an 11px sans-serif; textLength below makes the text fit whatever font the viewer has
  const textWidth = (text: string) => Math.round([...text].length * 6.4)
  const leftText = textWidth(left)
  const rightText = textWidth(right)
  const leftWidth = leftText + 14
  const width = leftWidth + rightText + 14
  const title = escapeXml(`${left}: ${right}`)
  const text = (x: number, length: number, value: string) =>
    `<text x="${x}" y="14" textLength="${length}" lengthAdjust="spacingAndGlyphs">${escapeXml(value)}</text>`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
    `<clipPath id="r"><rect width="${width}" height="20" rx="3"/></clipPath>`,
    `<g clip-path="url(#r)"><rect width="${leftWidth}" height="20" fill="#334155"/>`,
    `<rect x="${leftWidth}" width="${width - leftWidth}" height="20" fill="${BADGE_COLOR[state]}"/></g>`,
    `<g fill="#fff" font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="11">`,
    text(7, leftText, left),
    text(leftWidth + 7, rightText, right),
    '</g></svg>',
  ].join('')
}
