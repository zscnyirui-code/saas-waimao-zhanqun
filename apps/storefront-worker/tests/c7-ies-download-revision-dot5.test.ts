// B4-06, C2-04, C1-01/05, C7-01/02/03. Explicitly package synthetic text fixtures alongside
// renderer output. This does not validate photometry or imply automatic attachment ingestion.
import { createHash } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c7000000-0000-4000-8000-000000000706'
const pageId = 'c7000000-0000-4000-8000-000000000707'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const now = () => new Date('2026-12-13T12:00:00.000Z')

function fixture(model: string, revision: number) {
  const content = 'Synthetic IES reference only\r\nModel: ' + model + '\r\nRevision: ' + revision + '\r\n'
  const digest = createHash('sha256').update(content).digest('hex').slice(0, 16)
  const path = 'photometry/' + model + '.' + digest + '.ies'
  return { model, path, content }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps both download pages on the live photometry files until republication, then replaces only lamp A', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external fetch in the downloads fixture')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, siteEngine } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'photometry-library')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  const builder = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    blockRegistry: renderer.fullBlockRegistry,
    now,
  })
  const navigation = (hasEngineeringDownloads: boolean) =>
    builder
      .planSiteNavigationTree({
        companyType: 'MANUFACTURER',
        productCount: 2,
        hasOemCapability: false,
        hasEngineeringDownloads,
      })
      .filter((node) => node.pageType === 'DOWNLOADS')
  expect(navigation(false)).toEqual([])
  const planned = navigation(true)
  expect(planned).toHaveLength(1)
  const downloads = planned[0]
  if (!downloads) throw new Error('Missing downloads page')
  const { route, pageType, labelEn, labelZh } = downloads
  const label = { en: labelEn, 'zh-CN': labelZh }
  expect(label).toEqual({ en: 'Downloads', 'zh-CN': '资料下载' })
  const original = fixture('Panel-A', 1)
  const replacement = fixture('Panel-A', 2)
  const unchanged = fixture('Track-B', 1)
  expect(original.path).not.toBe(replacement.path)

  function compile(releaseId: string, lampA: typeof original) {
    const demo = buildDemoCompileInput()
    const documents = [lampA, unchanged]
    function page(locale: Locale) {
      const items = documents.map(({ model, path }) => ({
        title: model + (locale === 'en' ? ' photometry' : ' 配光文件'),
        fileType: 'IES',
        link: { kind: 'url', href: baseUrl + '/' + path },
      }))
      const content = [{ type: 'DownloadList', props: { id: 'photometry', _v: 1, title: label[locale], items } }]
      return { root: { props: { title: label[locale] } }, content }
    }
    const pages = [...demo.site.pages]
    pages.push({ id: pageId, type: pageType, route, document: { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } } })
    const settings = demo.site.settings
    const nav = [...settings.header.nav]
    nav.push({ label, link: { kind: 'page', pageId } })
    const compiled = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      releaseId,
      baseUrl,
      today: now().toISOString().slice(0, 10),
      site: { pages, settings: { ...settings, header: { ...settings.header, nav } } },
    })
    const files = { ...compiled.files }
    for (const { path, content } of documents) files[path] = { content, contentType: 'application/octet-stream' }
    return { tenantId, releaseId, trustLevel: demo.trustLevel, files }
  }

  async function html(path: string, locale: Locale) {
    const response = await worker.fetch(new Request(baseUrl + path))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const text = await response.text()
    expect(text).toContain('<html lang="' + locale + '"')
    return text
  }

  async function followLinks(releaseId: string, lampA: typeof original, absent: typeof original) {
    expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
    const snapshots = []
    for (const locale of locales) {
      const home = await html(locale === 'en' ? '/' : '/zh-CN', locale)
      const nav = home.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? ''
      const links = [...nav.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].filter((match) => match[2] === label[locale])
      expect(links.map((match) => match[1])).toEqual([locale === 'en' ? '/downloads' : '/zh-CN/downloads'])
      const listing = await html(links[0]?.[1] ?? '', locale)
      expect(listing).not.toContain(absent.path)
      snapshots.push(listing)
      const section = listing.match(/<section\b[^>]*id="photometry"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? ''
      const entries = [...section.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
      expect(entries).toHaveLength(2)
      for (const document of [lampA, unchanged]) {
        const title = document.model + (locale === 'en' ? ' photometry (IES)' : ' 配光文件 (IES)')
        const target = entries.find((entry) => entry[2] === title)?.[1]
        expect(target, title).toBe(baseUrl + '/' + document.path)
        if (!target) throw new Error('Missing link: ' + title)
        const file = await worker.fetch(new Request(target))
        expect(file.status, title).toBe(200)
        expect(file.headers.get('content-type')).toBe('application/octet-stream')
        expect(file.headers.get('cache-control')).toContain('immutable')
        const bytes = new Uint8Array(await file.arrayBuffer())
        expect(bytes).toEqual(new TextEncoder().encode(document.content))
        expect(target).toContain('.' + createHash('sha256').update(bytes).digest('hex').slice(0, 16) + '.ies')
      }
    }
    const missing = await worker.fetch(new Request(baseUrl + '/' + absent.path))
    expect(missing.status).toBe(404)
    return snapshots
  }

  await siteEngine.publishStaticRelease(compile('lamp-v1', original))
  const prior = await followLinks('lamp-v1', original, replacement)
  const next = compile('lamp-v2', replacement)
  expect(await followLinks('lamp-v1', original, replacement)).toEqual(prior)
  await siteEngine.publishStaticRelease(next)
  await followLinks('lamp-v2', replacement, original)
  expect(network).not.toHaveBeenCalled()
})
