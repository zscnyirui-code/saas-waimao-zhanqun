// C5-09 / C1-04 / C6-08. A merchant-configured static empty state, not a
// query evaluator. Check the published links and the pages they actually reach.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c5000000-0000-4000-8000-000000000501'
const compareId = 'c5000000-0000-4000-8000-000000000502'
const emptyPath = '/retired-series'
const comparePath = '/replacement-guide'
const copy = {
  en: {
    title: 'Series not found',
    suffix: 'work light',
    action: 'Compare replacements',
    feature: 'Mount',
    variants: ['Clip', 'Clamp', 'Base'],
    search: 'Browse work lights',
  },
  'zh-CN': { title: '未找到该系列', suffix: '工作灯', action: '对比替代型号', feature: '固定方式', variants: ['背夹', '夹钳', '底座'], search: '浏览工作灯' },
} as const
type Lang = keyof typeof copy
const first = { releaseId: 'old-catalogue', specVersion: 1, primary: 'en', sibling: 'zh-CN', model: 'WL-20+', mount: 0 } as const
const next = { releaseId: 'new-catalogue', specVersion: 2, primary: 'zh-CN', sibling: 'en', model: 'WL-25+', mount: 1 } as const
type Edition = typeof first | typeof next

function pages(v: Edition) {
  function empty(lang: Lang) {
    const { title, action, suffix } = copy[lang]
    return {
      root: { props: { title } },
      content: [
        {
          type: 'Catalog',
          props: {
            id: 'unavailable',
            _v: 1,
            _variant: 'no-results',
            title,
            query: 'WL-10',
            items: [],
            reviews: [],
            filterGroups: [],
            totalCount: 0,
            suggestions: [v.model + ' ' + suffix],
            emptyAction: { label: action, link: { kind: 'page', pageId: compareId } },
          },
        },
      ],
    }
  }
  function search(lang: Lang) {
    const title = copy[lang].search
    return {
      root: { props: { title } },
      content: [{ type: 'Hero', props: { id: 'guide', _v: 1, headline: title, subheadline: v.model, align: 'start', media: { kind: 'none' } } }],
    }
  }
  function comparison(lang: Lang) {
    const { action, feature, variants } = copy[lang]
    return {
      root: { props: { title: action } },
      content: [
        {
          type: 'ComparisonTable',
          props: {
            id: 'compare',
            _v: 2,
            title: action,
            columns: [v.model, 'WL-40'],
            highlightRecommended: false,
            showUnitRow: false,
            rows: [{ feature, values: [variants[v.mount], variants[2]] }],
          },
        },
      ],
    }
  }
  function custom(id: string, route: string, render: (lang: Lang) => unknown) {
    return { type: 'CUSTOM' as const, id, route, document: { schemaVersion: 1, locales: { en: render('en'), 'zh-CN': render('zh-CN') } } }
  }
  return [
    custom('c5000000-0000-4000-8000-000000000503', emptyPath, empty),
    custom('c5000000-0000-4000-8000-000000000504', '/search', search),
    custom(compareId, comparePath, comparison),
  ]
}

function link(html: string, label: string, from: string) {
  const matches = [...html.matchAll(/<a\b[^>]*\shref="([^"]+)"[^>]*>([^<]*)<\/a>/g)].filter((m) => m[2] === label)
  expect(matches, label).toHaveLength(1)
  const href = matches[0]?.[1]
  if (!href) throw Error('Missing destination for ' + label)
  return new URL(href, from)
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('restores the prior default language, model suggestion and comparison after a local catalogue rollback', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('No external requests')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  const { adapters, siteEngine } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'guide-light')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })
  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    storage: adapters.storage,
    edgeKv: adapters.edgeKv,
    blockRegistry: renderer.fullBlockRegistry,
  })
  const trustLevel = 'T1'
  async function publish(v: Edition) {
    const demo = buildDemoCompileInput()
    const settings = { ...demo.site.settings, defaultLocale: v.primary }
    const site = { settings, pages: [...demo.site.pages, ...pages(v)] }
    const { releaseId, specVersion } = v
    const { files } = renderer.compileStaticSiteRelease({ ...demo, site, tenantId, releaseId, baseUrl, trustLevel })
    const res = await manager.publishWithPrewarmAndAutoRollback({ tenantId, hostname, trustLevel, releaseId, specVersion, servingState: 'NORMAL', files })
    expect(res).toMatchObject({ outcome: 'PUBLISHED_LIVE', activeReleaseId: releaseId, smokeResult: { passed: true } })
  }
  async function read(url: URL, lang: Lang) {
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url.href))
    expect(response.status, url.href).toBe(200)
    expect(response.headers.has('location')).toBe(false)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html).toContain('<html lang="' + lang + '"')
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    const switcher = html.match(/<div\b[^>]*data-lang-switcher="true"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? ''
    return { main, switcher }
  }
  async function snapshot(v: Edition, other: Edition) {
    const live = manager.listRetainedReleases(tenantId).filter((r) => r.status === 'LIVE')
    expect(live.map((r) => r.releaseId)).toEqual([v.releaseId])
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId: v.releaseId })
    const result = []
    const root = new URL(emptyPath, baseUrl)
    let start = root
    for (const lang of [v.primary, v.sibling]) {
      const { title, search, action, suffix, feature, variants } = copy[lang]
      const prefix = lang === v.primary ? '' : '/' + lang
      expect(start.href).toBe(baseUrl + prefix + emptyPath)
      const { main, switcher } = await read(start, lang)
      expect(main).toContain('<h2>' + title + '</h2>')
      expect(main).toContain('WL-10')
      expect(main).not.toContain(other.model)
      const term = v.model + ' ' + suffix
      const suggestion = link(main, term, start.href)
      expect(suggestion.pathname).toBe(prefix + '/search')
      // Parsing the actual href catches '+' being interpreted as a space.
      expect([...suggestion.searchParams.entries()]).toEqual([['q', term]])
      const landing = await read(suggestion, lang)
      expect(landing.main).toContain('<h1>' + search + '</h1>')
      expect(landing.main).toContain(v.model)
      expect(landing.main).not.toContain(other.model)
      const guide = link(main, action, start.href)
      expect(guide.href).toBe(baseUrl + prefix + comparePath)
      const table = await read(guide, lang)
      expect(table.main).toContain('<h2>' + action + '</h2>')
      expect(table.main).not.toContain(other.model)
      const columns = [...table.main.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((m) => m[1])
      expect(columns.slice(1)).toEqual([v.model, 'WL-40'])
      const values = [...table.main.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td><td>([^<]+)<\/td>/g)]
      expect(values.map((m) => m.slice(1))).toEqual([[feature, variants[v.mount], variants[2]]])
      result.push([start.href, main, suggestion.href, landing.main, guide.href, table.main])
      const target = lang === v.primary ? v.sibling : v.primary
      start = link(switcher, target.toUpperCase(), start.href)
    }
    expect(start.href).toBe(root.href)
    return result
  }
  await publish(first)
  const original = await snapshot(first, next)
  await publish(next)
  await snapshot(next, first)
  // The manager may republish the stored files internally; no caller-supplied reconstruction.
  const restored = await manager.rollbackToHistoricalRelease({ tenantId, targetReleaseId: first.releaseId, trustLevel })
  expect(restored.activeReleaseId).toBe(first.releaseId)
  expect(await snapshot(first, next)).toEqual(original)
  expect(network).not.toHaveBeenCalled()
})
