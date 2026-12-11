import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CRITTER_FINISHES,
  critterAvatarUrl,
  critterDataUrl,
  critterSvg,
  isCritterSeed,
  parseCritterAvatarUrl,
  randomCritterSeed,
} from '../lib/critter-avatar'
import { defaultCritterSeed } from '../server/services/user-avatar'

describe('critter avatars', () => {
  it('draws the same critter for the same seed and finish', () => {
    for (const finish of CRITTER_FINISHES) expect(critterSvg('abcd1234', finish)).toBe(critterSvg('abcd1234', finish))
    expect(critterSvg('abcd1234')).not.toBe(critterSvg('abcd1235'))
    expect(critterSvg('abcd1234', 'flat')).not.toBe(critterSvg('abcd1234', 'clay'))
    expect(critterSvg('abcd1234', 'clay')).not.toBe(critterSvg('abcd1234', 'vinyl'))
  })

  it('draws the same creature in every finish', () => {
    // Spots, the mouth and the eye whites' positions and sizes do not depend on the finish's paint.
    const features = (svg: string) =>
      [
        ...svg.matchAll(
          /<circle cx="[\d.]+" cy="[\d.]+" r="\d" fill="#[0-9a-f]{6}" opacity=".7"\/>|<path d="M4[2-5] [^"]+"|<circle cx="[\d.]+" cy="[\d.]+" r="(?:7\.5|7|11)"/g
        ),
      ].map((m) => m[0])
    for (let i = 0; i < 200; i++) {
      const seed = randomCritterSeed()
      const flat = features(critterSvg(seed, 'flat'))
      expect(features(critterSvg(seed, 'clay'))).toEqual(flat)
      expect(features(critterSvg(seed, 'vinyl'))).toEqual(flat)
    }
  })

  it('always draws a well-formed picture', () => {
    for (let i = 0; i < 300; i++) {
      const seed = randomCritterSeed()
      expect(isCritterSeed(seed)).toBe(true)
      for (const finish of CRITTER_FINISHES) {
        const svg = critterSvg(seed, finish)
        expect(svg.startsWith('<svg ')).toBe(true)
        expect(svg.endsWith('</svg>')).toBe(true)
        expect(svg).not.toMatch(/NaN|undefined|Infinity/)
        expect(svg).not.toMatch(/<script|href|on[a-z]+=/i)
      }
    }
  })

  it('round-trips the image URL and rejects anything else', () => {
    const url = critterAvatarUrl('k3x9q2', 'vinyl')
    expect(url).toBe('/api/avatars/critter/vinyl/k3x9q2.svg')
    expect(parseCritterAvatarUrl(url)).toEqual({ seed: 'k3x9q2', finish: 'vinyl' })
    expect(parseCritterAvatarUrl('/api/avatars/critter/gold/k3x9q2.svg')).toBeNull()
    expect(parseCritterAvatarUrl('/api/avatars/critter/flat/K3X9Q2.svg')).toBeNull()
    expect(parseCritterAvatarUrl('https://avatars.githubusercontent.com/u/1')).toBeNull()
    expect(parseCritterAvatarUrl(null)).toBeNull()
    expect(critterDataUrl('k3x9q2').startsWith('data:image/svg+xml;charset=utf-8,%3Csvg')).toBe(true)
  })

  it('matches the default seed the backfill computes in SQL', () => {
    const id = 'user_123'
    const sqlSeed = createHash('md5').update(`critter:${id}`).digest('hex').slice(0, 10)
    expect(defaultCritterSeed(id)).toBe(sqlSeed)
    expect(isCritterSeed(defaultCritterSeed(id))).toBe(true)
  })
})
