// How much a preview answer weighs. The preview frame can fetch nothing, so a page carries its photos inside: a photo that
// many pictures show is carried once, all photos together stay under 60 MB, and nothing else about the page changes. What is
// looked at is the page after its own scripts have run, in a window of its own.
import { createRequire } from 'node:module'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { selfContained, selfContainedWithPhotos } from '@/server/editor-saved-preview'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget, type StorefrontPublishTarget } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'

type PageWindow = Window & typeof globalThis & { happyDOM: { abort(): Promise<void>; waitUntilComplete(): Promise<void> }; ran?: unknown }
const { Window: PageWindow } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (options: { url: string; settings: Record<string, unknown> }) => PageWindow
}

const MB = 1024 * 1024
const CAP = 60 * MB
/** a photo of a merchant's camera, as the finding measured it: 1.6 million characters of base64 */
const LARGE = 1_200_000
/** how many of those fit at least, whether a MB is counted as 1000 x 1000 or 1024 x 1024 */
const LARGE_THAT_FIT = 37

type File = { content: string | Uint8Array; contentType: string }
/** "photo-000007" at the start of its bytes, so that every picture on the page says which photo it is */
const mark = (n: number) => `photo-${String(n).padStart(6, '0')}`
const bytes = (n: number, size = 60): Uint8Array => {
  const all = Buffer.alloc(size, 0x55)
  all.write(mark(n), 'latin1')
  return all
}
const path = (n: number) => `assets/products/p${n}.webp`
const data = (n: number, size?: number) => `data:image/webp;base64,${Buffer.from(bytes(n, size)).toString('base64')}`
/** every photo there could be, made when it is asked for */
const photos =
  (size?: number, others: Record<string, File> = {}) =>
  (name: string): File | undefined => {
    const n = /^assets\/products\/p(\d+)\.webp$/.exec(name)?.[1]
    return n ? { content: bytes(Number(n), size), contentType: 'image/webp' } : others[name]
  }

const img = (n: number, alt: string) => `<img src="/${path(n)}" alt="${alt}" width="640" height="480" loading="lazy" class="pic">`
const doc = (body: string, head = '') => `<!doctype html><html><head><title>T</title>${head}</head><body>${body}</body></html>`
const numbers = (count: number) => Array.from({ length: count }, (_, i) => i)

/** The same page with each long photo cut to its first bytes: the window need not read 60 MB to tell which photo is where */
function cut(html: string): string {
  const out: string[] = []
  const end = /[^A-Za-z0-9+/=]|$/g
  let from = 0
  for (let at = html.indexOf('base64,'); at >= 0; at = html.indexOf('base64,', from)) {
    const start = at + 'base64,'.length
    end.lastIndex = start
    const stop = end.exec(html)?.index ?? html.length
    out.push(html.slice(from, stop - start > 2000 ? start + 80 : stop))
    from = stop
  }
  return out.join('') + html.slice(from)
}

const open: PageWindow[] = []
afterEach(async () => {
  for (const window of open.splice(0)) await window.happyDOM.abort()
})
async function load(html: string, scripts = true): Promise<PageWindow> {
  const window = new PageWindow({
    url: 'about:srcdoc',
    settings: {
      enableJavaScriptEvaluation: scripts,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      disableJavaScriptFileLoading: true,
      handleDisabledFileLoadingAsSuccess: true,
    },
  })
  open.push(window)
  window.document.write(html)
  window.document.close()
  await window.happyDOM.waitUntilComplete()
  return window
}

const images = (window: PageWindow) => [...window.document.querySelectorAll('img')]
/** which photo a picture shows; what is not a photo of the merchant is given back as it is */
function shows(src: string | null | undefined): string {
  const inside = Buffer.from(/;base64,(.*)$/s.exec(src ?? '')?.[1] ?? '', 'base64').toString('latin1')
  return /^photo-\d{6}/.exec(inside)?.[0] ?? String(src)
}
const shown = (window: PageWindow) => images(window).map((el) => shows(el.getAttribute('src')))
const copies = (html: string, n: number) => html.split(Buffer.from(mark(n)).toString('base64')).length - 1
const background = (window: PageWindow) =>
  [...window.document.querySelectorAll('[style]')].map((el) => shows(/url\(['"]?([^'")]+)/.exec(el.getAttribute('style') ?? '')?.[1]))

/** A small picture that is inside the page itself and is none of the merchant's */
function expectNeutral(src: string): void {
  expect(src).toMatch(/^data:image\//)
  expect(src.length).toBeLessThan(1000)
}
/** The first photos of the page are there, all that fit; after them only the neutral picture */
function expectEarlierKept(seen: string[], total: number): void {
  expect(seen).toHaveLength(total)
  const kept = seen.findIndex((what) => !what.startsWith('photo-'))
  expect(kept).toBeGreaterThanOrEqual(LARGE_THAT_FIT)
  expect(seen.slice(0, kept)).toEqual(numbers(kept).map(mark))
  const rest = new Set(seen.slice(kept))
  expect(rest.size, 'one neutral picture for all').toBe(1)
  expectNeutral([...rest][0] ?? '')
}

describe('a photo that several pictures show', () => {
  it('is carried once: 500 uses of a 200 KB photo weigh less than 1 MB more than one', async () => {
    const page = (uses: number) =>
      selfContained(
        doc(
          numbers(uses)
            .map((i) => img(1, `Use ${i}`))
            .join(''),
        ),
        photos(200 * 1024),
      )
    const many = page(500)
    expect(copies(many, 1)).toBe(1)
    expect(many.length - page(1).length).toBeLessThan(MB)
    // the whole photo in every place, not only its beginning
    const window = await load(many)
    const whole = data(1, 200 * 1024)
    expect(images(window)).toHaveLength(500)
    expect(images(window).filter((el) => el.getAttribute('src') !== whole)).toHaveLength(0)
  })

  it('stands in every place beside others, and every element keeps its attributes and its place', async () => {
    const body = `<main><h1>A</h1>${img(1, 'first')}<section>${img(2, 'second')}<p>words</p>${img(1, 'third')}</section><ul><li>${img(3, 'fourth')}</li><li>${img(2, '')}</li></ul><img alt="eager" src="/${path(1)}" width="10" height="20" fetchpriority="high" id="e" style="object-position:10% 20%"></main><footer>end</footer>`
    const answer = selfContained(doc(body), photos())
    for (const n of [1, 2, 3]) expect(copies(answer, n), mark(n)).toBe(1)
    const window = await load(answer)
    expect(images(window).map((el) => el.getAttribute('src'))).toEqual([1, 2, 1, 3, 2, 1].map((n) => data(n)))

    const before = await load(doc(body), false)
    const order = (of: PageWindow) => [...of.document.body.querySelectorAll('*')].filter((el) => el.tagName !== 'SCRIPT').map((el) => el.tagName)
    expect(order(window)).toEqual(order(before))
    const now = images(window)
    images(before).forEach((el, i) => {
      for (const { name, value } of [...el.attributes]) if (name !== 'src') expect(now[i]?.getAttribute(name), `${name} of picture ${i}`).toBe(value)
    })
  })

  it('is carried once also where it was offered in several sizes and formats', async () => {
    const picture = (alt: string) =>
      `<picture><source type="image/webp" srcset="/${path(2)} 400w, /${path(1)} 800w"><img src="/${path(1)}" srcset="/${path(2)} 400w, /${path(1)} 800w" sizes="100vw" alt="${alt}"></picture>`
    const answer = selfContained(doc(picture('a') + picture('b') + picture('c')), photos())
    expect(copies(answer, 1)).toBe(1)
    expect(copies(answer, 2)).toBe(0)
    const window = await load(answer)
    expect(shown(window)).toEqual([mark(1), mark(1), mark(1)])
    expect(images(window).map((el) => [el.getAttribute('alt'), el.getAttribute('sizes'), el.hasAttribute('srcset')])).toEqual(
      ['a', 'b', 'c'].map((alt) => [alt, '100vw', false]),
    )
  })

  it('is read once from the storage of the merchant and carried once', async () => {
    const { answer, asked } = await fromStorage(1, 60, img(0, 'a') + img(0, 'b') + img(0, 'c'))
    expect(asked).toEqual([{ tenantId: session.tenantId, path: 'stored/0' }])
    expect(copies(answer, 0)).toBe(1)
    expect(shown(await load(answer))).toEqual([mark(0), mark(0), mark(0)])
  })
})

const session = { tenantId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222' } as AdminSession
const freeMemory = (() => {
  setFlagsFromString('--expose_gc')
  return runInNewContext('gc') as () => void
})()

/** The page with photos that are only listed and have to be read, and the most memory their bytes held at one time */
async function fromStorage(count: number, size: number, body: string) {
  const asked: { tenantId: string; path: string }[] = []
  freeMemory()
  const start = process.memoryUsage().arrayBuffers
  let most = 0
  const storage = {
    async getObject(input: { tenantId: string; path: string }) {
      asked.push({ tenantId: input.tenantId, path: input.path })
      await new Promise((done) => setImmediate(done))
      const body = bytes(Number(input.path.split('/')[1]), size)
      if (size === LARGE && asked.length % 20 === 0) {
        freeMemory()
        most = Math.max(most, process.memoryUsage().arrayBuffers - start)
      }
      return { body, contentType: 'image/webp' }
    },
  }
  const previous = getConfiguredStorefrontPublishTarget()
  configureStorefrontPublishTarget({ storage, siteEngine: {} } as unknown as StorefrontPublishTarget)
  try {
    const listed = Object.fromEntries(numbers(count).map((n) => [path(n), { storageKey: `stored/${n}`, contentType: 'image/webp' }]))
    const answer = await selfContainedWithPhotos(session, doc(body), {}, listed)
    return { answer, asked, most }
  } finally {
    configureStorefrontPublishTarget(previous)
  }
}

describe('all photos of one answer together', () => {
  it('stay under 60 MB with 500 different photos of 1.2 MB: the first ones are shown, the others are neutral', async () => {
    const { answer, asked, most } = await fromStorage(
      500,
      LARGE,
      numbers(500)
        .map((n) => img(n, `Photo ${n}`))
        .join(''),
    )
    expect(answer.length).toBeLessThan(CAP + MB)
    const window = await load(cut(answer))
    expectEarlierKept(shown(window), 500)
    images(window).forEach((el, n) => {
      expect(['alt', 'width', 'height', 'loading', 'class'].map((name) => el.getAttribute(name))).toEqual([`Photo ${n}`, '640', '480', 'lazy', 'pic'])
    })
    expect(new Set(asked.map((one) => one.tenantId))).toEqual(new Set([session.tenantId]))
    // all 500 held together would be 572 MB
    expect(most / MB).toBeLessThan(250)
  }, 60_000)

  it('count a photo once however often it is shown, and a neutral one is neutral in every place', async () => {
    const thrice = (count: number) => [0, 1, 2].flatMap(() => numbers(count))
    const page = (count: number) =>
      selfContained(
        doc(
          thrice(count)
            .map((n) => img(n, `Photo ${n}`))
            .join(''),
        ),
        photos(LARGE),
      )
    // 30 photos are 48 MB, and would be 144 MB with a copy for each place
    const fits = page(30)
    expect(fits.length).toBeLessThan(CAP)
    expect(shown(await load(cut(fits)))).toEqual(thrice(30).map(mark))

    const beyond = page(45)
    expect(beyond.length).toBeLessThan(CAP + MB)
    const seen = shown(await load(cut(beyond)))
    expectEarlierKept(seen.slice(0, 45), 45)
    expect(seen.slice(45, 90)).toEqual(seen.slice(0, 45))
    expect(seen.slice(90)).toEqual(seen.slice(0, 45))
  }, 60_000)

  it('stay under it when they are backgrounds, whether of many photos or of one photo many times', async () => {
    const page = (of: number[]) => selfContained(doc(of.map((n) => `<div style="background-image:url('/${path(n)}')"></div>`).join('')), photos(LARGE))
    const different = page(numbers(60))
    expect(different.length).toBeLessThan(CAP + MB)
    const window = await load(cut(different))
    expect(window.document.querySelectorAll('div')).toHaveLength(60)
    expect(background(window).slice(0, LARGE_THAT_FIT)).toEqual(numbers(LARGE_THAT_FIT).map(mark))

    const same = page(numbers(500).map(() => 0))
    expect(same.length).toBeLessThan(CAP + MB)
    expect(background(await load(cut(same)))[0]).toBe(mark(0))
  }, 60_000)
})

describe('everything else about the page', () => {
  const others: Record<string, File> = {
    'assets/site.1.css': { content: `.hero{background:url(/${path(8)})}@font-face{src:url(fonts/inter.woff2)}`, contentType: 'text/css' },
    'assets/fonts/inter.woff2': { content: new Uint8Array([9, 9, 9]), contentType: 'font/woff2' },
    'assets/site.1.js': { content: `window.ran=['site'];window.tail='</body>'`, contentType: 'application/javascript' },
    'assets/motion.1.js': { content: `window.ran.push('motion')`, contentType: 'application/javascript' },
  }
  const head =
    '<link rel="stylesheet" href="/assets/site.1.css"><link rel="preload" as="font" href="/assets/fonts/inter.woff2"><meta name="site-motion-layer" content="/assets/motion.1.js">'
  const scripts = '<script src="/assets/site.1.js" defer></script><script src="/_api/events.js" defer></script>'

  it('is byte for byte as before when each photo is used once and all fit', () => {
    const before = doc(
      `${img(1, 'a')}<p>$& $1</p>${img(2, 'b')}<video poster="/${path(3)}"></video><div style="background-image:url('/${path(4)}')"></div><picture><source media="(max-width: 600px)" srcset="/${path(5)}"><img src="/${path(6)}" alt=""></picture><img src="/assets/gone.png" alt="gone">${scripts}`,
      head,
    )
    const carried = (n: number, alt: string) => `<img src="${data(n)}" alt="${alt}" width="640" height="480" loading="lazy" class="pic">`
    expect(selfContained(before, photos(undefined, others))).toBe(
      `<!doctype html><html><head><title>T</title><style>.hero{background:url(${data(8)})}@font-face{src:url(data:font/woff2;base64,CQkJ)}</style></head><body>${carried(1, 'a')}<p>$& $1</p>${carried(2, 'b')}<video poster="${data(3)}"></video><div style="background-image:url('${data(4)}')"></div><picture><source media="(max-width: 600px)" srcset="${data(5)}"><img src="${data(6)}" alt=""></picture><img src="/assets/gone.png" alt="gone"><script>window.ran=['site'];window.tail='</body>'</script><script>window.ran.push('motion')</script></body></html>`,
    )
  })

  it('works as before on a page that shows a photo several times', async () => {
    const answer = selfContained(
      doc(
        `${img(8, 'a')}${img(8, 'b')}${img(1, 'c')}${img(1, 'd')}<video poster="/${path(1)}"></video><div style="background-image:url('/${path(1)}')"></div><picture><source media="(max-width: 600px)" srcset="/${path(5)}"><img src="/${path(1)}" alt="e"></picture><script>window.large="/${path(1)}"</script><img src="/assets/gone.png" alt="gone">${scripts}`,
        head,
      ),
      photos(undefined, others),
    )
    const window = await load(answer)
    const { document } = window
    expect(shown(window)).toEqual([mark(8), mark(8), mark(1), mark(1), mark(1), '/assets/gone.png'])
    expect(document.querySelector('style')?.textContent).toBe(`.hero{background:url(${data(8)})}@font-face{src:url(data:font/woff2;base64,CQkJ)}`)
    expect(document.querySelector('video')?.getAttribute('poster')).toBe(data(1))
    expect(background(window)).toEqual([mark(1)])
    expect(document.querySelector('source')?.getAttribute('srcset')).toBe(data(5))
    expect(window).toMatchObject({ ran: ['site', 'motion'], tail: '</body>', large: data(1) })
  })
})

it('takes words of the merchant that look like its own marks for words, and runs none of them', async () => {
  const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  // what this answer really writes for pictures and scripts, whatever it is, becomes what a merchant has typed
  const plain = selfContained(doc(img(1, 'a') + img(1, 'b') + img(2, 'c')), photos())
  expect(copies(plain, 1), 'the photo is carried once').toBe(1)
  const own = (await load(plain, false)).document
  const marks = [...own.querySelectorAll('img, script')].map((el) => el.outerHTML.replace(/data:image\/[^"']+/g, 'data:image/png;base64,AAAA'))
  const words = `${marks.join(' ')} $& $1 $\` </script><script>window.ran=1</script> " onload="window.ran=2`
  const json = JSON.stringify({ name: words }).replace(/</g, '\\u003c')
  const typed = `<p>${esc(words)}</p><img src="/${path(1)}" alt="${esc(words)}" title="${esc(words)}"><script type="application/ld+json">${json}</script>`
  const answer = selfContained(doc(typed + img(1, 'b') + img(2, 'c') + img(1, esc(words))), photos())
  const window = await load(answer)
  const { document } = window
  expect(window.ran).toBeUndefined()
  expect(shown(window)).toEqual([mark(1), mark(1), mark(2), mark(1)])
  expect(document.querySelector('p')?.textContent).toBe(words)
  expect(images(window).map((el) => el.getAttribute('alt'))).toEqual([words, 'b', 'c', words])
  expect(images(window)[0]?.getAttribute('title')).toBe(words)
  expect(images(window).every((el) => !el.hasAttribute('onload'))).toBe(true)
  expect(JSON.parse(document.querySelector('script[type="application/ld+json"]')?.textContent ?? '')).toEqual({ name: words })
  // no script beyond those of the page without these words, and the one with its data
  expect(document.querySelectorAll('script')).toHaveLength(own.querySelectorAll('script').length + 1)
})
