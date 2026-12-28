/** AI visibility analysis contract. */

export type MarketingTermKind = 'brand' | 'competitor' | 'keyword'

export interface MarketingTermInput {
  id: string
  kind: MarketingTermKind
  label: string
  aliases: string[]
}

export interface TermMention {
  termId: string
  kind: MarketingTermKind
  /** Character index of the first match in the answer */
  firstIndex: number
  count: number
}

/** Output of the LLM extraction step (JSON schema in `analysis.ts`) */
export interface AnswerExtraction {
  /** Products/tools the answer recommends, in the order presented */
  recommended: string[]
  /** Sentiment towards the brand, when the brand is mentioned */
  brandSentiment: 'positive' | 'neutral' | 'negative' | null
  /** 0 to 100 (50 is neutral), when the brand is mentioned */
  sentimentScore?: number | null
  /** The sentence that says the most about the brand, copied from the answer */
  framingQuote?: string | null
  /** The same score for tracked competitors the answer mentions */
  competitorSentiment?: { name: string; score: number }[]
}

export interface AnswerAnalysis {
  brandMentioned: boolean
  /** 1-based position of the brand among recommended products; null if absent */
  brandRank: number | null
  competitorsMentioned: { termId: string; label: string; rank: number | null; sentimentScore: number | null }[]
  citationDomains: string[]
  brandSentiment: AnswerExtraction['brandSentiment']
  sentimentScore: number | null
  framingQuote: string | null
}
