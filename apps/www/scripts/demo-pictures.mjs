// The gallery pictures of the twenty demos: a screenshot of the top of each demo's real home page, 640 x 400 webp, in
// public/demo-pictures/, and in scripts/demo-pictures.json what each one was taken of. A test compares the two. Run it again whenever a demo, a theme or how a section is drawn changes; it needs no server:
//   node apps/www/scripts/demo-pictures.mjs
// Needs Node 22.18 or later (it loads the TypeScript the site serves the demos with) and a Playwright with Chromium:
// PLAYWRIGHT_MODULE says where it is installed when `playwright` cannot be found.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
const WWW = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(WWW, 'public/demo-pictures')
// the starter photos are looked for from the app's folder, as when it serves
process.chdir(WWW)
const { demoSiteFile } = await import('../src/server/demo-site.ts')
const MAX_EACH = 150_000
const MAX_ALL = 1_500_000

const sha256 = (...parts) => {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest('hex')
}
/** The home page as it is served, then every style sheet it links to: what a picture of it shows */
function pageOf(id) {
  const html = String(demoSiteFile(id, []).body)
  const sheets = [...html.matchAll(/<link\b[^>]*\srel="stylesheet"[^>]*>/g)].map(([link]) => {
    const href = /\shref="([^"]*)"/.exec(link)?.[1] ?? ''
    const sheet = demoSiteFile(id, href.replace(`/templates/${id}/site/`, '').split('/'))
    if (!sheet) throw new Error(`${id} links to ${href}, which is not there`)
    return sheet.body
  })
  return sha256(html, ...sheets)
}
const record = {}

mkdirSync(OUT, { recursive: true })
// the same files the route answers with
const server = createServer((request, response) => {
  const [, , slug, , ...rest] = new URL(request.url ?? '/', 'http://localhost').pathname.split('/')
  const file = demoSiteFile(slug, rest.filter(Boolean))
  response.writeHead(file ? 200 : 404, { 'content-type': file?.type ?? 'text/plain' })
  response.end(file?.body ?? 'Not found')
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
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
    // the card says "Sample" itself; a chat button that floats over the page would cover a photo in so small a picture
    await page.evaluate(() => {
      for (const extra of document.querySelectorAll('[data-demo-sample], .chat-launcher-floating, .buyer-chat-fab')) extra.remove()
    })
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
    record[`demo${n}`] = { page: pageOf(`demo${n}`), picture: sha256(bytes) }
    console.log(`demo${n}.webp ${bytes.length} bytes`)
  }
  console.log(`all twenty: ${total} bytes`)
  if (total >= MAX_ALL) throw new Error('the gallery is too heavy')
  writeFileSync(join(WWW, 'scripts/demo-pictures.json'), `${JSON.stringify(record, null, 2)}\n`)
} finally {
  await browser.close()
  server.close()
}
