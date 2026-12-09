/** The longest title made from a description. */
export const TITLE_FROM_DESCRIPTION_MAX = 80

/**
 * A task title from its description (Stage 11D's fallback when no title is typed): the first sentence of the first
 * non-empty line, without mention markup, cut at a word to `TITLE_FROM_DESCRIPTION_MAX` characters. '' when there
 * is no text.
 */
export function titleFromDescription(description: string): string {
  const line =
    description
      .split('\n')
      .map((part) =>
        part
          .replace(/@\[([^\]]+)\]\([^)]*\)/g, '@$1')
          // Markdown emphasis, code and heading marks are not part of a title.
          .replace(/[*_`]+/g, '')
          .replace(/^#+\s*/, '')
          .trim()
      )
      .find(Boolean) || ''
  // A sentence ends at . ! or ? before a space, but not after a common abbreviation (Dr. Smith, e.g. this).
  const sentence = (line.match(/^.+?(?<!\b(?:Dr|Mr|Mrs|Ms|St|vs|etc|e\.g|i\.e))[.!?](?=\s|$)/i)?.[0] || line)
    .replace(/[.]$/, '')
    .trim()
  if (sentence.length <= TITLE_FROM_DESCRIPTION_MAX) return sentence
  const cut = sentence.slice(0, TITLE_FROM_DESCRIPTION_MAX - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > 0 ? cut.slice(0, space) : cut).trim()}…`
}
