// C5-09/C9-01: follow the links actually served by the Worker, including after a fresh T0 release.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c5000000-0000-4000-8000-000000000005'
const paths = { en: '/contact', 'zh-CN': '/zh-CN/contact', 'zh-TW': '/zh-TW/contact' }
const copy = { en: 'Contact our lighting team.', 'zh-CN': '请联系照明销售团队。', 'zh-TW': '請洽詢燈具業務窗口。' }
type Locale = keyof typeof paths

function contact(text: string) {
  return {
    root: { props: { title: 'Contact' } },
    content: [{ type: 'RichText', props: { id: 'contact-copy', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
  }
}

function site(): CompileInput['site'] {
  const { settings, pages } = buildDemoCompileInput().site
  const locales = { en: contact(copy.en), 'zh-CN': contact(copy['zh-CN']), 'zh-TW': contact(copy['zh-TW']) }
  return {
    settings: { ...settings, locales: ['en', 'zh-CN', 'zh-TW'] },
    pages: pages.map((page) => (page.type === 'CONTACT' ? { ...page, document: { schemaVersion: 1, locales } } : page)),
  }
}

function attr(tag: string, name: string) {
  return new RegExp(`\\s${name}=["']([^"']*)["']`, 'i').exec(tag)?.[1]
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps reciprocal contact URLs and distinct translations, then stops advertising them on T0', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'contact-languages')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })
  const input = { ...buildDemoCompileInput(), tenantId, baseUrl, site: site() }
  const expected = { en: baseUrl + paths.en, 'zh-CN': baseUrl + paths['zh-CN'], 'zh-TW': baseUrl + paths['zh-TW'], 'x-default': baseUrl + paths.en }

  async function publish(trustLevel: 'T1' | 'T0') {
    const releaseId = 'contact-' + trustLevel
    const { files } = renderer.compileStaticSiteRelease({ ...input, trustLevel, releaseId })
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel, servingState: input.servingState, files })
    expect(await runtime.adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
    const robots = await worker.fetch(new Request(baseUrl + '/robots.txt'))
    expect(robots.status).toBe(200)
    const directives = (await robots.text()).split(/\r?\n/)
    expect(directives).toContain(trustLevel === 'T0' ? 'Disallow: /' : 'Allow: /')
    expect(directives).not.toContain(trustLevel === 'T0' ? 'Allow: /' : 'Disallow: /')
  }

  async function read(url: string, locale: Locale, indexable: boolean) {
    const response = await worker.fetch(new Request(url))
    expect(response.status, url).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(attr(html.match(/<html\b[^>]*>/i)?.[0] ?? '', 'lang')).toBe(locale)
    const body = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? ''
    expect(body).toContain(copy[locale])
    for (const other of Object.values(copy)) if (other !== copy[locale]) expect(body).not.toContain(other)
    const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? ''
    const links = head.match(/<link\b[^>]*>/gi) ?? []
    const canonical = links.filter((tag) => attr(tag, 'rel') === 'canonical')
    expect(canonical.map((tag) => attr(tag, 'href'))).toEqual([expected[locale]])
    const meta = (head.match(/<meta\b[^>]*>/gi) ?? []).filter((tag) => attr(tag, 'name') === 'robots')
    expect(meta).toHaveLength(1)
    const robots = attr(meta[0] ?? '', 'content')?.split(/[,\s]+/)
    expect(robots).toContain(indexable ? 'index' : 'noindex')
    expect(robots).not.toContain(indexable ? 'noindex' : 'index')
    const header = (response.headers.get('x-robots-tag') ?? '').toLowerCase().split(/[,\s]+/)
    expect(header.includes('noindex')).toBe(!indexable)
    const alternate = links.filter((tag) => attr(tag, 'hreflang') !== undefined)
    expect(alternate).toHaveLength(indexable ? 4 : 0)
    const targets = new Map<string, string>()
    for (const tag of alternate) {
      const lang = attr(tag, 'hreflang')
      const href = attr(tag, 'href')
      if (!lang || !href) throw new Error('Incomplete alternate link')
      expect(attr(tag, 'rel')).toBe('alternate')
      targets.set(lang, href)
    }
    expect(Object.fromEntries(targets)).toEqual(indexable ? expected : {})
    return targets
  }

  await publish('T1')
  const targets = await read(expected.en, 'en', true)
  for (const [lang, href] of targets) {
    const locale = lang === 'x-default' ? 'en' : lang
    if (locale !== 'en' && locale !== 'zh-CN' && locale !== 'zh-TW') throw new Error('Unexpected locale')
    await read(href, locale, true)
  }

  // Reuse the advertised URLs, not a second list derived from the new release.
  await publish('T0')
  for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
    const href = targets.get(locale)
    if (!href) throw new Error('Missing original contact URL')
    await read(href, locale, false)
  }
  expect(network).not.toHaveBeenCalled()
})
