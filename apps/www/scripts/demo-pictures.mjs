// The gallery pictures of the twenty demos: a screenshot of the top of each demo's real home page, 640 x 400 webp, in
// public/demo-pictures/. Run it again whenever a demo changes:
//   pnpm --filter @platform/www run dev                      (in another terminal)
//   node apps/www/scripts/demo-pictures.mjs http://127.0.0.1:3200
// Needs a Playwright with Chromium: PLAYWRIGHT_MODULE says where it is installed when `playwright` cannot be found.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
const origin = process.argv[2] ?? 'http://127.0.0.1:3200'
const OUT = join(dirname(fileURLToPath(import.meta.url)), '../public/demo-pictures')
const MAX_EACH = 150_000
const MAX_ALL = 1_500_000

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch()
try {
  // still pictures: without motion every section stands where it ends up
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  const shrink = await browser.newPage()
  let total = 0
  for (let n = 1; n <= 20; n++) {
    const address = `${origin}/templates/demo${n}/site`
    const answer = await page.goto(address, { waitUntil: 'networkidle' })
    if (!answer?.ok()) throw new Error(`${address} answered ${answer?.status()}`)
    // the card says "Sample" itself
    await page.evaluate(() => document.querySelector('[data-demo-sample]')?.remove())
    await page.evaluate(() => document.fonts.ready)
    const shot = (await page.screenshot({ type: 'png' })).toString('base64')
    const webp = await shrink.evaluate(async (png) => {
      const image = new Image()
      image.src = `data:image/png;base64,${png}`
      await image.decode()
      const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 400 })
      const context = canvas.getContext('2d')
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/webp', 0.72).split(',')[1]
    }, shot)
    const bytes = Buffer.from(webp, 'base64')
    if (bytes.length >= MAX_EACH) throw new Error(`demo${n}: ${bytes.length} bytes is too large`)
    total += bytes.length
    writeFileSync(join(OUT, `demo${n}.webp`), bytes)
    console.log(`demo${n}.webp ${bytes.length} bytes`)
  }
  console.log(`all twenty: ${total} bytes`)
  if (total >= MAX_ALL) throw new Error('the gallery is too heavy')
} finally {
  await browser.close()
}
