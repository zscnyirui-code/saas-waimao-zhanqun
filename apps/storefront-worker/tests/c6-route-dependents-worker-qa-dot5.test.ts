// C6-02/12 and C5-09: a guide URL changes, but a home page linking to its stable page ID does not.
// Exercise the local buyer entry points. This is not a test of redirects, rollback or CDN caching.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import {
  type CompiledReleaseArtifact,
  type CompileInput,
  compileIncrementalSiteRelease,
  createStaticSiteRenderer,
  type SearchIndexDocument,
} from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c6000000-0000-4000-8000-000000000018'
const guideId = 'c6000000-0000-4000-8000-000000000019'
const oldPath = '/lamp-guide'
const newPath = '/workbench-lighting'
const copy = {
  en: { title: 'Lighting guide', label: 'Read the guide', text: 'Compare the beam angles over the workbench.' },
  'zh-CN': { title: '照明指南', label: '阅读指南', text: '对比不同光束角在工作台上的照明效果。' },
}
type Locale = keyof typeof copy

function home(locale: Locale) {
  const { title, label } = copy[locale]
  return {
    root: { props: { title } },
    content: [{ type: 'CtaBanner', props: { id: 'open-guide', headline: title, action: { label, link: { kind: 'page', pageId: guideId } } } }],
  }
}

function guide(locale: Locale) {
  const { title, text } = copy[locale]
  return {
    root: { props: { title } },
    content: [{ type: 'RichText', props: { id: 'guide-copy', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
  }
}

function fixture(baseUrl: string): CompileInput {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((page) =>
    page.type === 'HOME'
      ? {
          ...page,
          document: { schemaVersion: 1, locales: { en: home('en'), 'zh-CN': home('zh-CN') } },
        }
      : page,
  )
  pages.push({ id: guideId, type: 'CUSTOM', route: oldPath, document: { schemaVersion: 1, locales: { en: guide('en'), 'zh-CN': guide('zh-CN') } } })
  return { ...demo, tenantId, baseUrl, releaseId: 'guide-v1', trustLevel: 'T1', site: { ...demo.site, pages } }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('rebuilds the unchanged referring home page and switches both buyer links and search results to the moved guide', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external fetch')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-guide')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()
  const pointer = () => runtime.adapters.edgeKv.resolveHost(host)

  async function publish(version: CompileInput, artifact: CompiledReleaseArtifact) {
    const { releaseId, trustLevel, servingState } = version
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel, servingState, files: artifact.files })
    expect(await pointer()).toMatchObject({ tenantId, releaseId })
  }

  async function get(path: string, contentType = 'text/html') {
    const response = await worker.fetch(new Request(baseUrl + path))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type'), path).toContain(contentType)
    return response.text()
  }

  async function followGuide(locale: Locale, route: string) {
    const prefix = locale === 'en' ? '' : '/' + locale
    const expected = prefix + route
    const { label, text } = copy[locale]
    const html = await get(prefix || '/')
    const banner = html.match(/<section\b[^>]*\bid="open-guide"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? ''
    const links = [...banner.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
    expect(links.map(([, href, caption]) => [href, caption])).toEqual([[expected, label]])
    const href = links[0]?.[1]
    if (!href) throw new Error('Guide CTA missing')
    const docs = JSON.parse(await get('/search-index.' + locale + '.json', 'application/json')) as SearchIndexDocument[]
    const hits = docs.filter((doc) => doc.id === locale + ':' + guideId)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ locale, route: href, excerpt: text })
    if (route === newPath) expect(docs.map((doc) => doc.route)).not.toContain(prefix + oldPath)
    const body = await get(href)
    expect(body).toContain('<html lang="' + locale + '"')
    expect(body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1]).toContain(text)
    return { html, body, docs, contact: await get(prefix + '/contact') }
  }

  const first = fixture(baseUrl)
  const homeId = first.site.pages.find((page) => page.type === 'HOME')?.id
  if (!homeId) throw new Error('Missing home page')
  const release = renderer.compileStaticSiteRelease(first)
  const snapshot = structuredClone(release)
  await publish(first, release)
  const original = await pointer()
  const before = { en: await followGuide('en', oldPath), 'zh-CN': await followGuide('zh-CN', oldPath) }

  // Change only the guide route. The page link and the global navigation stay byte-for-byte the same.
  const next: CompileInput = {
    ...first,
    releaseId: 'guide-v2',
    site: { ...first.site, pages: first.site.pages.map((page) => (page.id === guideId ? { ...page, route: newPath } : page)) },
  }
  const result = compileIncrementalSiteRelease(release, first, next, renderer.fullBlockRegistry)
  const affected = [homeId, guideId]
  const unrelated = first.site.pages.map((page) => page.id).filter((id) => !affected.includes(id))
  expect(result.mode).toBe('INCREMENTAL')
  expect([...result.recompiledPageIds].sort()).toEqual(affected.sort())
  expect([...result.reusedPageIds].sort()).toEqual(unrelated.sort())
  expect(result.artifact).toEqual(renderer.compileStaticSiteRelease(next))
  expect(release).toEqual(snapshot)
  expect(await pointer()).toEqual(original)
  for (const locale of ['en', 'zh-CN'] as const) expect(await followGuide(locale, oldPath)).toEqual(before[locale])

  await publish(next, result.artifact)
  for (const locale of ['en', 'zh-CN'] as const) {
    const current = await followGuide(locale, newPath)
    expect(current.contact).toBe(before[locale].contact)
    expect(current.docs.filter((doc) => doc.id !== locale + ':' + guideId)).toEqual(before[locale].docs.filter((doc) => doc.id !== locale + ':' + guideId))
  }
  expect(network).not.toHaveBeenCalled()
})
