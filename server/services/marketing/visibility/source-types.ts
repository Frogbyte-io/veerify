/** What kind of site an AI engine cites (#60). A static list on purpose: no external lookups. */

import { getDomain } from 'tldts'
import { hostMatchesDomain } from '~/server/services/marketing/competitors/hosts'

export type SourceType = 'own' | 'competitor' | 'ugc' | 'editorial' | 'reference' | 'other'

/** Raise it when the lists change: the same answers can then be classified differently. */
export const SOURCE_TYPES_VERSION = 1

/** Anyone can post, review or list a product here. */
const UGC = new Set([
  'alternativeto.net',
  'betalist.com',
  'bsky.app',
  'capterra.com',
  'crunchbase.com',
  'dev.to',
  'discord.com',
  'facebook.com',
  'futurepedia.io',
  'g2.com',
  'gartner.com',
  'getapp.com',
  'github.com',
  'gitlab.com',
  'hashnode.com',
  'hashnode.dev',
  'indiehackers.com',
  'instagram.com',
  'linkedin.com',
  'lobste.rs',
  'medium.com',
  'openalternative.co',
  'peerlist.io',
  'peerspot.com',
  'producthunt.com',
  'quora.com',
  'reddit.com',
  'saashub.com',
  'serverfault.com',
  'slant.co',
  'slashdot.org',
  'softwareadvice.com',
  'sourceforge.net',
  'stackexchange.com',
  'stackoverflow.com',
  'stackshare.io',
  'startupstash.com',
  'substack.com',
  'superuser.com',
  'threads.net',
  'tiktok.com',
  'trustpilot.com',
  'trustradius.com',
  'twitter.com',
  'uneed.best',
  'x.com',
  'ycombinator.com',
  'youtu.be',
  'youtube.com',
])

/** Publications with an editorial team, "best tools" lists included. */
const EDITORIAL = new Set([
  'arstechnica.com',
  'bbc.co.uk',
  'bbc.com',
  'bloomberg.com',
  'businessinsider.com',
  'cnbc.com',
  'cnet.com',
  'computerworld.com',
  'creativebloq.com',
  'digi.no',
  'digitaltrends.com',
  'e24.no',
  'engadget.com',
  'entrepreneur.com',
  'fastcompany.com',
  'forbes.com',
  'ft.com',
  'heise.de',
  'howtogeek.com',
  'inc.com',
  'infoq.com',
  'infoworld.com',
  'kode24.no',
  'lifehacker.com',
  'makeuseof.com',
  'mashable.com',
  'nytimes.com',
  'pcmag.com',
  'pcworld.com',
  'reuters.com',
  'searchenginejournal.com',
  'searchengineland.com',
  'shifter.no',
  'smashingmagazine.com',
  'techcrunch.com',
  'techradar.com',
  'techrepublic.com',
  'tek.no',
  'theguardian.com',
  'thenextweb.com',
  'theregister.com',
  'theverge.com',
  'tomsguide.com',
  'venturebeat.com',
  'washingtonpost.com',
  'wired.com',
  'wsj.com',
  'zapier.com',
  'zdnet.com',
])

const REFERENCE = new Set([
  'archive.org',
  'arxiv.org',
  'britannica.com',
  'ietf.org',
  'mozilla.org',
  'readthedocs.io',
  'schema.org',
  'w3.org',
  'w3schools.com',
  'wikidata.org',
  'wikipedia.org',
])
const DOCS_HOST = /^(docs?|developers?|dev|api|help|support|learn)\./

export interface SourceContext {
  /** Host of the verified site */
  ownHost: string
  competitors: { label: string; domain: string | null }[]
}

export function classifySource(host: string, context: SourceContext): { type: SourceType; competitor: string | null } {
  if (host === context.ownHost || hostMatchesDomain(host, context.ownHost)) return { type: 'own', competitor: null }
  const competitor = context.competitors.find((item) => hostMatchesDomain(host, item.domain))
  if (competitor) return { type: 'competitor', competitor: competitor.label }
  const domain = getDomain(host) ?? host
  const type = UGC.has(domain)
    ? 'ugc'
    : EDITORIAL.has(domain)
      ? 'editorial'
      : REFERENCE.has(domain) || DOCS_HOST.test(host)
        ? 'reference'
        : 'other'
  return { type, competitor: null }
}
