import { describe, expect, it } from 'vitest'
import { citationDomains } from '~/server/services/marketing/visibility/analysis'
import { citedSource } from '~/server/services/marketing/visibility/citations'
import { classifySource } from '~/server/services/marketing/visibility/source-types'
import { SourceCollector, sourceAction, type SourceAnswer } from '~/server/services/marketing/visibility/sources'

const context = {
  ownHost: 'acme.com',
  competitors: [
    { label: 'Rival', domain: 'rival.com' },
    { label: 'Nodomain', domain: null },
  ],
}

function answer(input: Partial<SourceAnswer> & { urls?: string[]; rivals?: string[] }): SourceAnswer {
  return {
    promptId: 'p1',
    provider: 'openai',
    brandMentioned: false,
    competitorsMentioned: (input.rivals ?? []).map((label) => ({ label })),
    citations: (input.urls ?? []).map((url) => ({ url })),
    ...input,
  }
}

function collect(...answers: SourceAnswer[]) {
  const collector = new SourceCollector(context)
  answers.forEach((item) => collector.add(item))
  return collector.result()
}

describe('citedSource', () => {
  it('drops www, tracking, fragments and trailing slashes, and keeps real parameters', () => {
    expect(citedSource({ url: 'http://WWW.G2.com/products/acme/?utm_source=openai&page=2#top' })).toEqual({
      domain: 'g2.com',
      url: 'https://g2.com/products/acme?page=2',
    })
    expect(citedSource({ url: 'not a url' })).toBeNull()
    expect(citedSource({ url: 'javascript:alert(1)' })).toBeNull()
  })

  it('takes the site from the title behind Gemini redirects, and never Google itself', () => {
    const url = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc'
    expect(citedSource({ url, title: 'www.g2.com' })).toEqual({ domain: 'g2.com', url: null })
    expect(citedSource({ url, title: 'Best tools of 2026' })).toBeNull()
    expect(citedSource({ url })).toBeNull()
    expect(citationDomains([{ url, title: 'g2.com' }, { url: 'https://www.g2.com/x' }, { url }])).toEqual(['g2.com'])
  })
})

describe('classifySource', () => {
  it.each([
    ['acme.com', 'own'],
    ['blog.acme.com', 'own'],
    ['notacme.com', 'other'],
    ['rival.com', 'competitor'],
    ['docs.rival.com', 'competitor'],
    ['old.reddit.com', 'ugc'],
    ['news.ycombinator.com', 'ugc'],
    ['uk.trustpilot.com', 'ugc'],
    ['techcrunch.com', 'editorial'],
    ['bbc.co.uk', 'editorial'],
    ['en.wikipedia.org', 'reference'],
    ['docs.stripe.com', 'reference'],
    ['someblog.io', 'other'],
  ])('%s is %s', (host, type) => {
    expect(classifySource(host, context).type).toBe(type)
  })

  it('names the competitor', () => {
    expect(classifySource('www2.rival.com', context).competitor).toBe('Rival')
  })
})

describe('sourceAction', () => {
  it('opens Mentions for sources it watches and the launch kit for its directories', () => {
    expect(sourceAction('reddit.com')).toEqual({ kind: 'mentions', source: 'reddit' })
    expect(sourceAction('news.ycombinator.com')).toEqual({ kind: 'mentions', source: 'hackernews' })
    expect(sourceAction('g2.com')).toEqual({ kind: 'launch', id: 'g2', name: 'G2' })
    expect(sourceAction('someblog.io')).toBeNull()
  })
})

describe('gaps', () => {
  it('counts only answers that name a competitor and not the brand', () => {
    const result = collect(
      answer({ urls: ['https://g2.com/a'], rivals: ['Rival'] }),
      answer({ urls: ['https://named.com'], rivals: ['Rival'], brandMentioned: true }),
      answer({ urls: ['https://nobody.com'] }),
      answer({ urls: ['https://unknown.com'], rivals: ['Rival'], brandMentioned: null }),
      answer({ urls: ['https://acme.com/x', 'https://rival.com/y'], rivals: ['Rival'] })
    )
    expect(result.gapAnswers).toBe(2)
    expect(result.gaps.map((row) => row.domain)).toEqual(['g2.com'])
    expect(result.gaps[0]!.action).toMatchObject({ kind: 'launch', id: 'g2' })
  })

  it('ranks by answers times prompts, and lists the competitors named', () => {
    const often = Array.from({ length: 4 }, () => answer({ urls: ['https://often.com'], rivals: ['Rival'] }))
    const wide = ['p1', 'p2', 'p3'].map((promptId) =>
      answer({ promptId, urls: ['https://wide.com/1', 'https://wide.com/2'], rivals: ['Rival', 'Other'] })
    )
    const result = collect(
      ...often,
      ...wide,
      answer({ provider: 'gemini', urls: ['https://wide.com'], rivals: ['Rival'] })
    )
    expect(result.gaps.map((row) => [row.domain, row.answers, row.score])).toEqual([
      ['wide.com', 4, 12],
      ['often.com', 4, 4],
    ])
    expect(result.gaps[0]).toMatchObject({
      providers: ['gemini', 'openai'],
      promptIds: ['p1', 'p2', 'p3'],
      competitors: [
        { label: 'Rival', answers: 4 },
        { label: 'Other', answers: 3 },
      ],
      share: 0.5,
    })
  })
})

describe('domains, pages and own site', () => {
  it('counts a source once per answer and merges the same page', () => {
    const result = collect(
      answer({ urls: ['https://x.org/a?utm_source=openai', 'https://www.x.org/a/', 'https://x.org/b'] }),
      answer({ urls: ['http://x.org/a'] })
    )
    expect(result.domains).toMatchObject([{ domain: 'x.org', answers: 2, share: 1 }])
    expect(result.pages.map((page) => [page.url, page.answers])).toEqual([
      ['https://x.org/a', 2],
      ['https://x.org/b', 1],
    ])
  })

  it('shows own pages, and prompts that cite a competitor instead', () => {
    const gemini = { url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/1', title: 'rival.com' }
    const result = collect(
      answer({ promptId: 'both', urls: ['https://acme.com/pricing', 'https://rival.com/pricing'] }),
      answer({ promptId: 'rival', urls: ['https://rival.com/pricing'] }),
      answer({ promptId: 'rival', citations: [gemini] })
    )
    expect(result.own.pages.map((page) => page.url)).toEqual(['https://acme.com/pricing'])
    expect(result.own.competitorPrompts).toEqual([
      {
        promptId: 'rival',
        answers: 2,
        pages: [
          { url: 'https://rival.com', competitor: 'Rival', answers: 1 },
          { url: 'https://rival.com/pricing', competitor: 'Rival', answers: 1 },
        ],
      },
    ])
  })

  it('is empty without answers', () => {
    expect(collect()).toMatchObject({ answers: 0, gaps: [], domains: [], pages: [] })
  })
})
