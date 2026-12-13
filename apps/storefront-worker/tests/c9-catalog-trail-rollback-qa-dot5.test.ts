// C9-01/02, C6-08/12, C7-03. Indexability is not reachability: the parent
// collection remains usable and only the page's search annotation is withdrawn.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import {
  type CompiledReleaseArtifact,
  type CompileInput,
  compileIncrementalSiteRelease,
  createStaticSiteRenderer,
  type SearchIndexDocument,
} from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c9000000-0000-4000-8000-000000000921'
const parentId = 'c9000000-0000-4000-8000-000000000922'
const modelId = 'c9000000-0000-4000-8000-000000000923'
const words = {
  en: { home: 'Shop home', parent: 'Reading lights', model: 'Desk light DL-72', prefix: '' },
  'zh-CN': { home: '商店首页', parent: '阅读灯系列', model: '台灯 DL-72', prefix: '/zh-CN' },
}
type Lang = keyof typeof words

function edition(baseUrl: string, releaseId: string, noindex: boolean): CompileInput {
  const demo = buildDemoCompileInput()
  function directory(lang: Lang) {
    const { parent: title, model: name } = words[lang]
    const items = [{ id: modelId, name, link: { kind: 'page', pageId: modelId } }]
    return {
      root: { props: { title, noindex } },
      content: [
        {
          type: 'Catalog',
          props: { id: 'directory', _v: 1, _variant: 'list-view', title, totalCount: 1, items, filterGroups: [], reviews: [], suggestions: [] },
        },
      ],
    }
  }
  function detail(lang: Lang) {
    const { home, parent, model } = words[lang]
    const items = [{ label: parent, link: { kind: 'page', pageId: parentId } }, { label: model }]
    return {
      root: { props: { title: model } },
      content: [
        { type: 'Breadcrumb', props: { id: 'series-trail', _v: 1, homeLabel: home, items } },
        { type: 'Hero', props: { id: 'model', _v: 1, headline: model, align: 'start', media: { kind: 'none' } } },
      ],
    }
  }
  function page(id: string, route: string, build: (lang: Lang) => unknown) {
    return { type: 'CUSTOM' as const, id, route, document: { schemaVersion: 1, locales: { en: build('en'), 'zh-CN': build('zh-CN') } } }
  }
  const pages = [...demo.site.pages, page(parentId, '/reading', directory), page(modelId, '/reading/dl-72', detail)]
  return { ...demo, tenantId, baseUrl, releaseId, trustLevel: 'T1', site: { ...demo.site, pages } }
}

function trail(html: string, lang: Lang, indexed: boolean) {
  const { home, parent, model, prefix } = words[lang]
  const nav = html.match(/<nav\b[^>]*\bid="series-trail"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? ''
  const steps = [...nav.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1] ?? '')
  expect(steps.map((s) => s.replace(/<[^>]+>/g, ''))).toEqual([home, parent, model])
  if (indexed) {
    expect(nav).toContain('itemtype="https://schema.org/BreadcrumbList"')
    expect(steps.map((s) => s.match(/itemprop="position" content="(\d+)"/)?.[1])).toEqual(['1', '2', '3'])
    expect(steps.map((s) => s.match(/itemprop="name">([^<]+)</)?.[1])).toEqual([home, parent, model])
    expect(steps.map((s) => s.includes('itemprop="item"'))).toEqual([true, true, false])
  } else {
    expect(nav).not.toMatch(/itemprop|itemscope|itemtype/)
  }
  const links = [...nav.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map((m) => m[1])
  expect(links).toEqual([prefix || '/', prefix + '/reading'])
  const [homeHref, parentHref] = links
  if (!homeHref || !parentHref) throw Error('Missing visible trail links')
  return { homeHref, parentHref }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps both catalogue round trips working when the parent leaves search, and restores the old annotated release', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw Error('Local fixture only')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  const { adapters, siteEngine } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'reading-lights')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })
  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    blockRegistry: renderer.fullBlockRegistry,
  })
  async function publish(input: CompileInput, artifact: CompiledReleaseArtifact, specVersion: number) {
    const { releaseId, trustLevel, servingState } = input
    const result = await manager.publishWithPrewarmAndAutoRollback({
      tenantId,
      hostname,
      trustLevel,
      servingState,
      releaseId,
      specVersion,
      files: artifact.files,
    })
    expect(result).toMatchObject({ outcome: 'PUBLISHED_LIVE', activeReleaseId: releaseId, smokeResult: { passed: true } })
  }
  async function get(path: string, mime: string) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url.href))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain(mime)
    return response.text()
  }
  async function page(path: string, lang: Lang, indexed: boolean) {
    const html = await get(path, 'text/html')
    expect(html).toContain('<html lang="' + lang + '"')
    expect(html).toContain('rel="canonical" href="' + baseUrl + path + '"')
    expect(html).toContain('name="robots" content="' + (indexed ? 'index, follow' : 'noindex, nofollow') + '"')
    return html
  }
  async function read(releaseId: string, indexed: boolean) {
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
    expect(
      manager
        .listRetainedReleases(tenantId)
        .filter((r) => r.status === 'LIVE')
        .map((r) => r.releaseId),
    ).toEqual([releaseId])
    const xml = await get('/sitemap.xml', 'application/xml')
    const locations = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
    const results = []
    for (const lang of ['en', 'zh-CN'] as const) {
      const { prefix, model, parent } = words[lang]
      const docs = JSON.parse(await get('/search-index.' + lang + '.json', 'application/json')) as SearchIndexDocument[]
      const hits = docs.filter((d) => d.id === lang + ':' + modelId)
      expect(hits).toHaveLength(1)
      const hit = hits[0]
      if (!hit) throw Error('Model entry missing')
      expect(hit).toMatchObject({ locale: lang, title: model, route: prefix + '/reading/dl-72' })
      const detail = await page(hit.route, lang, true)
      expect(detail).toContain('<h1>' + model + '</h1>')
      const { homeHref, parentHref } = trail(detail, lang, indexed)
      await page(homeHref, lang, true)
      const directory = await page(parentHref, lang, indexed)
      expect(directory).toContain('<h2>' + parent + '</h2>')
      const row = directory.match(/<article\b[^>]*\bcatalog-list-item\b[^>]*>([\s\S]*?)<\/article>/)?.[1] ?? ''
      expect(row).toContain('<h3>' + model + '</h3>')
      const returnHref = row.match(/<a\b[^>]*\bhref="([^"]+)"/)?.[1]
      if (!returnHref) throw Error('Missing catalogue detail link')
      expect(returnHref).toBe(hit.route)
      expect(await page(returnHref, lang, true)).toBe(detail)
      const entries = docs.filter((d) => d.id === lang + ':' + parentId || d.route === parentHref)
      expect(entries).toHaveLength(indexed ? 1 : 0)
      if (indexed) expect(entries[0]).toMatchObject({ id: lang + ':' + parentId, locale: lang, title: parent, route: parentHref })
      expect(locations.filter((url) => url === baseUrl + parentHref)).toHaveLength(indexed ? 1 : 0)
      expect(locations.filter((url) => url === baseUrl + hit.route)).toHaveLength(1)
      results.push({ directory, detail, docs })
    }
    return { xml, results }
  }

  const first = edition(baseUrl, 'trail-indexed', false)
  const baseline = renderer.compileStaticSiteRelease(first)
  await publish(first, baseline, 1)
  const original = await read(first.releaseId, true)
  const next = edition(baseUrl, 'trail-browse-only', true)
  expect(next.site.pages.find((p) => p.id === modelId)).toEqual(first.site.pages.find((p) => p.id === modelId))
  const change = compileIncrementalSiteRelease(baseline, first, next, renderer.fullBlockRegistry)
  expect(change.mode).toBe('INCREMENTAL')
  expect([...change.recompiledPageIds].sort()).toEqual([parentId, modelId])
  expect(change.artifact).toEqual(renderer.compileStaticSiteRelease(next))
  expect(await read(first.releaseId, true)).toEqual(original)
  await publish(next, change.artifact, 2)
  await read(next.releaseId, false)
  const restored = await manager.rollbackToHistoricalRelease({ tenantId, targetReleaseId: first.releaseId, trustLevel: first.trustLevel })
  expect(restored.activeReleaseId).toBe(first.releaseId)
  expect(await read(first.releaseId, true)).toEqual(original)
  expect(external).not.toHaveBeenCalled()
})
