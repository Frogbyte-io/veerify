import { describe, expect, it } from 'vitest'
import {
  applyWording,
  MAX_SEARCH_SUGGESTIONS,
  namesBrand,
  promptFromQuery,
  promptKey,
  rewordInput,
  searchSuggestions,
  siteName,
} from '../server/services/marketing/visibility/search-prompts'

const stat = (query: string, impressions = 100) => ({ query, impressions, clicks: 1, position: 5 })
const context = { brandNames: ['Acme'], competitorNames: ['UserVoice'], prompts: [] }

describe('promptFromQuery', () => {
  it.each([
    ['best customer feedback tool', 'What is the best customer feedback tool?'],
    ['best feedback tools for small business', 'What are the best feedback tools for small business?'],
    ['top 10 feature voting tools 2026', 'What are the top 10 feature voting tools?'],
    ['best crm saas', 'What is the best CRM SaaS?'],
    ['feedback software for startups', 'What is the best feedback software for startups?'],
    ['how to collect user feedback reddit', 'How do I collect user feedback?'],
    ['should i use a feedback board?', 'Should I use a feedback board?'],
    ['canny vs uservoice pricing', 'Which is better, canny or UserVoice?'],
    ['a1 vs b2 versus c3', 'Which is better, a1, b2 or c3?'],
    ['difference between crm and helpdesk', 'What is the difference between CRM and helpdesk?'],
    ['uservoice alternative', 'What are the best alternatives to UserVoice?'],
    ['free alternatives to uservoice', 'What are the best free alternatives to UserVoice?'],
    ['uservoice alternatives for startups', 'What are the best alternatives to UserVoice for startups?'],
  ])('%s', (query, text) => {
    const prompt = promptFromQuery(query, ['UserVoice'])
    expect(prompt?.locale).toBe('en')
    // Only known names and the first letter get capitals
    expect(prompt?.text).toBe(text)
  })

  it.each([
    ['beste verktøy for tilbakemeldinger', 'Hva er beste verktøy for tilbakemeldinger?'],
    ['hvordan samle tilbakemeldinger i saas', 'Hvordan samle tilbakemeldinger i SaaS?'],
    ['gratis alternativer til uservoice', 'Hva er de beste gratis alternativene til UserVoice?'],
    ['canny vs uservoice på norsk', 'Hva er best av canny og UserVoice på norsk?'],
    ['forskjellen på crm og erp', 'Hva er forskjellen på CRM og ERP?'],
  ])('Norwegian: %s', (query, text) => {
    expect(promptFromQuery(query, ['UserVoice'])).toMatchObject({ text, locale: 'no' })
  })

  it.each([
    'feedback',
    'customer feedback tool',
    'alternatives',
    'canny login',
    'how to log in to canny',
    'canny.io alternative',
    'best "exact phrase" tool',
    'how to email jo@example.com',
    'how to call 004712345678',
    'what is',
  ])('leaves out %s', (query) => expect(promptFromQuery(query)).toBeNull())
})

describe('brand names', () => {
  it('are found as words, written apart or together, and never inside another word', () => {
    expect(namesBrand('acme alternatives', ['Acme'])).toBe(true)
    expect(namesBrand('is dot matrix labs good', ['Dotmatrixlabs'])).toBe(true)
    expect(namesBrand('dotmatrix-labs vs x', ['Dot Matrix Labs'])).toBe(true)
    expect(namesBrand('best macme tool', ['Acme', ''])).toBe(false)
  })

  it('include the name in the address', () => {
    expect(['https://www.acme.com', 'https://app.acme.co.uk', 'https://acme.io'].map(siteName)).toEqual([
      'acme',
      'acme',
      'acme',
    ])
  })
})

describe('searchSuggestions', () => {
  it('ranks by impressions and leaves out the brand, rare queries and the rest', () => {
    const out = searchSuggestions(
      [
        stat('how to collect feedback', 50),
        stat('best feedback tool', 900),
        stat('acme vs uservoice', 5000),
        stat('feedback', 9000),
        stat('what is a feedback board', 10),
        stat('why use a feedback board', 9),
      ],
      context
    )
    expect(out.map((item) => [item.query, item.impressions])).toEqual([
      ['best feedback tool', 900],
      ['how to collect feedback', 50],
      ['what is a feedback board', 10],
    ])
    expect(out[0]).toMatchObject({ kind: 'best', clicks: 1, position: 5 })
  })

  it('asks the same thing once, and nothing that is tracked', () => {
    const out = searchSuggestions([stat('best feedback tool', 90), stat('best feedback tools', 80), stat('a vs b x')], {
      ...context,
      prompts: [{ text: 'My own wording?', sourceQuery: 'a vs b x' }],
    })
    expect(out.map((item) => item.query)).toEqual(['best feedback tool'])
    const again = searchSuggestions([stat('best feedback tool')], {
      ...context,
      prompts: [{ text: 'What is the best feedback tool?', sourceQuery: null }],
    })
    expect(again).toEqual([])
    expect(promptKey('Which is better, A or B?')).toBe(promptKey('Which is better, B or A?'))
  })

  it('stops at the maximum', () => {
    const queries = Array.from({ length: 50 }, (_, i) => stat(`how to do thing number ${i}`))
    expect(searchSuggestions(queries, context)).toHaveLength(MAX_SEARCH_SUGGESTIONS)
  })
})

describe('AI wording', () => {
  const suggestions = searchSuggestions(
    [stat('best feedback tool', 4321), stat('how to collect feedback', 99)],
    context
  )

  it('sends the terms and never the figures', () => {
    const input = rewordInput(suggestions)
    expect(input).toContain('best feedback tool')
    expect(input).not.toMatch(/4321|99|impressions|clicks|position/)
  })

  it('takes usable wording and keeps its own for the rest', () => {
    const texts = (raw: unknown) => applyWording(suggestions, raw, ['Acme']).map((item) => item.text)
    expect(texts([{ id: 0, text: ' Which feedback  tool should I pick? ' }])).toEqual([
      'Which feedback tool should I pick?',
      'How do I collect feedback?',
    ])
    const own = suggestions.map((item) => item.text)
    expect(
      texts([{ id: 0, text: 'Is Acme the best tool?' }, { id: 1, text: 'Short' }, null, { id: 9, text: 'x' }])
    ).toEqual(own)
    expect(texts('nonsense')).toEqual(own)
    // Two terms never become the same prompt
    const same = 'How do I get feedback from users?'
    expect(
      texts([
        { id: 0, text: same },
        { id: 1, text: same },
      ])
    ).toEqual([same, own[1]])
  })
})
