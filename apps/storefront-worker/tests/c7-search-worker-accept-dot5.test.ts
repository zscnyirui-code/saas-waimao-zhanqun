// C7-02/03/10: read the published files through the local Worker, not directly from the compiler.
// This checks the origin response, not a browser cache, a CDN or external search engine indexing.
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

const tenantId = 'c7000000-0000-4000-8000-000000000007'
const prefix = '灯'.repeat(216)
const original = prefix + '𠮷灯具示例'
const replacement = '更新后的中文条款示例'
const english = 'Sample terms for the English catalogue.'

function paragraph(title: string, text: string, noindex: boolean) {
  return {
    root: { props: { title, noindex } },
    content: [{ type: 'RichText', props: { id: 'terms-copy', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
  }
}

function input(baseUrl: string, releaseId: string, excludeChinese: boolean): CompileInput {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((page) => {
    if (page.type !== 'TERMS') return page
    const locales = {
      en: paragraph('Catalogue terms', english, false),
      'zh-CN': paragraph('示例条款', excludeChinese ? replacement : original, excludeChinese),
    }
    return { ...page, document: { schemaVersion: 1, locales } }
  })
  return { ...demo, tenantId, releaseId, baseUrl, trustLevel: 'T1', site: { ...demo.site, pages } }
}

// Compare the attributes on the same element, independent of attribute order.
function checkPage(html: string, canonical: string, noindex: boolean) {
  const links = (html.match(/<link\b[^>]*>/gi) ?? []).filter((tag) => /\brel=["']canonical["']/i.test(tag))
  expect(links.map((tag) => /\bhref=["']([^"']+)["']/i.exec(tag)?.[1])).toEqual([canonical])
  const robots = (html.match(/<meta\b[^>]*>/gi) ?? []).filter((tag) => /\bname=["']robots["']/i.test(tag))
  expect(robots).toHaveLength(1)
  const directives = /\bcontent=["']([^"']+)["']/i
    .exec(robots[0] ?? '')?.[1]
    ?.toLowerCase()
    .split(/[,\s]+/)
  expect(directives).toContain(noindex ? 'noindex' : 'index')
  expect(directives).not.toContain(noindex ? 'index' : 'noindex')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('publishes a Unicode search hit, then removes only its noindex translation from the Worker index and sitemap', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('External fetch is not part of this fixture')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-terms')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()
  async function publish(version: CompileInput, artifact: CompiledReleaseArtifact) {
    const { releaseId, trustLevel, servingState } = version
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel, servingState, files: artifact.files })
    expect(await runtime.adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
  }
  async function get(path: string, contentType: string) {
    const response = await worker.fetch(new Request(baseUrl + path))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain(contentType)
    return response.text()
  }
  async function index(locale: 'en' | 'zh-CN') {
    const docs = JSON.parse(await get('/search-index.' + locale + '.json', 'application/json')) as SearchIndexDocument[]
    expect(docs.length).toBeGreaterThan(0)
    expect(docs.every((doc) => doc.locale === locale)).toBe(true)
    return docs
  }
  async function locations() {
    const xml = await get('/sitemap.xml', 'application/xml')
    return Array.from(xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g), (match) => match[1])
  }

  const v1 = input(baseUrl, 'catalogue-v1', false)
  const terms = v1.site.pages.find((page) => page.type === 'TERMS')
  if (!terms) throw new Error('Demo site is missing its terms page')
  const previous = renderer.compileStaticSiteRelease(v1)
  await publish(v1, previous)
  const zh = await index('zh-CN')
  const en = await index('en')
  const chinese = zh.find((doc) => doc.id === 'zh-CN:' + terms.id)
  const sibling = en.find((doc) => doc.id === 'en:' + terms.id)
  if (!chinese || !sibling) throw new Error('Both translations must initially be searchable')
  expect(chinese.route).toBe('/zh-CN/terms')
  expect(chinese.excerpt).toBe(prefix + '...')
  expect(sibling).toMatchObject({ route: '/terms', excerpt: english })
  const priorPage = await get(chinese.route, 'text/html')
  checkPage(priorPage, baseUrl + chinese.route, false)
  expect(priorPage).toContain(original)
  expect(await locations()).toEqual(expect.arrayContaining([baseUrl + chinese.route, baseUrl + sibling.route]))

  const v2 = input(baseUrl, 'catalogue-v2', true)
  const next = compileIncrementalSiteRelease(previous, v1, v2, renderer.fullBlockRegistry)
  expect(next.mode).toBe('INCREMENTAL')
  expect(next.recompiledPageIds).toEqual([terms.id])
  await publish(v2, next.artifact)
  // Reuse exactly the original URLs. A hidden translation is not a deleted page.
  const remaining = await index('zh-CN')
  expect(remaining).toEqual(zh.filter((doc) => doc.id !== chinese.id))
  expect(remaining.some((doc) => doc.route === chinese.route)).toBe(false)
  expect(await index('en')).toEqual(en)
  const sitemap = await locations()
  expect(sitemap).not.toContain(baseUrl + chinese.route)
  expect(sitemap).toContain(baseUrl + sibling.route)
  const direct = await get(chinese.route, 'text/html')
  checkPage(direct, baseUrl + chinese.route, true)
  expect(direct).toContain(replacement)
  expect(direct).not.toContain(original)
  const visible = await get(sibling.route, 'text/html')
  checkPage(visible, baseUrl + sibling.route, false)
  expect(visible).toContain(english)
  expect(network).not.toHaveBeenCalled()
})
