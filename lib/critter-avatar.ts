/**
 * Critter avatars: a small creature drawn from a seed. The same seed and finish always draw the same SVG, on the
 * server (`/api/avatars/critter/<finish>/<seed>.svg`, the `user.image` of everyone without a photo) and in the browser
 * (the picker in Settings → Profile). The three finishes share one random stream, so a seed is the same creature in
 * Flat, Clay and Vinyl. Changing the drawing changes everyone's avatar: keep it stable.
 */

export const CRITTER_FINISHES = ['flat', 'clay', 'vinyl'] as const
export type CritterFinish = (typeof CRITTER_FINISHES)[number]
export const CRITTER_FINISH_LABELS: Record<CritterFinish, string> = { flat: 'Flat', clay: 'Clay', vinyl: 'Vinyl' }

const SEED_PATTERN = /^[a-z0-9]{4,24}$/
const URL_PATTERN = /^\/api\/avatars\/critter\/(flat|clay|vinyl)\/([a-z0-9]{4,24})\.svg$/

export function isCritterSeed(value: unknown): value is string {
  return typeof value === 'string' && SEED_PATTERN.test(value)
}

export function isCritterFinish(value: unknown): value is CritterFinish {
  return typeof value === 'string' && (CRITTER_FINISHES as readonly string[]).includes(value)
}

/** The image URL stored as `user.image` (relative: it works on the app host, subdomains and custom domains). */
export function critterAvatarUrl(seed: string, finish: CritterFinish = 'flat') {
  return `/api/avatars/critter/${finish}/${seed}.svg`
}

/** The seed and finish of a critter image URL, or null for anything else (an upload, GitHub, none). */
export function parseCritterAvatarUrl(
  image: string | null | undefined
): { seed: string; finish: CritterFinish } | null {
  const match = typeof image === 'string' ? URL_PATTERN.exec(image) : null
  return match ? { finish: match[1] as CritterFinish, seed: match[2]! } : null
}

/** A new random seed (10 base-36 characters). */
export function randomCritterSeed() {
  const bytes = new Uint8Array(10)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('')
}

/** The SVG as a `data:` URL, for previews that should not wait for the server. */
export function critterDataUrl(seed: string, finish: CritterFinish = 'flat') {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(critterSvg(seed, finish))}`
}

// ---------- seeded randomness ----------

function hash(str: string) {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h1 ^ h2) >>> 0
}

type Rng = ReturnType<typeof makeRng>

function makeRng(seed: string) {
  let a = hash(seed)
  const f = () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    f,
    int: (lo: number, hi: number) => lo + Math.floor(f() * (hi - lo + 1)),
    num: (lo: number, hi: number) => lo + f() * (hi - lo),
    pick: <T>(arr: readonly T[]): T => arr[Math.floor(f() * arr.length)]!,
    chance: (p: number) => f() < p,
    shuffle: <T>(arr: readonly T[]): T[] => {
      const out = arr.slice()
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(f() * (i + 1))
        const t = out[i]!
        out[i] = out[j]!
        out[j] = t
      }
      return out
    },
  }
}

// ---------- colour ----------

const PALETTES = [
  ['#ff6b6b', '#ffd93d', '#6bcb77', '#4d96ff', '#2b2d42'],
  ['#f72585', '#7209b7', '#3a0ca3', '#4cc9f0', '#ffbe0b'],
  ['#264653', '#2a9d8f', '#e9c46a', '#f4a261', '#e76f51'],
  ['#0b132b', '#3a506b', '#5bc0be', '#c6f1e7', '#ff7f50'],
  ['#ffb4a2', '#e5989b', '#b5838d', '#6d6875', '#ffe8d6'],
  ['#1b998b', '#ed217c', '#2d3047', '#fffd82', '#ff9b71'],
  ['#003049', '#d62828', '#f77f00', '#fcbf49', '#eae2b7'],
  ['#8338ec', '#3a86ff', '#ff006e', '#fb5607', '#ffbe0b'],
  ['#06d6a0', '#118ab2', '#073b4c', '#ffd166', '#ef476f'],
  ['#22223b', '#4a4e69', '#9a8c98', '#c9ada7', '#f2e9e4'],
  ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#6a4c93'],
  ['#10002b', '#5a189a', '#9d4edd', '#e0aaff', '#ff9e00'],
] as const

const INK = '#1b1b26'

function lum(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
}

function mix(hex: string, target: string, amt: number) {
  const a = parseInt(hex.slice(1), 16)
  const b = parseInt(target.slice(1), 16)
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - amt) + ((b >> s) & 255) * amt)
  return '#' + ((1 << 24) + (ch(16) << 16) + (ch(8) << 8) + ch(0)).toString(16).slice(1)
}
const lighten = (hex: string, amt: number) => mix(hex, '#ffffff', amt)
const darken = (hex: string, amt: number) => mix(hex, '#000000', amt)
const f1 = (n: number) => Math.round(n * 10) / 10

/** A smooth closed blob through n jittered points (Catmull-Rom to Bézier). */
function blobPath(R: Rng, cx: number, cy: number, r: number, n: number, jitter: number) {
  const pts: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2
    const rr = r * (1 + R.num(-jitter, jitter))
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr])
  }
  let d = `M${f1(pts[0]![0])} ${f1(pts[0]![1])}`
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n]!
    const p1 = pts[i]!
    const p2 = pts[(i + 1) % n]!
    const p3 = pts[(i + 2) % n]!
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    d += `C${f1(c1[0]!)} ${f1(c1[1]!)} ${f1(c2[0]!)} ${f1(c2[1]!)} ${f1(p2[0])} ${f1(p2[1])}`
  }
  return d + 'Z'
}

// ---------- the critter ----------

/** The critter for this seed and finish as a standalone 100×100 SVG, clipped to a circle. */
export function critterSvg(seed: string, finish: CritterFinish = 'flat') {
  const R = makeRng(`critter:${seed}`)
  const pal = R.shuffle(PALETTES[Math.floor(R.f() * PALETTES.length)]!)
  const { defs, body } = drawCritter(R, pal, finish, 1 + (hash(`grain:${seed}`) % 99))
  return (
    '<svg viewBox="0 0 100 100" width="256" height="256" xmlns="http://www.w3.org/2000/svg">' +
    `<defs><clipPath id="c"><circle cx="50" cy="50" r="50"/></clipPath>${defs}</defs>` +
    `<g clip-path="url(#c)">${body}</g></svg>`
  )
}

/** `grain` is the clay noise seed: taken outside `R`, so every finish draws the same random stream (same creature). */
function drawCritter(R: Rng, pal: string[], finish: CritterFinish, grain: number) {
  const solid = finish === 'flat'
  const bg = pal[0]!
  const skin = pal[1]!
  const acc = pal[2]!
  const ink = lum(skin) < 0.18 ? '#fff6ea' : INK
  let defs = ''
  // The 3D finishes paint each colour with a lit gradient (light from the top left).
  const grads: Record<string, string> = {}
  const paint = (color: string) => {
    if (solid) return color
    if (!grads[color]) {
      const gid = `g${Object.keys(grads).length}`
      grads[color] = gid
      const vinyl = finish === 'vinyl'
      defs +=
        `<radialGradient id="${gid}" cx=".34" cy=".28" r="${vinyl ? '.85' : '.95'}">` +
        `<stop offset="0" stop-color="${lighten(color, vinyl ? 0.5 : 0.28)}"/>` +
        `<stop offset="${vinyl ? '.42' : '.55'}" stop-color="${color}"/>` +
        `<stop offset="1" stop-color="${darken(color, vinyl ? 0.42 : 0.3)}"/></radialGradient>`
    }
    return `url(#${grads[color]})`
  }
  const cy = R.int(58, 64)
  const w = R.int(30, 36)
  const shape = R.pick(['round', 'squircle', 'blob', 'tall', 'blob'] as const)
  const top = R.pick(['none', 'none', 'round', 'pointy', 'antenna', 'sprout', 'horns'] as const)
  const hat = top === 'none' ? R.pick(['none', 'none', 'party', 'beanie', 'crown', 'bow', 'flower'] as const) : 'none'
  let s: string
  if (solid) s = `<rect width="100" height="100" fill="${bg}"/>`
  else {
    defs += `<radialGradient id="bg" cx=".5" cy=".42" r=".75"><stop offset="0" stop-color="${lighten(bg, 0.18)}"/><stop offset="1" stop-color="${darken(bg, 0.22)}"/></radialGradient>`
    defs += '<filter id="sh" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.6"/></filter>'
    s = '<rect width="100" height="100" fill="url(#bg)"/>'
  }
  const headTop = shape === 'tall' ? cy + 6 - w * 1.16 : shape === 'blob' ? cy + 2 - w : cy - w
  const headBottom = shape === 'tall' ? cy + 6 + w * 1.16 : shape === 'squircle' ? cy + w + 20 : cy + 2 + w
  if (!solid && headBottom < 104) {
    s += `<ellipse cx="52" cy="${f1(Math.min(headBottom, 97))}" rx="${f1(w * 0.85)}" ry="5" fill="#000" opacity=".3" filter="url(#sh)"/>`
  }
  // Ears and such, behind the head.
  if (top === 'round') {
    for (const k of [-1, 1]) {
      s += `<circle cx="${f1(50 + k * w * 0.62)}" cy="${f1(headTop + 6)}" r="${f1(w * 0.34)}" fill="${paint(skin)}"/>`
      s += `<circle cx="${f1(50 + k * w * 0.62)}" cy="${f1(headTop + 6)}" r="${f1(w * 0.17)}" fill="${paint(acc)}"/>`
    }
  } else if (top === 'pointy') {
    for (const k of [-1, 1]) {
      const x = 50 + k * w * 0.5
      s += `<path d="M${f1(x - 9)} ${f1(headTop + 12)} L${f1(x + k * 4)} ${f1(headTop - 12)} L${f1(x + 9)} ${f1(headTop + 12)}Z" fill="${paint(skin)}" stroke="${solid ? skin : darken(skin, 0.1)}" stroke-width="4" stroke-linejoin="round"/>`
    }
  } else if (top === 'antenna') {
    for (const k of [-1, 1]) {
      const x2 = 50 + k * R.int(8, 14)
      const y2 = headTop - R.int(10, 15)
      s += `<path d="M${50 + k * 6} ${f1(headTop + 4)} Q${f1(50 + k * 4)} ${f1(y2 + 2)} ${x2} ${y2}" stroke="${solid ? skin : darken(skin, 0.12)}" stroke-width="3" fill="none" stroke-linecap="round"/>`
      s += `<circle cx="${x2}" cy="${y2}" r="4.5" fill="${paint(acc)}"/>`
    }
  } else if (top === 'sprout') {
    s += `<path d="M50 ${f1(headTop + 4)} Q49 ${f1(headTop - 6)} 52 ${f1(headTop - 10)}" stroke="${acc}" stroke-width="3" fill="none" stroke-linecap="round"/>`
    s += `<ellipse cx="58" cy="${f1(headTop - 12)}" rx="8" ry="4.5" transform="rotate(-25 58 ${f1(headTop - 12)})" fill="${paint(acc)}"/>`
    s += `<ellipse cx="44" cy="${f1(headTop - 9)}" rx="6" ry="3.5" transform="rotate(25 44 ${f1(headTop - 9)})" fill="${paint(acc)}"/>`
  } else if (top === 'horns') {
    for (const k of [-1, 1]) {
      const x = 50 + k * w * 0.45
      s += `<path d="M${f1(x - 5)} ${f1(headTop + 8)} Q${f1(x + k * 10)} ${f1(headTop - 2)} ${f1(x + k * 8)} ${f1(headTop - 14)} Q${f1(x + k * 2)} ${f1(headTop)} ${f1(x + 5)} ${f1(headTop + 8)}Z" fill="${paint(acc)}"/>`
    }
  }
  // The head.
  const headFill = paint(skin)
  let head: string
  if (shape === 'round') head = `<circle cx="50" cy="${cy}" r="${w}" fill="${headFill}"/>`
  else if (shape === 'squircle')
    head = `<rect x="${50 - w}" y="${cy - w}" width="${2 * w}" height="${2 * w + 20}" rx="${f1(w * 0.7)}" fill="${headFill}"/>`
  else if (shape === 'tall')
    head = `<ellipse cx="50" cy="${cy + 6}" rx="${f1(w * 0.86)}" ry="${f1(w * 1.16)}" fill="${headFill}"/>`
  else head = `<path d="${blobPath(R, 50, cy + 2, w, 7, 0.1)}" fill="${headFill}"/>`
  if (finish === 'clay') {
    // A fine grain, like fingerprinted modelling clay.
    defs += `<filter id="cl" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2" seed="${grain}" result="n"/><feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .16 0" result="d"/><feComposite in="d" in2="SourceGraphic" operator="in" result="g"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="g"/></feMerge></filter>`
    head = `<g filter="url(#cl)">${head}</g>`
  }
  s += head
  if (finish === 'vinyl') {
    const hx = f1(50 - w * 0.38)
    const hy = f1(headTop + w * 0.32)
    s += `<ellipse cx="${hx}" cy="${hy}" rx="${f1(w * 0.3)}" ry="${f1(w * 0.16)}" transform="rotate(-28 ${hx} ${hy})" fill="#fff" opacity=".55"/>`
    s += `<circle cx="${f1(50 - w * 0.62)}" cy="${f1(headTop + w * 0.62)}" r="2" fill="#fff" opacity=".7"/>`
  }
  // Spots.
  if (R.chance(0.3)) {
    for (let i = 0; i < 3; i++) {
      s += `<circle cx="${R.int(28, 72)}" cy="${R.int(cy + 16, cy + 26)}" r="${R.int(2, 4)}" fill="${acc}" opacity=".7"/>`
    }
  }
  // Hats sit on the head.
  const tilt = R.int(-12, 12)
  if (hat === 'party') {
    const tipX = 50 + R.int(-4, 4)
    s += `<g transform="rotate(${tilt} 50 ${f1(headTop + 4)})"><path d="M39 ${f1(headTop + 5)} L${tipX} ${f1(headTop - 20)} L61 ${f1(headTop + 5)}Z" fill="${paint(acc)}"/>`
    s += `<path d="M42 ${f1(headTop - 1)} L58 ${f1(headTop + 1)} M45.5 ${f1(headTop - 8)} L55 ${f1(headTop - 6.5)}" stroke="#fff" stroke-width="2" opacity=".7"/>`
    s += `<circle cx="${tipX}" cy="${f1(headTop - 21)}" r="3.6" fill="${paint(pal[3]!)}"/></g>`
  } else if (hat === 'beanie') {
    const y = headTop + w * 0.42
    const half = w * 0.86
    s += `<g transform="rotate(${Math.round(tilt / 2)} 50 ${f1(y)})"><path d="M${f1(50 - half)} ${f1(y)} Q50 ${f1(headTop - w * 0.75)} ${f1(50 + half)} ${f1(y)}Z" fill="${paint(acc)}"/>`
    s += `<rect x="${f1(50 - half - 1)}" y="${f1(y - 3)}" width="${f1(2 * half + 2)}" height="7" rx="3.5" fill="${paint(pal[3]!)}"/>`
    s += `<circle cx="50" cy="${f1(headTop - w * 0.2)}" r="5" fill="${paint(pal[3]!)}"/></g>`
  } else if (hat === 'crown') {
    const y = headTop + 3
    const gold = '#ffcc33'
    s += `<g transform="rotate(${tilt} 50 ${f1(y)})"><path d="M38 ${f1(y)} L38 ${f1(y - 12)} L44 ${f1(y - 6)} L50 ${f1(y - 15)} L56 ${f1(y - 6)} L62 ${f1(y - 12)} L62 ${f1(y)}Z" fill="${paint(gold)}" stroke="${darken(gold, 0.25)}" stroke-width="1" stroke-linejoin="round"/>`
    s += `<circle cx="50" cy="${f1(y - 4)}" r="2.2" fill="#e63973"/><circle cx="43" cy="${f1(y - 3.5)}" r="1.6" fill="#3fa7ff"/><circle cx="57" cy="${f1(y - 3.5)}" r="1.6" fill="#3fa7ff"/></g>`
  } else if (hat === 'bow') {
    const x = 50 + w * 0.48
    const y = headTop + 6
    const pink = '#ff5d8f'
    s += `<g transform="rotate(${tilt + 15} ${f1(x)} ${f1(y)})"><path d="M${f1(x)} ${f1(y)} L${f1(x - 11)} ${f1(y - 7)} L${f1(x - 11)} ${f1(y + 7)}Z M${f1(x)} ${f1(y)} L${f1(x + 11)} ${f1(y - 7)} L${f1(x + 11)} ${f1(y + 7)}Z" fill="${paint(pink)}" stroke="${paint(pink)}" stroke-width="3" stroke-linejoin="round"/><circle cx="${f1(x)}" cy="${f1(y)}" r="3.6" fill="${darken(pink, 0.15)}"/></g>`
  } else if (hat === 'flower') {
    const x = 50 - w * 0.5
    const y = headTop + 7
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + tilt / 20
      s += `<circle cx="${f1(x + Math.cos(a) * 5)}" cy="${f1(y + Math.sin(a) * 5)}" r="4" fill="${paint('#ffffff')}"/>`
    }
    s += `<circle cx="${f1(x)}" cy="${f1(y)}" r="3.4" fill="${paint('#ffc93c')}"/>`
  }
  // The face.
  const ey = cy - w * 0.12
  const dx = w * 0.36
  const eyes = R.pick(['dots', 'big', 'big', 'sleepy', 'happy', 'cyclops', 'wink', 'shades'] as const)
  const lx = R.num(-2, 2)
  const ly = R.num(-1.5, 1.5)
  const bigEye = (x: number, r: number) => {
    const white = solid ? '#fff' : paint('#f4f6ff')
    return (
      `<circle cx="${f1(x)}" cy="${f1(ey)}" r="${r}" fill="${white}"/>` +
      `<circle cx="${f1(x + lx)}" cy="${f1(ey + ly)}" r="${f1(r * 0.5)}" fill="${INK}"/>` +
      `<circle cx="${f1(x + lx + r * 0.2)}" cy="${f1(ey + ly - r * 0.2)}" r="${f1(r * (solid ? 0.15 : 0.2))}" fill="#fff"/>`
    )
  }
  const dotEye = (x: number) =>
    `<circle cx="${f1(x)}" cy="${f1(ey)}" r="3.6" fill="${ink}"/>` +
    (solid ? '' : `<circle cx="${f1(x + 1.1)}" cy="${f1(ey - 1.2)}" r="1.1" fill="#fff" opacity=".9"/>`)
  const arc = (x: number, up: boolean) =>
    up
      ? `<path d="M${f1(x - 5)} ${f1(ey + 2)} Q${f1(x)} ${f1(ey - 5)} ${f1(x + 5)} ${f1(ey + 2)}" stroke="${ink}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`
      : `<path d="M${f1(x - 5)} ${f1(ey - 1)} Q${f1(x)} ${f1(ey + 5)} ${f1(x + 5)} ${f1(ey - 1)}" stroke="${ink}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`
  if (eyes === 'dots') s += dotEye(50 - dx) + dotEye(50 + dx)
  else if (eyes === 'big') s += bigEye(50 - dx, 7.5) + bigEye(50 + dx, 7.5)
  else if (eyes === 'sleepy') s += arc(50 - dx, false) + arc(50 + dx, false)
  else if (eyes === 'happy') s += arc(50 - dx, true) + arc(50 + dx, true)
  else if (eyes === 'cyclops') s += bigEye(50, 11)
  else if (eyes === 'wink') s += bigEye(50 - dx, 7) + arc(50 + dx, true)
  else {
    s += `<rect x="${f1(50 - dx - 9)}" y="${f1(ey - 5)}" width="17" height="10" rx="4" fill="${INK}"/><rect x="${f1(50 + dx - 8)}" y="${f1(ey - 5)}" width="17" height="10" rx="4" fill="${INK}"/><rect x="48" y="${f1(ey - 2)}" width="4" height="2.5" fill="${INK}"/><path d="M${f1(50 - dx - 6)} ${f1(ey - 2)} l4 0 M${f1(50 + dx - 5)} ${f1(ey - 2)} l4 0" stroke="#fff" stroke-width="1.5" opacity=".6"/>`
  }
  // Cheeks.
  if (eyes !== 'shades' && R.chance(0.55)) {
    s += `<circle cx="${f1(50 - dx - 4)}" cy="${f1(ey + 9)}" r="4.5" fill="#ff7aa2" opacity=".5"/><circle cx="${f1(50 + dx + 4)}" cy="${f1(ey + 9)}" r="4.5" fill="#ff7aa2" opacity=".5"/>`
  }
  // The mouth.
  const my = ey + w * 0.42
  const mouth = R.pick(['smile', 'smile', 'open', 'tongue', 'teeth', 'o', 'flat', 'cat'] as const)
  if (mouth === 'smile')
    s += `<path d="M43 ${f1(my)} Q50 ${f1(my + 7)} 57 ${f1(my)}" stroke="${ink}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`
  else if (mouth === 'open' || mouth === 'tongue' || mouth === 'teeth') {
    s += `<path d="M42 ${f1(my)} Q50 ${f1(my + 13)} 58 ${f1(my)}Z" fill="${INK}"/>`
    if (mouth === 'tongue') s += `<ellipse cx="50" cy="${f1(my + 5.5)}" rx="4" ry="2.6" fill="#ff6f91"/>`
    if (mouth === 'teeth') s += `<rect x="46" y="${f1(my)}" width="8" height="3.2" rx="1" fill="#fff"/>`
  } else if (mouth === 'o') s += `<ellipse cx="50" cy="${f1(my + 2)}" rx="3.4" ry="4.4" fill="${ink}"/>`
  else if (mouth === 'flat')
    s += `<path d="M45 ${f1(my + 2)} H55" stroke="${ink}" stroke-width="2.6" stroke-linecap="round"/>`
  else
    s += `<path d="M43 ${f1(my)} Q46.5 ${f1(my + 5)} 50 ${f1(my)} Q53.5 ${f1(my + 5)} 57 ${f1(my)}" stroke="${ink}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`
  return { defs, body: s }
}
