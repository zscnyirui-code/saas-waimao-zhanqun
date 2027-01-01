// What the security review asked of the compiled demos: a build that fails is not started again by every visitor and says nothing
// about why, and a demo opened by itself says on every page that it is a sample, which a merchant's own site never does.
import { DEMO_THEMES } from '@platform/renderer/builtin-demo-themes'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { STARTER_CC0_MEDIA } from '@platform/renderer/starter-cc0-media'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({ missing: '', compiled: 0 }))
vi.mock('@platform/renderer/compiler', async (original) => {
  const real = await original<typeof import('@platform/renderer/compiler')>()
  return {
    ...real,
    compileStaticSiteRelease: (...args: Parameters<typeof real.compileStaticSiteRelease>) => {
      world.compiled += 1
      return real.compileStaticSiteRelease(...args)
    },
  }
})
// a disk on which one photo can be missing, whichever way it is looked for
const gone = (file: unknown) => world.missing !== '' && String(file).endsWith(world.missing)
const noEntry = (file: unknown) => Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' })
type Call = (...args: unknown[]) => unknown
const failing = (call: Call) =>
  Object.assign((...args: unknown[]) => {
    if (gone(args[0])) throw noEntry(args[0])
    return call(...args)
  }, call)
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const over = {
    readFileSync: failing(real.readFileSync as Call),
    statSync: failing(real.statSync as unknown as Call),
    accessSync: failing(real.accessSync as Call),
    existsSync: (file: string) => !gone(file) && real.existsSync(file),
  }
  return { ...real, ...over, default: { ...real, ...over } }
})
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const later =
    (call: Call): Call =>
    async (...args) => {
      if (gone(args[0])) throw noEntry(args[0])
      return call(...args)
    }
  const over = { readFile: later(real.readFile as Call), stat: later(real.stat as Call), access: later(real.access as Call) }
  return { ...real, ...over, default: { ...real, ...over } }
})

type Handler = (request: Request, context: { params: Promise<{ slug: string; path?: string[] }> }) => Promise<Response>
const LANGUAGES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
const PAGES = ['', 'products', 'products/flagship', 'factory', 'oem', 'certifications', 'resources', 'contact', 'privacy', 'terms']

async function visit(demo: string, path = '', headers: Record<string, string> = {}): Promise<Response> {
  const { GET } = (await import('../src/app/templates/[slug]/site/[[...path]]/route')) as unknown as { GET: Handler }
  const request = new Request(`https://www.example.test/templates/${demo}/site${path ? `/${path}` : ''}`, { headers })
  return GET(request, { params: Promise.resolve({ slug: demo, ...(path ? { path: path.split('/') } : {}) }) })
}
/** As visit, but what the route throws is told apart from an answer */
const answerOf = (demo: string, path = '') => visit(demo, path).catch((error: unknown) => `the route threw: ${String(error)}`)

describe('a demo that cannot be built', () => {
  const photo = STARTER_CC0_MEDIA.find((item) => item.industry === 'lighting')?.file as string

  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    Object.assign(world, { missing: photo, compiled: 0 })
  })
  afterEach(() => {
    world.missing = ''
    vi.useRealTimers()
    // the failure is remembered in the module: the next group starts with a fresh one
    vi.resetModules()
  })

  it('answers with a plain page that keeps every header and tells nothing about the server', async () => {
    for (const path of ['', 'contact', 'zh-CN']) {
      const res = await answerOf('demo1', path)
      expect(res).toBeInstanceOf(Response)
      if (!(res instanceof Response)) continue
      expect([500, 503]).toContain(res.status)
      expect(res.headers.get('content-type')).toMatch(/^text\/(?:plain|html); ?charset=utf-8$/i)
      expect(res.headers.get('x-robots-tag')).toMatch(/noindex/)
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('referrer-policy')).toBe('no-referrer')
      const policy = res.headers.get('content-security-policy') ?? ''
      for (const part of ["default-src 'none'", "form-action 'none'", "connect-src 'none'", "frame-ancestors 'self'"]) expect(policy).toContain(part)
      // kept by a browser or a proxy, the error would outlive its cause
      expect(res.headers.get('cache-control')).toMatch(/no-store/)
      const body = await res.text()
      expect(body.trim()).not.toBe('')
      expect(body).not.toMatch(/ENOENT|\.webp|starter|node_modules|\/home\/|\bat .+:\d+/i)
    }
  })

  it('is not built again for every visitor, whichever page they ask for', async () => {
    for (const path of ['', '', 'contact', 'zh-CN', 'nothing', '']) await answerOf('demo1', path)
    expect(world.compiled).toBeLessThanOrEqual(1)
    vi.advanceTimersByTime(2_000)
    await answerOf('demo1')
    expect(world.compiled).toBeLessThanOrEqual(1)
  })

  it('is tried again a minute later at the latest, once, and opens when the photo is back', async () => {
    await answerOf('demo1')
    vi.advanceTimersByTime(61_000)
    for (let n = 0; n < 3; n += 1) {
      const res = await answerOf('demo1')
      expect(res instanceof Response ? res.status : res).not.toBe(200)
    }
    expect(world.compiled).toBeLessThanOrEqual(2)

    world.missing = ''
    vi.advanceTimersByTime(61_000)
    const page = await answerOf('demo1')
    expect(page instanceof Response ? page.status : page).toBe(200)
    const picture = await visit('demo1', `starter-media/cc0/${photo}`)
    expect([picture.status, picture.headers.get('content-type')]).toEqual([200, 'image/webp'])
    expect(world.compiled).toBeLessThanOrEqual(3)
  })

  it('leaves the demos that have their photos alone', async () => {
    await answerOf('demo1')
    expect((await visit('demo2')).status).toBe(200)
  })
})

const WORDS = { en: /\bsample\b/i, 'zh-CN': /示例/, 'zh-TW': /示例|範例/, ar: /\bsample\b|نموذج|عينة/i }
const TAG = /<([a-z]+)\b([^>]*\sdata-demo-sample\b[^>]*)>([\s\S]*?)<\/\1>/g

describe('the line that says a demo is a sample', () => {
  /** The page of a demo, and the styles it loads */
  async function opened(demo: string, path: string) {
    const res = await visit(demo, path, { 'sec-fetch-dest': 'document' })
    expect(res.status, `${demo} ${path}`).toBe(200)
    const html = await res.text()
    const sheets = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="\/templates\/demo\d+\/site\/([^"?]+)/g)].map((m) => m[1] as string)
    const inside = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1])
    const css = [...inside, ...(await Promise.all(sheets.map(async (file) => (await visit(demo, file)).text())))].join('\n')
    return { html, css }
  }

  function check(html: string, css: string, language: keyof typeof WORDS, where: string) {
    const found = [...html.matchAll(TAG)]
    expect(found, `${where}: one element with data-demo-sample`).toHaveLength(1)
    const [whole, , attributes = '', inner = ''] = found[0] as RegExpMatchArray
    const text = inner.replace(/<[^>]*>/g, '').trim()
    expect(text, where).toMatch(WORDS[language])
    expect(text.length, `${where}: a line, not a paragraph`).toBeLessThanOrEqual(80)
    // a row of its own in the page: beside the content, not in it and not over it
    const at = html.indexOf(whole)
    expect(at > html.indexOf('<main') && at < html.indexOf('</main>'), `${where}: stands inside the content`).toBe(false)
    expect(at, where).toBeGreaterThan(html.indexOf('<body'))
    expect(attributes, where).not.toMatch(/\s(?:hidden|aria-hidden)\b|sr-only|visually-hidden/)
    const names = (/\sclass="([^"]*)"/.exec(attributes)?.[1] ?? '').split(/\s+/).filter(Boolean)
    const own = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector = '']) =>
      selector.split(',').some((one) => {
        const last =
          one
            .trim()
            .split(/[\s>+~]+/)
            .pop() ?? ''
        return last.includes('data-demo-sample') || names.some((name) => last.split(/[.:[]/).includes(name))
      }),
    )
    const styles = [/\sstyle="([^"]*)"/.exec(attributes)?.[1] ?? '', ...own.map(([, , body = '']) => body)].join(';')
    expect(styles, where).not.toMatch(/position:\s*(?:fixed|absolute|sticky)|display:\s*none|visibility:\s*hidden|opacity:\s*0(?![.\d])|margin[a-z-]*:\s*-/)
  }

  it('is on every page of a demo in every language', async () => {
    for (const language of LANGUAGES) {
      for (const page of PAGES) {
        const path = [language === 'en' ? '' : language, page].filter(Boolean).join('/')
        const { html, css } = await opened('demo1', path)
        check(html, css, language, `demo1 /${path}`)
      }
    }
  }, 60_000)

  it.each(DEMO_THEMES.map((theme) => theme.id))(
    'is on %s',
    async (demo) => {
      for (const path of ['', 'contact']) {
        const { html, css } = await opened(demo, path)
        check(html, css, 'en', `${demo} /${path}`)
      }
    },
    60_000,
  )

  it('is there for a browser that does not say where it opens the page, and a page that differs in the frame is kept apart', async () => {
    const [plain, framed] = [await visit('demo1'), await visit('demo1', '', { 'sec-fetch-dest': 'iframe' })]
    const [direct, inside] = [await plain.text(), await framed.text()]
    expect([...direct.matchAll(TAG)]).toHaveLength(1)
    if (direct === inside) return
    for (const res of [plain, framed]) expect(res.headers.get('vary') ?? '').toMatch(/sec-fetch-dest/i)
  })

  it('is not in a site a merchant publishes, not even in the design of a demo', async () => {
    const { compileStaticSiteRelease } = await import('@platform/renderer/compiler')
    const theme = DEMO_THEMES[0] as (typeof DEMO_THEMES)[number]
    const input = buildDemoCompileInput()
    const site = { ...input.site, settings: { ...input.site.settings, theme: { id: theme.id } } }
    const { files } = compileStaticSiteRelease({ ...input, theme, site }, FULL_BLOCK_REGISTRY)
    expect(files['index.html']).toBeDefined()
    expect(Object.entries(files).flatMap(([name, file]) => (String(file.content).includes('demo-sample') ? [name] : []))).toEqual([])
  })
})
