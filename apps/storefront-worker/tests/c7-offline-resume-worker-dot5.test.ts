// C7-09: buyer-visible availability of two already-published sites, not an ops workflow or a CDN probe.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const pages = [
  { path: '/', lang: 'en', marker: 'Demo storefront (sample content)' },
  { path: '/zh-CN/contact', lang: 'zh-CN', marker: '提交询盘' },
]

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('takes only the selected site offline and restores both original buyer pages without another publication', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('No external requests in this fixture')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })

  async function publish(tenantId: string, name: string) {
    const host = siteEngine.allocatePlatformSubdomain(tenantId, name)
    expect(host).toMatch(/\.test$/)
    const baseUrl = 'https://' + host
    const releaseId = name + '-one'
    const demo = buildDemoCompileInput()
    const titleTemplate = { en: '%s · ' + name, 'zh-CN': name + ' · %s' }
    const settings = { ...demo.site.settings, seo: { ...demo.site.settings.seo, titleTemplate } }
    const site = { ...demo.site, settings }
    const { files } = renderer.compileStaticSiteRelease({ ...demo, site, tenantId, baseUrl, releaseId, trustLevel: 'T1' })
    await siteEngine.publishStaticRelease({ tenantId, releaseId, files, trustLevel: 'T1', servingState: 'NORMAL' })
    const pointer = await adapters.edgeKv.resolveHost(host)
    expect(pointer).toMatchObject({ tenantId, releaseId })
    return { tenantId, name, host, baseUrl, pointer }
  }

  const a = await publish('c7000000-0000-4000-8000-000000000091', 'alpine-lighting')
  const b = await publish('c7000000-0000-4000-8000-000000000092', 'harbor-lighting')
  async function readLive(shop: typeof a) {
    expect(await adapters.edgeKv.resolveHost(shop.host)).toEqual(shop.pointer)
    const snapshots = []
    for (const { path, lang, marker } of pages) {
      const response = await worker.fetch(new Request(shop.baseUrl + path))
      expect(response.status, shop.host + path).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const html = await response.text()
      expect(html.match(/<title>(.*?)<\/title>/i)?.[1]).toContain(shop.name)
      expect(html).toContain('lang="' + lang + '"')
      expect(html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]).toContain(marker)
      snapshots.push({ html, cache: response.headers.get('cache-control'), robots: response.headers.get('x-robots-tag') })
    }
    return snapshots
  }

  const originalA = await readLive(a)
  const originalB = await readLive(b)
  siteEngine.setServingState(a.tenantId, 'OFFLINE')
  expect(await adapters.edgeKv.resolveHost(a.host)).toEqual(a.pointer)
  for (const { path, marker } of pages) {
    const response = await worker.fetch(new Request(a.baseUrl + path))
    expect(response.status, path).toBe(503)
    expect(response.headers.get('cache-control')?.toLowerCase().split(/,\s*/)).toContain('no-store')
    expect(response.headers.get('x-robots-tag')?.toLowerCase().split(/,\s*/)).toContain('noindex')
    const html = await response.text()
    expect(html).toMatch(/temporarily offline/i)
    expect(html).not.toContain(marker)
  }
  expect(await readLive(b)).toEqual(originalB)

  siteEngine.setServingState(a.tenantId, 'NORMAL')
  expect(await readLive(a)).toEqual(originalA)
  expect(await readLive(b)).toEqual(originalB)
  expect(external).not.toHaveBeenCalled()
})
