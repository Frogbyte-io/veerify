import { Marked, type Tokens, type TokenizerAndRendererExtension } from 'marked'
import { taskImageUrl } from '~/lib/task-images'

/**
 * Markdown for task descriptions and comments, rendered in the browser. The output goes into `v-html`, so it is safe
 * by construction rather than sanitised after the fact:
 *
 * - raw HTML in the source is shown as text, never parsed;
 * - links keep only http(s) and mailto targets and open in a new tab; anything else renders as its text;
 * - images render only for task image uploads (`/api/tasks/images/<id>`, `lib/task-images.ts`), so a description
 *   never loads an image from anywhere else; other images show their alt text. The server serves an upload only to
 *   people who can open its task now;
 * - mentions (`@[Name](user:<id>)`, `lib/task-mentions.ts`) become chips with the member's current name.
 *
 * Single newlines are line breaks (`breaks`), as the plain-text rendering kept them.
 */

export type MarkdownMember = { userId: string; name?: string | null }

const MAX_SOURCE = 100_000
const MENTION = /^@\[([^\]\n]{1,100})\]\(user:([A-Za-z0-9_-]{1,128})\)/
const TASK_IMAGE_PATH = /^\/api\/tasks\/images\/([A-Za-z0-9-]{8,64})$/
const SAFE_LINK = /^(https?:\/\/|mailto:)/i

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

type MentionToken = Tokens.Generic & { name: string; id: string }

function createMarked(members: MarkdownMember[]): Marked {
  const names = new Map(members.map((member) => [member.userId, member.name || '']))

  const mention: TokenizerAndRendererExtension = {
    name: 'taskMention',
    level: 'inline',
    start(src: string) {
      const index = src.indexOf('@[')
      return index < 0 ? undefined : index
    },
    tokenizer(src: string) {
      const match = MENTION.exec(src)
      if (!match) return undefined
      return { type: 'taskMention', raw: match[0], name: match[1]!, id: match[2]! }
    },
    renderer(token) {
      const { name, id } = token as MentionToken
      const shown = names.get(id) || name
      return `<span class="task-mention" title="${escapeHtml(shown)}" data-testid="mention-chip">@${escapeHtml(shown)}</span>`
    },
  }

  return new Marked({
    gfm: true,
    breaks: true,
    extensions: [mention],
    renderer: {
      // Raw HTML is shown as written.
      html({ text }) {
        return escapeHtml(text)
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens)
        const target = (href || '').trim()
        if (!SAFE_LINK.test(target)) return inner
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
        return `<a href="${escapeHtml(target)}"${titleAttr} target="_blank" rel="noopener noreferrer nofollow">${inner}</a>`
      },
      image({ href, text }) {
        const id = TASK_IMAGE_PATH.exec((href || '').trim())?.[1]
        const alt = escapeHtml(text || 'image')
        if (!id) return alt
        const url = taskImageUrl(id)
        return (
          `<a href="${url}" target="_blank" rel="noopener" class="task-image" data-testid="task-image-${id}">` +
          `<img src="${url}" alt="${alt}" loading="lazy"></a>`
        )
      },
    },
  })
}

/** The text as safe HTML (see above). */
export function renderTaskMarkdown(text: string, members: MarkdownMember[] = []): string {
  const source = (text || '').slice(0, MAX_SOURCE)
  if (!source.trim()) return ''
  try {
    return createMarked(members).parse(source, { async: false }) as string
  } catch {
    // Never fall back to unescaped text.
    return `<p>${escapeHtml(source)}</p>`
  }
}
