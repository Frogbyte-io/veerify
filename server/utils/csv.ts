/** Writes CSV downloads (RFC 4180), row by row. */

import { Readable } from 'node:stream'
import { sendStream, setHeader, type H3Event } from 'h3'

export type CsvValue = string | number | boolean | Date | null | undefined

/** Characters a spreadsheet reads as the start of a formula */
const FORMULA = /^[=+\-@\t\r]/

/** Text that a spreadsheet would run as a formula gets a leading apostrophe; numbers are left as they are. */
export function csvField(value: CsvValue): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return String(value)
  const text = FORMULA.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function csvLine(values: CsvValue[]): string {
  return `${values.map(csvField).join(',')}\r\n`
}

/** Several values in one cell */
export function csvList(values: (string | null | undefined)[]): string {
  return values.filter(Boolean).join('; ')
}

/** Rows of a download, in batches as they are read from the database. */
export type CsvBatches = AsyncIterable<CsvValue[][]>

/** The byte order mark makes Excel read the file as UTF-8. */
async function* csvChunks(header: string[], batches: CsvBatches) {
  yield `\uFEFF${csvLine(header)}`
  for await (const rows of batches) if (rows.length) yield rows.map(csvLine).join('')
}

/** Streams the file. What fails before the first rows still answers with an error; later it breaks the download. */
export async function sendCsv(event: H3Event, fileName: string, header: string[], batches: CsvBatches) {
  const iterator = batches[Symbol.asyncIterator]()
  const first = await iterator.next()
  async function* all() {
    try {
      if (first.done) return
      yield first.value
      for (let next = await iterator.next(); !next.done; next = await iterator.next()) yield next.value
    } finally {
      await iterator.return?.()
    }
  }
  setHeader(event, 'content-type', 'text/csv; charset=utf-8')
  setHeader(event, 'content-disposition', `attachment; filename="${fileName.replace(/[^\w.-]/g, '-')}"`)
  setHeader(event, 'cache-control', 'no-store')
  return sendStream(event, Readable.from(csvChunks(header, all())))
}
