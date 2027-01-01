// The compiled demos as www serves them below /templates/demoN/site: every page and file is there, links stay inside, nothing
// can be sent, nobody else may frame them, and an address that does not exist is a real 404.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'
import { proxy } from '@/proxy'
import { type BuiltinDemo, buildPage, DEMO_IDS, DEMO_ROUTES, loadDemos } from '../../renderer/tests/w2-demos-rules'

type Handler = (request: Request, context: { params: Promise<{ slug: string; path?: string[] }> }) => Promise<Response>
const ORIGIN = 'https://www.example.test'
const PUBLIC = join(__dirname, '../public')
const ROUTE = '../src/app/templates/[slug]/site/[[...path]]/route.ts'
const route = async () => (await import(/* @vite-ignore */ new URL(ROUTE as string, import.meta.url).href)) as Record<string, unknown> & { GET: Handler }

/** What a visitor gets for an address: the proxy first, then the page itself */
async function visit(address: string): Promise<Response> {
  const url = new URL(address, ORIGIN)
  const passed = proxy(new NextRequest(url))
  if (passed.headers.get('x-middleware-rewrite')) return new Response('not found', { status: 404 })
  const [, , slug, , ...path] = url.pathname.replace(/\/$/, '').split('/')
  const { GET } = await route()
  return GET(new Request(url), { params: Promise.resolve({ slug: slug as string, ...(path.length ? { path: path.map(decodeURIComponent) } : {}) }) })
}
const LOCALES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
const siteOf = (id: string, locale: string, page = '/') => `/templates/${id}/site${locale === 'en' ? '' : `/${locale}`}${page === '/' ? '' : page}`
const policy = (res: Response): Record<string, string[]> =>
  Object.fromEntries(
    (res.headers.get('content-security-policy') ?? '').split(';').map((part) => [part.trim().split(/\s+/)[0] as string, part.trim().split(/\s+/).slice(1)]),
  )
/** Where a page leads or loads from. The canonical address names a page, nobody follows it; the motion script's address stands in a meta element. */
const addresses = (html: string) => {
  const page = html.replace(/<link[^>]*\srel="(?:canonical|alternate)"[^>]*>/g, '')
  return [/\s(?:href|src|action|poster)="((?:\/|https?:)[^"]*)"/g, /\scontent="(\/[^"]*)"/g].flatMap((where) =>
    [...page.matchAll(where)].map((m) => m[1] as string),
  )
}

describe.each(DEMO_IDS)('%s', (id) => {
  it('opens on every page in every language, drawn from the demo’s own sections', async () => {
    const demo = (await loadDemos()).demos.find((d) => d.id === id) as BuiltinDemo
    for (const locale of LOCALES) {
      for (const { kind } of demo.pages) {
        const where = `${id} ${kind} ${locale}`
        const res = await visit(siteOf(id, locale, DEMO_ROUTES[kind]))
        expect(res.status, where).toBe(200)
        expect(res.headers.get('content-type'), where).toMatch(/^text\/html/)
        const html = await res.text()
        expect(html, where).toMatch(new RegExp(`<html[^>]*\\slang="${locale}"`))
        const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? ''
        const sections = main.match(/\sclass="[^"]*\bblock-[a-z]/g)?.length ?? 0
        expect(sections, where).toBeGreaterThanOrEqual(buildPage(demo, kind, locale).content.length)
      }
    }
  }, 60_000)

  it('leads nowhere but to its own pages and files, all of which exist', async () => {
    const base = `/templates/${id}/site`
    const todo = [siteOf(id, 'en'), siteOf(id, 'zh-CN')]
    const done = new Set<string>()
    const pages: string[] = []
    while (todo.length > 0) {
      const address = todo.pop() as string
      if (done.has(address)) continue
      done.add(address)
      const res = await visit(address)
      expect(res.status, address).toBe(200)
      if (!res.headers.get('content-type')?.startsWith('text/html')) continue
      pages.push(address)
      const html = await res.text()
      for (const next of addresses(html)) {
        const url = new URL(next, ORIGIN)
        expect(url.origin, `${address} -> ${next}`).toBe(ORIGIN)
        // a photo may come from www's own public files
        if (existsSync(join(PUBLIC, url.pathname)) && /\.\w+$/.test(url.pathname)) continue
        expect(`${url.pathname}/`.startsWith(`${base}/`), `${address} -> ${next}`).toBe(true)
        todo.push(url.pathname.replace(/\/$/, ''))
      }
    }
    // from the home page a visitor gets to the products, the company and the contact page
    for (const page of ['/products', '/factory', '/contact']) expect(pages, id).toContain(siteOf(id, 'en', page))
  }, 60_000)

  it('can send nothing and loads nothing from elsewhere', async () => {
    for (const address of [siteOf(id, 'en'), siteOf(id, 'en', '/contact'), siteOf(id, 'zh-CN', '/contact')]) {
      const res = await visit(address)
      const csp = policy(res)
      expect(csp['form-action'], address).toEqual(["'none'"])
      expect(csp['connect-src'], address).toEqual(["'none'"])
      expect(csp['frame-ancestors'], address).toEqual(["'self'"])
      expect(csp['object-src'] ?? csp['default-src'], address).toEqual(["'none'"])
      expect(
        csp['default-src']?.every((s) => ["'self'", "'none'"].includes(s)),
        address,
      ).toBe(true)
      for (const [name, sources] of Object.entries(csp)) {
        for (const source of sources) expect(source, `${address} ${name}`).toMatch(/^(?:'[a-zA-Z0-9+/=-]+'|data:|allow-[a-z-]+)$/)
      }
      expect(res.headers.get('x-robots-tag'), address).toMatch(/noindex/)
      expect(res.headers.get('set-cookie'), address).toBeNull()

      const html = await res.text()
      expect(html, address).toMatch(/<meta name="robots" content="noindex/)
      expect(html, address).not.toMatch(/\/_api\/|googletagmanager|google-analytics|fbq\(|challenges\.cloudflare\.com|events\.js/)
      expect(html, address).not.toMatch(/<(?:iframe|object|embed)\b/)
      expect(html, address).not.toMatch(/<form[^>]*\saction="(?!#")[^"]+"/)
    }
  })
})

describe('addresses that do not exist', () => {
  it.each([
    ...['/templates/demo0', '/templates/demo21', '/templates/demo01', '/templates/Demo1', '/templates/demo1x', '/templates/demo'],
    ...['/templates/demo21/site', '/templates/lighting/site', '/templates/unknown/site', '/templates/demo1/other', '/templates/demo1/site2'],
    ...['/templates/lighting/extra', '/templates/demo1%2Fsite', '/templates/demo1/site/..%2F..%2Fsecret'],
  ])('%s is stopped before the page starts, as unknown templates are', (path) => {
    const res = proxy(new NextRequest(`${ORIGIN}${path}`))
    expect(res.headers.get('x-middleware-rewrite'), path).toBe(`${ORIGIN}/__www_status_incident_not_found__`)
    expect(res.headers.get('x-robots-tag')).toBe('noindex')
  })

  it.each([
    ...DEMO_IDS.map((id) => `/templates/${id}`),
    '/templates/demo1/site',
    '/templates/demo20/site/zh-CN/contact',
    '/templates/lighting',
    '/templates/appliances',
  ])('%s passes', (path) => {
    expect(proxy(new NextRequest(`${ORIGIN}${path}`)).headers.get('x-middleware-rewrite'), path).toBeNull()
  })

  it('a page or file the demo does not have is a 404, and stays out of search engines', async () => {
    for (const path of ['/nothing', '/zh-CN/nothing', '/fr', '/assets/none.js', '/index.html/x', '/../../etc/passwd', '/constructor', '/__proto__']) {
      const { GET } = await route()
      const res = await GET(new Request(`${ORIGIN}/templates/demo1/site${path}`), {
        params: Promise.resolve({ slug: 'demo1', path: path.slice(1).split('/') }),
      })
      expect(res.status, path).toBe(404)
      expect(res.headers.get('x-robots-tag'), path).toMatch(/noindex/)
    }
    const { GET } = await route()
    for (const slug of ['demo21', 'lighting', 'constructor']) {
      const res = await GET(new Request(`${ORIGIN}/templates/${slug}/site`), { params: Promise.resolve({ slug }) })
      expect(res.status, slug).toBe(404)
    }
  })

  it('takes nothing: there is no way to post to a demo', async () => {
    const handlers = await route()
    expect(['POST', 'PUT', 'PATCH', 'DELETE'].filter((method) => method in handlers)).toEqual([])
    expect(typeof handlers.GET).toBe('function')
  })

  it('does not ask the network for anything while it draws a page', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network'))
    expect((await visit('/templates/demo2/site')).status).toBe(200)
    expect(fetched).not.toHaveBeenCalled()
    fetched.mockRestore()
  })
})
