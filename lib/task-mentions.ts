/**
 * Mentions in task descriptions and comments are stored in the markdown as `@[Display name](<kind>:<id>)`.
 * The id is authoritative (renames don't break a mention); the name is only what was shown when it was
 * written. `kind` is `user` today, leaving room for agents to be mentioned later.
 */
export const MENTION_KINDS = ['user'] as const
export type MentionKind = (typeof MENTION_KINDS)[number]

export type Mention = { kind: MentionKind; id: string; name: string }

export type MentionSegment = { type: 'text'; text: string } | { type: 'mention'; mention: Mention }

const MENTION_PATTERN = /@\[([^\]\n]{1,100})\]\(([a-z]+):([A-Za-z0-9_-]{1,128})\)/g

function isMentionKind(kind: string): kind is MentionKind {
  return (MENTION_KINDS as readonly string[]).includes(kind)
}

export function formatMention(mention: Mention): string {
  const name =
    mention.name
      .replace(/[[\]()\r\n]/g, '')
      .trim()
      .slice(0, 100) || 'someone'
  return `@[${name}](${mention.kind}:${mention.id})`
}

/** The text split into plain text and mentions of known kinds (unknown kinds stay text). */
export function mentionSegments(body: string): MentionSegment[] {
  const segments: MentionSegment[] = []
  let text = ''
  let last = 0
  for (const match of body.matchAll(MENTION_PATTERN)) {
    const [whole, name, kind, id] = match
    if (!isMentionKind(kind!)) continue
    text += body.slice(last, match.index)
    if (text) segments.push({ type: 'text', text })
    text = ''
    segments.push({ type: 'mention', mention: { kind, id: id!, name: name! } })
    last = match.index! + whole.length
  }
  text += body.slice(last)
  if (text) segments.push({ type: 'text', text })
  return segments
}

/** Every mention of a known kind, once per kind and id (first occurrence wins). */
export function parseMentions(body: string): Mention[] {
  const seen = new Set<string>()
  const mentions: Mention[] = []
  for (const segment of mentionSegments(body)) {
    if (segment.type !== 'mention') continue
    const key = `${segment.mention.kind}:${segment.mention.id}`
    if (seen.has(key)) continue
    seen.add(key)
    mentions.push(segment.mention)
  }
  return mentions
}

/** The text with every mention shown as `@Name`, for notifications and previews. */
export function mentionsToPlainText(body: string): string {
  return mentionSegments(body)
    .map((segment) => (segment.type === 'text' ? segment.text : `@${segment.mention.name}`))
    .join('')
}

/**
 * The `@query` being typed right before the caret (for the mention picker), or null. The `@` must start
 * the text or follow whitespace or `(`, and the query has no spaces or mention brackets.
 */
export function mentionQueryAt(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|[\s(])@([^\s@[\]()]{0,50})$/.exec(text.slice(0, caret))
  if (!match) return null
  return { start: caret - match[2]!.length - 1, query: match[2]! }
}

/**
 * Replaces the `@query` from `start` to `caret` with the mention and a space (unless whitespace already
 * follows); the caret goes after both.
 */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  mention: Mention
): { text: string; caret: number } {
  const rest = text.slice(caret)
  const spaced = /^\s/.test(rest)
  const inserted = spaced ? formatMention(mention) : `${formatMention(mention)} `
  return { text: text.slice(0, start) + inserted + rest, caret: start + inserted.length + (spaced ? 1 : 0) }
}
