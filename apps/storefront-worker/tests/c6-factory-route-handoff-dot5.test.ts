// C6-01/08/12, C7-03, C9-01. Keep the template configured throughout:
// a merchant page wins at the same address only while that page is present.
// These are local release artifacts, not an admin publication or a CDN deployment.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c6000000-0000-4000-8000-000000000951'
const trustLevel = 'T1'
const invitation = { en: 'Winter open house: visit the assembly line.', 'zh-CN': '冬季开放日：参观装配线。' }
const workshop = 'Assembly workshop A'
const buyerPages: CompileInput['buyerPages'] = {
  factory: {
    confirmedMetrics: [{ label: 'Assembly lines', value: '3', detail: workshop }],
    qcStages: [{ title: 'IQC', description: 'Inspect incoming parts.' }],
    certifications: [],
  },
  downloadsFaq: { downloads: [], faqs: [{ question: 'When can I visit?', answer: 'Weekdays.' }] },
}

function announcement(text: string) {
  return {
    root: { props: { title: text } },
    content: [{ type: 'RichText', props: { id: 'tour', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
  }
}
const openDay = {
  id: 'c6000000-0000-4000-8000-000000000952',
  type: 'CUSTOM' as const,
  route: '/factory',
  document: { schemaVersion: 1, locales: { en: announcement(invitation.en), 'zh-CN': announcement(invitation['zh-CN']) } },
}

type Edition = { input: CompileInput; artifact: CompiledReleaseArtifact; specVersion: number }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('hands the same factory links to a temporary page, back to B07, and back to the precise historical release', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-14T05:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, siteEngine } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'factory-tour')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  const renderer = createStaticSiteRenderer()
  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    blockRegistry: renderer.fullBlockRegistry,
    now,
  })
  const demo = buildDemoCompileInput()
  function compile(specVersion: 1 | 2 | 3, previous?: Edition): Edition {
    const site = specVersion === 2 ? { ...demo.site, pages: [...demo.site.pages, openDay] } : demo.site
    const input: CompileInput = { ...demo, site, buyerPages, tenantId, releaseId: 'factory-' + specVersion, baseUrl, trustLevel, today: '2026-12-14' }
    const full = renderer.compileStaticSiteRelease(input)
    if (!previous) return { input, artifact: full, specVersion }
    const delta = compileIncrementalSiteRelease(previous.artifact, previous.input, input, renderer.fullBlockRegistry)
    // Withdrawing the override dirties no remaining merchant page. B07 still has to reappear.
    expect(delta.mode).toBe('INCREMENTAL')
    expect(delta.recompiledPageIds).toEqual(specVersion === 2 ? [openDay.id] : [])
    expect([...delta.reusedPageIds].sort()).toEqual(demo.site.pages.map((p) => p.id).sort())
    expect(delta.artifact.files).toEqual(full.files)
    return { input, artifact: delta.artifact, specVersion }
  }
  async function publish({ input, artifact, specVersion }: Edition) {
    const result = await manager.publishWithPrewarmAndAutoRollback({
      tenantId,
      hostname,
      trustLevel,
      releaseId: input.releaseId,
      specVersion,
      files: artifact.files,
    })
    expect(result).toMatchObject({ outcome: 'PUBLISHED_LIVE', activeReleaseId: input.releaseId, smokeResult: { passed: true } })
  }
  async function get(path: string, artifact: CompiledReleaseArtifact) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url.href))
    expect(response.status, path).toBe(200)
    const xml = path === '/sitemap.xml'
    expect(response.headers.get('content-type')).toContain(xml ? 'application/xml' : 'text/html')
    const body = await response.text()
    expect(body, path).toBe(artifact.files[xml ? 'sitemap.xml' : path.slice(1) + '/index.html']?.content)
    return body
  }
  async function read({ input, artifact, specVersion }: Edition) {
    const { releaseId } = input
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
    expect(
      manager
        .listRetainedReleases(tenantId)
        .filter((r) => r.status === 'LIVE')
        .map((r) => r.releaseId),
    ).toEqual([releaseId])
    const xml = await get('/sitemap.xml', artifact)
    const pages = []
    for (const locale of ['en', 'zh-CN'] as const) {
      const prefix = locale === 'en' ? '' : '/zh-CN'
      const downloads = await get(prefix + '/downloads', artifact)
      const nav = downloads.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? ''
      const href = nav.match(/<a\b[^>]*\bhref="([^"]*\/factory)"/)?.[1]
      expect(href).toBe(prefix + '/factory')
      if (!href) throw Error('Missing factory link')
      const html = await get(href, artifact)
      expect(html).toContain('<html lang="' + locale + '"')
      expect([...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map((m) => m[1])).toEqual([baseUrl + href])
      expect(xml.split('<loc>' + baseUrl + href + '</loc>')).toHaveLength(2)
      const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
      const isOpen = specVersion === 2
      expect(html.includes('data-buyer-page="B07_FACTORY_CAPABILITIES"')).toBe(!isOpen)
      expect(main).toContain(isOpen ? invitation[locale] : workshop)
      expect(main).not.toContain(isOpen ? workshop : invitation[locale])
      pages.push(html)
    }
    return pages
  }

  const normal = compile(1)
  await publish(normal)
  const baseline = await read(normal)
  const temporary = compile(2, normal)
  expect(await read(normal)).toEqual(baseline)
  await publish(temporary)
  const announcementPages = await read(temporary)
  const withdrawn = compile(3, temporary)
  expect(await read(temporary)).toEqual(announcementPages)
  await publish(withdrawn)
  expect(await read(withdrawn)).toEqual(baseline)

  const history = () =>
    manager
      .listRetainedReleases(tenantId)
      .map((r) => r.releaseId)
      .sort()
  const ids = [normal, temporary, withdrawn].map((r) => r.input.releaseId)
  expect(history()).toEqual(ids)
  const restored = await manager.rollbackToHistoricalRelease({ tenantId, targetReleaseId: temporary.input.releaseId, trustLevel })
  expect(restored.activeReleaseId).toBe(temporary.input.releaseId)
  expect(history()).toEqual(ids)
  expect(await read(temporary)).toEqual(announcementPages)
  expect(network).not.toHaveBeenCalled()
})
