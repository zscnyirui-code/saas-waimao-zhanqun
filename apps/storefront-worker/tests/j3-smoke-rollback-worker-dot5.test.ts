// J3 / C6-09 / runbook 01: the inspector reads the actual local buyer routes.
// This checks a site release, not a server deployment, CDN invalidation or external paging.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const contact = '/zh-CN/contact'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('restores buyer pages when a published candidate has a healthy home but a missing contact page, then accepts the repair', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external requests in the local rollout drill')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()
  const audit = growthOps.auditLedger
  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    blockRegistry: renderer.fullBlockRegistry,
    audit,
  })

  function shop(tenantId: string, label: string) {
    const hostname = siteEngine.allocatePlatformSubdomain(tenantId, label)
    expect(hostname).toMatch(/\.test$/)
    return { tenantId, hostname, baseUrl: 'https://' + hostname }
  }
  const a = shop('c6000000-0000-4000-8000-000000000091', 'cedar-inquiries')
  const b = shop('c6000000-0000-4000-8000-000000000092', 'birch-inquiries')

  async function read(hostname: string, path: string) {
    const response = await worker.fetch(new Request('https://' + hostname + path))
    return { status: response.status, html: await response.text() }
  }
  async function snapshot({ tenantId, hostname }: typeof a, releaseId: string) {
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    expect(pointer).toMatchObject({ tenantId, hostname, releaseId })
    const home = await read(hostname, '/')
    const inquiry = await read(hostname, contact)
    for (const page of [home, inquiry]) {
      expect(page.status).toBe(200)
      expect(page.html.match(/<title>(.*?)<\/title>/i)?.[1]).toContain(releaseId)
    }
    expect(inquiry.html).toContain('提交询盘')
    return { home, inquiry, pointer, events: audit.queryForTenant(tenantId) }
  }

  async function publish(site: typeof a, releaseId: string, specVersion: number, omitContact = false) {
    const { tenantId, hostname, baseUrl } = site
    const demo = buildDemoCompileInput()
    const titleTemplate = { en: '%s · ' + releaseId, 'zh-CN': releaseId + ' · %s' }
    const settings = { ...demo.site.settings, seo: { ...demo.site.settings.seo, titleTemplate } }
    const compiled = renderer.compileStaticSiteRelease({ ...demo, site: { ...demo.site, settings }, tenantId, baseUrl, releaseId, trustLevel: 'T1' })
    const files = { ...compiled.files }
    if (omitContact) {
      // Omit one artifact in this package only. No changes to stored objects or edge routes.
      expect(files['zh-CN/contact/index.html']?.content).toContain('提交询盘')
      delete files['zh-CN/contact/index.html']
    }
    return manager.publishWithPrewarmAndAutoRollback({
      tenantId,
      hostname,
      releaseId,
      specVersion,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      files,
      customSmokeInspector: async (host) => {
        expect(host).toBe(hostname)
        expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
        const home = await read(host, '/')
        const inquiry = await read(host, contact)
        expect(home.status).toBe(200)
        expect(home.html).toContain(releaseId)
        const checkedPaths = ['/', contact]
        if (inquiry.status !== 200) return { checkedPaths, passed: false, failedReason: contact + ' HTTP ' + inquiry.status }
        expect(inquiry.html).toContain('提交询盘')
        return { checkedPaths, passed: true }
      },
    })
  }

  const healthy = { outcome: 'PUBLISHED_LIVE', alertEmitted: false, smokeResult: { passed: true, checkedPaths: ['/', contact] } }
  expect(await publish(a, 'cedar-v1', 1)).toMatchObject(healthy)
  expect(await publish(b, 'birch-v1', 1)).toMatchObject(healthy)
  const original = await snapshot(a, 'cedar-v1')
  const peer = await snapshot(b, 'birch-v1')
  const failure = '/zh-CN/contact HTTP 404'
  expect(await publish(a, 'cedar-v2', 2, true)).toMatchObject({
    outcome: 'AUTO_ROLLED_BACK',
    activeReleaseId: 'cedar-v1',
    alertEmitted: true,
    smokeResult: { passed: false, checkedPaths: ['/', contact], failedReason: failure },
    retainedReleaseIds: ['cedar-v1'],
  })
  const restored = await snapshot(a, 'cedar-v1')
  expect(restored.pointer).toEqual(original.pointer)
  expect(restored.home).toEqual(original.home)
  expect(restored.inquiry).toEqual(original.inquiry)
  expect(restored.events.slice(original.events.length)).toMatchObject([
    {
      action: 'site.publish_auto_rollback',
      actorKind: 'SYSTEM',
      targetType: 'site_release',
      targetId: 'cedar-v2',
      safeMetadata: { rolledBackToReleaseId: 'cedar-v1', failedReason: failure },
    },
  ])
  expect(await snapshot(b, 'birch-v1')).toEqual(peer)

  expect(await publish(a, 'cedar-v3', 3)).toMatchObject({ ...healthy, activeReleaseId: 'cedar-v3' })
  const fixed = await snapshot(a, 'cedar-v3')
  expect(fixed.events.at(-1)).toMatchObject({ action: 'site.release_published', targetId: 'cedar-v3', safeMetadata: { previousReleaseId: 'cedar-v1' } })
  expect(manager.listRetainedReleases(a.tenantId).map((r) => [r.releaseId, r.status])).toEqual([
    ['cedar-v1', 'SUPERSEDED'],
    ['cedar-v3', 'LIVE'],
  ])
  expect(await snapshot(b, 'birch-v1')).toEqual(peer)
  expect(audit.verifyChainIntegrity().intact).toBe(true)
  expect(network).not.toHaveBeenCalled()
})
