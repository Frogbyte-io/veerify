/**
 * Images in task descriptions (shared by the editor, the renderer and the server). An image is stored once and linked
 * from the description as markdown: `![name](/api/tasks/images/<id>)`. Only links of that exact shape render as
 * images, so a description can never load an image from anywhere else.
 */
export const TASK_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const TASK_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export const TASK_IMAGE_ACCEPT = TASK_IMAGE_TYPES.join(',')

const ID = '[A-Za-z0-9-]{8,64}'
const IMAGE_LINK = new RegExp(`!\\[([^\\]\\n]{0,200})\\]\\(/api/tasks/images/(${ID})\\)`, 'g')

export function taskImageUrl(id: string): string {
  return `/api/tasks/images/${id}`
}

/** The markdown a description holds for an image: its name (brackets removed) as the alt text. */
export function taskImageMarkdown(id: string, name: string): string {
  const alt =
    name
      .replace(/[[\]\n\r]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200) || 'image'
  return `![${alt}](${taskImageUrl(id)})`
}

export type TaskTextPart = { type: 'text'; text: string } | { type: 'image'; id: string; alt: string; url: string }

/** Splits text into plain parts and task image links, in order. */
export function splitTaskImages(text: string): TaskTextPart[] {
  const parts: TaskTextPart[] = []
  let last = 0
  for (const match of text.matchAll(IMAGE_LINK)) {
    const index = match.index ?? 0
    if (index > last) parts.push({ type: 'text', text: text.slice(last, index) })
    parts.push({ type: 'image', alt: match[1] || 'image', id: match[2]!, url: taskImageUrl(match[2]!) })
    last = index + match[0].length
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) })
  return parts
}

export function hasTaskImages(text: string): boolean {
  return splitTaskImages(text).some((part) => part.type === 'image')
}

/** A client-side check before uploading (the server checks the bytes again): '' when fine, else why not. */
export function taskImageProblem(file: { type: string; size: number }): string {
  if (!(TASK_IMAGE_TYPES as readonly string[]).includes(file.type)) return 'Only PNG, JPEG, WebP and GIF images'
  if (file.size > TASK_IMAGE_MAX_BYTES) return 'Images can be up to 10 MB'
  if (file.size === 0) return 'The image is empty'
  return ''
}

/** Inserts `snippet` into `text` at `start..end` on its own line; returns the new text and the caret after it. */
export function insertOnOwnLine(
  text: string,
  start: number,
  end: number,
  snippet: string
): { text: string; caret: number } {
  const before = text.slice(0, start)
  const after = text.slice(end)
  const lead = before && !before.endsWith('\n') ? '\n' : ''
  const trail = after.startsWith('\n') ? '' : '\n'
  const inserted = `${lead}${snippet}${trail}`
  return { text: `${before}${inserted}${after}`, caret: before.length + inserted.length }
}

/** What the description shows while an image uploads (unique, never rendered as an image). */
export function imageUploadPlaceholder(name: string): string {
  const label =
    (name || 'image')
      .replace(/[[\]\n\r()]/g, ' ')
      .trim()
      .slice(0, 80) || 'image'
  return `![Uploading ${label}…](uploading:${Math.random().toString(36).slice(2, 10)})`
}

/**
 * Puts `markdown` where `placeholder` is (an empty `markdown` removes it with its line break). A placeholder the
 * person deleted meanwhile is not brought back.
 */
export function replacePlaceholder(text: string, placeholder: string, markdown: string): string {
  const at = text.indexOf(placeholder)
  if (at === -1) return text
  if (markdown) return `${text.slice(0, at)}${markdown}${text.slice(at + placeholder.length)}`
  const after = text.slice(at + placeholder.length)
  return `${text.slice(0, at)}${after.startsWith('\n') ? after.slice(1) : after}`
}

const PLACEHOLDER_LINE = /!\[Uploading [^\]\n]*…\]\(uploading:[a-z0-9]+\)\n?/g

/** The text without upload placeholders (what is saved while images are still uploading). */
export function stripUploadPlaceholders(text: string): string {
  return (text || '').replace(PLACEHOLDER_LINE, '')
}

/** `line` added at the end of `text`, on a line of its own. */
export function appendLine(text: string, line: string): string {
  if (!text) return line
  return `${text}${text.endsWith('\n') ? '' : '\n'}${line}`
}
