// Regenerates the PWA icons in public/icons from public/veerify.svg: node scripts/generate-pwa-icons.mjs
import sharp from 'sharp'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const svg = await readFile(new URL('../public/veerify.svg', import.meta.url))
const out = (name) => fileURLToPath(new URL(`../public/icons/${name}`, import.meta.url))
const background = { r: 255, g: 255, b: 255, alpha: 1 }

async function icon(name, size, logoRatio, bg) {
  const logo = await sharp(svg, { density: 1200 })
    .resize(Math.round(size * logoRatio), Math.round(size * logoRatio), {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer()
  await sharp({ create: { width: size, height: size, channels: 4, background: bg } })
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toFile(out(name))
}

await icon('icon-192.png', 192, 0.72, background)
await icon('icon-512.png', 512, 0.72, background)
// Maskable icons are cropped to a circle/squircle: keep the logo inside the 80% safe zone.
await icon('icon-maskable-512.png', 512, 0.55, background)
await icon('apple-touch-icon.png', 180, 0.7, background)

// Android draws the badge as a white silhouette from the alpha channel only.
const silhouette = svg.toString().replace(/fill="url\(#[^)]+\)"/g, 'fill="#fff"')
await sharp(Buffer.from(silhouette), { density: 1200 })
  .resize(72, 72, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .extend({ top: 12, bottom: 12, left: 12, right: 12, background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toFile(out('badge-96.png'))
