// C6-08/C7-03: a retained release must restore both its old-address mapping and its page.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c6000000-0000-4000-8000-000000000008'
const legacy = '/old-guide'
const first = { releaseId: 'guide-v1', specVersion: 1, route: '/guide-one', text: 'Compare the original reflector samples.' }
const second = { releaseId: 'guide-v2', specVersion: 2, route: '/guide-two', text: 'Review the revised mounting drawings.' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('follows the same old URL through two releases and a historical rollback in the buyer Worker', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('This fixture only serves local Worker requests')
  })
  vi.stubGlobal('fetch', external)

  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'guide-history')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()
  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    blockRegistry: renderer.fullBlockRegistry,
  })

  async function publish({ releaseId, specVersion, route, text }: typeof first) {
    const demo = buildDemoCompileInput()
    const en = {
      root: { props: { title: 'Installation guide' } },
      content: [{ type: 'RichText', props: { id: 'guide-copy', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
    }
    const guide = {
      type: 'CUSTOM' as const,
      id: 'c6000000-0000-4000-8000-000000000809',
      route,
      document: { schemaVersion: 1, locales: { en } },
    }
    const site = { ...demo.site, pages: [...demo.site.pages, guide] }
    const { files } = renderer.compileStaticSiteRelease({ ...demo, site, tenantId, releaseId, baseUrl, trustLevel: 'T1' })
    const result = await manager.publishWithPrewarmAndAutoRollback({
      tenantId,
      hostname,
      releaseId,
      specVersion,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      redirectMap: { [legacy]: route },
      files,
    })
    expect(result).toMatchObject({ outcome: 'PUBLISHED_LIVE', activeReleaseId: releaseId, smokeResult: { passed: true } })
  }

  async function checkBuyer(current: typeof first, other: typeof first) {
    const live = manager.listRetainedReleases(tenantId).filter((r) => r.status === 'LIVE')
    expect(live.map((r) => r.releaseId)).toEqual([current.releaseId])
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId: current.releaseId })
    const redirect = await worker.fetch(new Request(baseUrl + legacy))
    expect(redirect.status).toBe(301)
    const location = redirect.headers.get('location')
    expect(location).toBe(baseUrl + current.route)
    if (!location) throw new Error('Missing redirect target')
    const response = await worker.fetch(new Request(location))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    expect(html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]).toContain(current.text)
    expect(html).not.toContain(other.text)
    const canonicals = (html.match(/<link\b[^>]*>/gi) ?? []).filter((tag) => /\srel=["']canonical["']/i.test(tag))
    expect(canonicals.map((tag) => /\shref=["']([^"']+)["']/i.exec(tag)?.[1])).toEqual([location])
    expect((await worker.fetch(new Request(baseUrl + other.route))).status).toBe(404)
  }

  await publish(first)
  await checkBuyer(first, second)
  await publish(second)
  await checkBuyer(second, first)

  // The caller supplies only the historical ID and context. The manager may internally rewrite stored files.
  const rollback = await manager.rollbackToHistoricalRelease({ tenantId, targetReleaseId: first.releaseId, trustLevel: 'T1' })
  expect(rollback.activeReleaseId).toBe(first.releaseId)
  await checkBuyer(first, second)
  expect(external).not.toHaveBeenCalled()
})
