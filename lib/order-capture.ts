/**
 * Quick add on Orders: one line in, an item out. Built on the Tasks quick add (`lib/task-capture.ts`, #300): the same
 * `@person` and `#project` matching and pickers. A bare link is enough; the server reads the name, picture and price
 * from the page (`server/services/orders/link-preview.ts`).
 *
 * - a link (`https://…`, or `www.` / `shop.example.com/…`): the product page; the store comes from its host
 * - `x2`, `2x`, `×2`, `2 pcs`: quantity
 * - `!needed` (`!now`, `!urgent`) or `!nice` (`!later`, `!anyway`): the flag
 * - `#project`: the project (key, name, or a unique prefix)
 * - `@person`: who wants it (`@me` is you)
 * - `for DECK-42` / `for "Decker Lite"`: what it is for
 * - `to office`: a delivery address, by the start of its name
 * - `149 kr`, `kr 149`, `€12.50`: the price of one (when there is no link, or the page has none)
 *
 * With a link, the remaining words become the note; without one, they are the name.
 */
import { type CapturePerson, type CaptureProject, resolvePerson, resolveProject } from '~/lib/task-capture'
import { normaliseOrderUrl, parsePriceToMinor, storeKeyFromUrl, ORDER_QUANTITY_MAX } from '~/lib/orders'

export type CaptureAddress = { id: string; label: string }

export type OrderCaptureOptions = {
  people?: readonly CapturePerson[]
  projects?: readonly CaptureProject[]
  addresses?: readonly CaptureAddress[]
  meId?: string | null
}

export type OrderCapture = {
  url: string | null
  storeKey: string | null
  /** The name typed (no link), else ''. */
  name: string
  /** Words left next to a link. */
  note: string
  quantity: number
  needed: boolean | null
  project: CaptureProject | null
  requestedBy: CapturePerson | null
  forLabel: string | null
  address: CaptureAddress | null
  unitPriceMinor: number | null
  currency: string | null
  /** `@`, `#` and `to` words that matched nothing; they stay in the text as typed. */
  unresolved: string[]
}

const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/[^\s<>"']*/i

function fold(value: string): string {
  return value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

export function captureIsEmpty(text: string): boolean {
  return !text.trim()
}

export function parseOrderCapture(text: string, options: OrderCaptureOptions = {}): OrderCapture {
  const out: OrderCapture = {
    url: null,
    storeKey: null,
    name: '',
    note: '',
    quantity: 1,
    needed: null,
    project: null,
    requestedBy: null,
    forLabel: null,
    address: null,
    unitPriceMinor: null,
    currency: null,
    unresolved: [],
  }
  let line = ` ${text.replace(/\s+/g, ' ').trim()} `

  const link = URL_PATTERN.exec(line)
  if (link) {
    const url = normaliseOrderUrl(link[0].replace(/[),.;]+$/, ''))
    if (url) {
      out.url = url
      out.storeKey = storeKeyFromUrl(url)
      line = line.replace(link[0], ' ')
    }
  }

  line = line.replace(/\s(?:[x×]\s?(\d{1,6})|(\d{1,6})\s?(?:x|×|pcs|stk|pc)\.?)(?=\s)/i, (_all, a, b) => {
    out.quantity = Math.min(ORDER_QUANTITY_MAX, Math.max(1, Number.parseInt(a ?? b, 10)))
    return ' '
  })

  line = line.replace(/\s!(needed|need|now|urgent|nice|later|anyway|maybe)(?=\s)/i, (_all, word: string) => {
    out.needed = !/^(nice|later|anyway|maybe)$/i.test(word)
    return ' '
  })

  line = line.replace(
    /\s(?:(?:kr|nok)\s?(\d[\d .,]*\d|\d)(?:,-)?|(\d[\d .,]*\d|\d)\s?(?:kr|nok|,-)|€\s?(\d[\d.,]*)|(\d[\d.,]*)\s?(?:€|eur)|\$\s?(\d[\d.,]*)|(\d[\d.,]*)\s?usd)(?=\s)/i,
    (all, k1, k2, e1, e2, d1, d2) => {
      const raw = k1 ?? k2 ?? e1 ?? e2 ?? d1 ?? d2
      const minor = parsePriceToMinor(raw)
      if (minor == null) return all
      out.unitPriceMinor = minor
      out.currency = k1 || k2 ? 'NOK' : e1 || e2 ? 'EUR' : 'USD'
      return ' '
    }
  )

  line = line.replace(/\s#([\p{L}\p{N}._-]+)(?=\s)/u, (all, word: string) => {
    const project = resolveProject(word, options.projects ?? [])
    if (project) {
      out.project = project
      return ' '
    }
    out.unresolved.push(`#${word}`)
    return all
  })

  line = line.replace(/\s@([\p{L}\p{N}._'-]+)(?=\s)/u, (all, word: string) => {
    const person = resolvePerson(word, options.people ?? [], options.meId)
    if (person) {
      out.requestedBy = person
      return ' '
    }
    out.unresolved.push(`@${word}`)
    return all
  })

  line = line.replace(/\sfor\s+(?:"([^"]{1,120})"|([A-Za-z][A-Za-z0-9]*-E?\d+))(?=\s)/i, (_all, quoted, key) => {
    out.forLabel = quoted ? quoted.trim() : String(key).toUpperCase()
    return ' '
  })

  line = line.replace(/\sto\s+([\p{L}\p{N}-]{2,})(?=\s)/u, (all, word: string) => {
    const query = fold(word)
    const matches = (options.addresses ?? []).filter((address) =>
      fold(address.label)
        .split(/[\s,]+/)
        .some((part) => part.startsWith(query))
    )
    if (matches.length === 1) {
      out.address = matches[0]!
      return ' '
    }
    // "to" is also an ordinary word ("adapter to USB-C"): only flag it when addresses exist and it looks like one.
    return all
  })

  const rest = line.replace(/\s+/g, ' ').trim()
  if (out.url) out.note = rest
  else out.name = rest
  return out
}

/** Whether the line can be added: a link, or a name. */
export function captureCanAdd(capture: OrderCapture): boolean {
  return Boolean(capture.url || capture.name)
}
