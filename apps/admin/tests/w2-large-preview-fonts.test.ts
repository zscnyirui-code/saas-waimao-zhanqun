// The fonts inside a preview answer. The style sheets of the site name font files, and the preview carries those inside, since
// its frame can fetch nothing. Words of the merchant that look like such an address are words: they stay as they were typed,
// and no font is written in their place. Also: finding the next photos to read stays quick on a page with very many of them.
import { buildT01LightingCompileInput } from '@platform/renderer/builtin-template-t01'
import { createStaticSiteRenderer } from '@platform/renderer/index'
import type { PageData } from '@platform/sitespec'
import { afterEach, describe, expect, it } from 'vitest'
import { selfContained, selfContainedWithPhotos } from '@/server/editor-saved-preview'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget, type StorefrontPublishTarget } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'

const MB = 1024 * 1024
const NAME = 'noto-sans-latin-ext-wght-normal.6d5a79315528.woff2'
type File = { content: string | Uint8Array; contentType: string }
type Files = Record<string, File>

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

/** Every way a style sheet may write the address of a font of the site */
const forms = (name: string) => ['', '/assets/'].flatMap((where) => ['', '"', "'"].map((quote) => `url(${quote}${where}fonts/${name}${quote})`))

// ---------------------------------------------------------------- a page written by hand

/** small enough that a font in place of every word fails the test and does not fill the memory */
const FONT_BYTES = new Uint8Array(20_000).fill(7)
const SITE: Files = {
  'assets/site.1.css': { content: `@font-face{font-family:'Noto Sans';src:url(fonts/${NAME}) format('woff2')}`, contentType: 'text/css' },
  [`assets/fonts/${NAME}`]: { content: FONT_BYTES, contentType: 'font/woff2' },
}
const from = (files: Files) => (path: string) => files[path]
const SHEET = '<link rel="stylesheet" href="/assets/site.1.css">'
const INSIDE = `<style>@font-face{font-family:'Noto Sans';src:url(data:font/woff2;base64,${base64(FONT_BYTES)}) format('woff2')}</style>`

/** the places of a page that words of a merchant reach, each as the renderer escapes them */
const PLACES: Record<string, (words: string) => { head?: string; body?: string }> = {
  'rich text': (words) => ({ body: `<div class="block-rich-text"><p>${esc(words)}</p></div>` }),
  'a heading': (words) => ({ body: `<h2>${esc(words)}</h2>` }),
  'an alt text': (words) => ({ body: `<img src="/media/gone.webp" alt="${esc(words)}" width="4" height="3">` }),
  'the page title': (words) => ({ head: `<title>${esc(words)}</title><meta property="og:title" content="${esc(words)}">` }),
  'a link': (words) => ({ body: `<a href="https://buyer.example/?q=${esc(words)}">more</a>` }),
  'the data for search engines': (words) => ({
    body: `<script type="application/ld+json">${JSON.stringify({ name: words }).replace(/</g, '\\u003c')}</script>`,
  }),
}
const handPage = (sheet: string, { head = '', body = '' }: { head?: string; body?: string }) =>
  `<!doctype html><html><head>${head}${sheet}</head><body><main>${body}</main></body></html>`

/** Long texts are compared without printing them */
function expectSame(found: string, wanted: string): void {
  let at = 0
  while (at < wanted.length && found[at] === wanted[at]) at++
  const around = (text: string) => text.slice(Math.max(0, at - 60), at + 100)
  expect(around(found)).toBe(around(wanted))
  expect(found.length).toBe(wanted.length)
  expect(found === wanted).toBe(true)
}

describe.each(Object.keys(PLACES))('words like the address of a font in %s', (place) => {
  const at = PLACES[place] as (words: string) => { head?: string; body?: string }

  it.each(forms(NAME))('stay words, and the style sheet still has its font inside: %s', (form) => {
    const words = `see ${form}, and <style>${form}</style> too`
    expectSame(selfContained(handPage(SHEET, at(words)), from(SITE)), handPage(INSIDE, at(words)))
  })

  it('add no more than their own length, 2,000 times over', () => {
    for (const form of forms(NAME)) {
      const words = `${form} `.repeat(2000)
      const more = selfContained(handPage(SHEET, at(words)), from(SITE)).length - selfContained(handPage(SHEET, at('')), from(SITE)).length
      expect(more, form).toBeLessThan(MB)
      expect(more, form).toBeGreaterThanOrEqual(words.length)
    }
  })
})

describe('the fonts of the style sheets of the site', () => {
  it('are all inside, in every form and in every sheet, and the page is byte for byte as it always was', () => {
    const other = new Uint8Array([1, 2, 3])
    const files: Files = {
      'assets/site.1.css': { content: forms('a.1.woff2').join(' '), contentType: 'text/css' },
      'assets/chat.1.css': { content: '.x{src:url(fonts/b.1.woff2),url(fonts/a.1.woff2),url(fonts/gone.woff2)} .p{content:"$&"}', contentType: 'text/css' },
      'assets/site.1.js': { content: "window.tail='</body>'", contentType: 'application/javascript' },
      'assets/fonts/a.1.woff2': { content: new Uint8Array([9, 9, 9]), contentType: 'font/woff2' },
      'assets/fonts/b.1.woff2': { content: other, contentType: 'font/woff2' },
      'assets/p.webp': { content: other, contentType: 'image/webp' },
    }
    const page = `<!doctype html><html><head><title>T</title><link rel="stylesheet" href="/assets/site.1.css"><link rel="stylesheet" href="/assets/chat.1.css"><link rel="preload" as="font" href="/assets/fonts/a.1.woff2"></head><body><p>$& words</p><img src="/assets/p.webp" alt="a"><script src="/assets/site.1.js" defer></script></body></html>`
    const a = 'url(data:font/woff2;base64,CQkJ)'
    expect(selfContained(page, from(files))).toBe(
      `<!doctype html><html><head><title>T</title><style>${[a, a, a, a, a, a].join(' ')}</style><style>.x{src:url(data:font/woff2;base64,AQID),${a},url(fonts/gone.woff2)} .p{content:"$&"}</style></head><body><p>$& words</p><img src="data:image/webp;base64,AQID" alt="a"><script>window.tail='</body>'</script></body></html>`,
    )
  })
})

// ---------------------------------------------------------------- a page as the renderer publishes it

const session = { tenantId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222' } as AdminSession
const previous = getConfiguredStorefrontPublishTarget()
afterEach(() => configureStorefrontPublishTarget(previous))

describe('a published page in Noto Sans', () => {
  const publish = (words: string) => {
    const input = buildT01LightingCompileInput()
    const settings = structuredClone(input.site.settings) as typeof input.site.settings & { theme: { overrides?: unknown } }
    settings.theme.overrides = { font: { body: 'noto-sans' } }
    const content = [
      { type: 'Heading', props: { id: 'words-heading', _v: 1, text: `Heading ${words}`, level: 'h2', align: 'start' } },
      {
        type: 'RichText',
        props: {
          id: 'words-text',
          _v: 1,
          width: 'normal',
          content: {
            blocks: [
              { type: 'p', children: [{ text: `Text ${words}` }] },
              { type: 'p', children: [{ text: 'Link', link: { kind: 'url', href: `https://buyer.example/?q=${words}` } }] },
            ],
          },
        },
      },
      {
        type: 'Image',
        props: { id: 'words-image', _v: 1, image: { assetId: '00000000-0000-4000-8000-00000000abcd', alt: `Alt ${words}` }, aspect: 'auto' },
      },
    ]
    const home = { root: { props: { title: `Title ${words}`, description: `About ${words}` } }, content } as unknown as PageData
    const pages = input.site.pages.map((page) =>
      page.type === 'HOME' ? { ...page, document: { ...(page.document as object), locales: { en: home, 'zh-CN': home, 'zh-TW': home } } } : page,
    )
    const built = createStaticSiteRenderer().compileStaticSiteRelease({ ...input, site: { settings, pages } })
    return { html: built.files['index.html']?.content ?? '', files: { ...built.files, ...built.binaryFiles } as Files }
  }
  const preview = ({ html, files }: ReturnType<typeof publish>) => selfContainedWithPhotos(session, html, files)
  /** what is left of a page without its styles, scripts and the tags that fetch them */
  const rest = (html: string) =>
    html
      .replace(/<style>[\s\S]*?<\/style>|<script(?! type)[^>]*>[\s\S]*?<\/script>/g, '')
      .replace(/<link\b[^>]*rel="(?:stylesheet|preload)"[^>]*>|<meta name="site-motion-layer"[^>]*>/g, '')
      .replace(/\n+/g, '\n')

  it('shows such words wherever they were typed, character for character, and has every font of its sheet inside', async () => {
    const fonts = Object.keys(publish('').files).filter((name) => name.endsWith('.woff2'))
    expect(fonts.length).toBeGreaterThan(1)
    for (const form of forms((fonts[0] as string).slice('assets/fonts/'.length)).filter((form) => !/["']/.test(form))) {
      const site = publish(form)
      // the page title, the description, the heading, the text, the link and the alt text
      for (const start of ['Title ', 'About ', 'Heading ', 'Text ', '?q=', 'Alt ']) expect(site.html, start).toContain(start + form)
      const answer = await preview(site)
      expectSame(rest(answer), rest(site.html))

      const sheet = /<link rel="stylesheet" href="\/([^"]+)">/.exec(site.html)?.[1] ?? ''
      let css = String(site.files[sheet]?.content)
      for (const font of fonts) {
        const address = `url(${font.slice('assets/'.length)})`
        expect(css).toContain(address)
        css = css.split(address).join(`url(data:font/woff2;base64,${base64(site.files[font]?.content as Uint8Array)})`)
      }
      expectSame(/<style>([\s\S]*?)<\/style>/.exec(answer)?.[1] ?? '', css)
      // beside the words themselves the answer is as large as without them
      expect(answer.length - (await preview(publish('plain'))).length).toBeLessThan(10_000)
    }
  }, 60_000)
})

// ---------------------------------------------------------------- very many photos

it('6,000 different photos take at most about 2.5 times the time of 3,000', async () => {
  const photo = new Uint8Array(30).fill(5)
  let asked = 0
  const storage = {
    async getObject() {
      asked++
      return { body: photo, contentType: 'image/webp' }
    },
  }
  configureStorefrontPublishTarget({ storage, siteEngine: {} } as unknown as StorefrontPublishTarget)
  const pageOf = (count: number) => {
    const paths = Array.from({ length: count }, (_, n) => `assets/products/p${n}.webp`)
    return {
      html: `<!doctype html><html><head><title>T</title></head><body>${paths.map((path) => `<img src="/${path}" alt="">`).join('')}</body></html>`,
      listed: Object.fromEntries(paths.map((path, n) => [path, { storageKey: `stored/${n}`, contentType: 'image/webp' }])),
    }
  }
  const pages = { 3000: pageOf(3000), 6000: pageOf(6000) }
  const best = { 3000: Number.POSITIVE_INFINITY, 6000: Number.POSITIVE_INFINITY }
  // once unmeasured, so that the first size does not pay for warming up; then in turn, so that a busy moment meets both
  for (let run = -1; run < 3; run++) {
    for (const count of [3000, 6000] as const) {
      asked = 0
      const start = performance.now()
      const answer = await selfContainedWithPhotos(session, pages[count].html, {}, pages[count].listed)
      if (run >= 0) best[count] = Math.min(best[count], performance.now() - start)
      expect(asked).toBe(count)
      expect(answer.split(`data:image/webp;base64,${base64(photo)}`).length - 1).toBe(count)
    }
  }
  expect(best[6000] / best[3000], `3,000: ${Math.round(best[3000])} ms, 6,000: ${Math.round(best[6000])} ms`).toBeLessThan(2.5)
}, 120_000)
