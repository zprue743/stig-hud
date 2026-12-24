/**
 * Writes the favicon set in public/ from the ASTRA mark. Run `pnpm icons` after changing the mark.
 * It needs the Chromium that Playwright uses. The colors match the dark theme's accent and ground:
 * browser and home screen icons are files, so they cannot read the theme tokens.
 */
import { writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { LETTER, STAR, TILE } from '../app/utils/mark.ts'

const ACCENT = '#6fe3c4'
const INK = '#07080b'
const out = (name: string) => new URL(`../public/${name}`, import.meta.url)

const svg = (background: string, scale = 1) => {
  const letter = `<path fill="${INK}" fill-rule="evenodd" d="${LETTER}${STAR}"/>`
  const offset = 32 - 32 * scale
  const placed = scale === 1 ? letter : `<g transform="translate(${offset} ${offset}) scale(${scale})">${letter}</g>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="${ACCENT}" d="${background}"/>${placed}</svg>\n`
}
const rounded = svg(TILE)
// The system cuts these to its own shape, so the color runs to the edge and the letter stays inside the safe area.
const SQUARE = 'M0 0H64V64H0Z'
const apple = svg(SQUARE, 0.84)
const maskable = svg(SQUARE, 0.7)

const browser = await chromium.launch()
const page = await browser.newPage()
async function png(source: string, size: number): Promise<Buffer> {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${source}`)
  return page.screenshot({ omitBackground: true })
}

/** An .ico file is a directory of images; every current browser reads PNG entries. */
function ico(images: { size: number; data: Buffer }[]): Buffer {
  const head = Buffer.alloc(6 + 16 * images.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  let offset = head.length
  images.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i
    head.writeUInt8(size, at)
    head.writeUInt8(size, at + 1)
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(data.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += data.length
  })
  return Buffer.concat([head, ...images.map((i) => i.data)])
}

writeFileSync(out('favicon.svg'), rounded)
const small = []
for (const size of [16, 32, 48]) small.push({ size, data: await png(rounded, size) })
writeFileSync(out('favicon.ico'), ico(small))
writeFileSync(out('apple-touch-icon.png'), await png(apple, 180))
writeFileSync(out('icon-192.png'), await png(rounded, 192))
writeFileSync(out('icon-512.png'), await png(rounded, 512))
writeFileSync(out('icon-maskable-512.png'), await png(maskable, 512))
await browser.close()
