// C7-03/09, C6-08, C9-01. Trust stays T1; the version's serving state changes.
// Read the origin through the local Worker, not a CDN or a search engine.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c7000000-0000-4000-8000-000000000909'
const trustLevel = 'T1'
const versions = [
  {
    releaseId: 'catalogue-sample',
    specVersion: 1,
    servingState: 'SUBDOMAIN_ONLY_NOINDEX',
    day: '2026-12-10',
    copy: 'Sample catalogue for distributor review.',
  },
  { releaseId: 'catalogue-launch', specVersion: 2, servingState: 'NORMAL', day: '2026-12-11', copy: 'Workshop lights for distributors.' },
  { releaseId: 'catalogue-expanded', specVersion: 3, servingState: 'NORMAL', day: '2026-12-12', copy: 'Workshop and inspection lights for distributors.' },
] as const
type Version = (typeof versions)[number]

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('restores the platform-only noindex release across two live versions, then returns to the latest published catalogue', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('No external requests in this release fixture')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect(adapters.profile).toBe('local')
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'catalogue-return')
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

  async function publish({ releaseId, specVersion, servingState, day, copy }: Version) {
    const demo = buildDemoCompileInput()
    const lead = (title: string, text: string) => ({
      root: { props: { title } },
      content: [{ type: 'RichText', props: { id: 'catalogue-lead', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
    })
    const locales = { en: lead('Distributor catalogue', copy), 'zh-CN': lead('产品目录', '请联系销售团队了解产品详情。') }
    const pages = demo.site.pages.map((page) => (page.type === 'HOME' ? { ...page, document: { schemaVersion: 1, locales } } : page))
    const settings = demo.site.settings
    const { files } = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      baseUrl,
      releaseId,
      servingState,
      trustLevel,
      today: day,
      site: { settings, pages },
    })
    const result = await manager.publishWithPrewarmAndAutoRollback({ tenantId, hostname, releaseId, specVersion, servingState, trustLevel, files })
    expect(result).toMatchObject({ outcome: 'PUBLISHED_LIVE', activeReleaseId: releaseId, smokeResult: { passed: true } })
  }

  async function resource(url: string, type: string, limited: boolean) {
    expect(new URL(url).origin).toBe(baseUrl)
    const get = await worker.fetch(new Request(url))
    const head = await worker.fetch(new Request(url, { method: 'HEAD' }))
    expect([get.status, head.status], url).toEqual([200, 200])
    expect((await head.arrayBuffer()).byteLength, url).toBe(0)
    for (const name of ['content-type', 'x-robots-tag', 'cache-control']) {
      expect(head.headers.get(name), name + ' ' + url).toBe(get.headers.get(name))
    }
    expect(get.headers.get('content-type'), url).toContain(type)
    const cache = get.headers.get('cache-control')
    const ttl = cache?.match(/(?:^|,\s*)max-age=(\d+)\b/)?.[1]
    expect(Number(ttl), url).toBeGreaterThanOrEqual(0)
    expect(Number(ttl), url).toBeLessThan(3600)
    expect(cache).not.toContain('immutable')
    const header = get.headers.get('x-robots-tag')
    const directives = (header ?? '').toLowerCase().split(/[,\s]+/)
    expect(directives.includes('noindex'), url).toBe(limited)
    expect(directives.includes('nofollow'), url).toBe(limited)
    return { body: await get.text(), header, cache }
  }

  async function snapshot({ releaseId, servingState, copy, day }: Version) {
    const live = manager.listRetainedReleases(tenantId).filter((r) => r.status === 'LIVE')
    expect(live.map((r) => r.releaseId)).toEqual([releaseId])
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    expect(pointer).toMatchObject({ tenantId, releaseId, hostname, storagePrefix: 'releases/' + tenantId + '/' + releaseId })
    const limited = servingState === 'SUBDOMAIN_ONLY_NOINDEX'
    const home = await resource(baseUrl + '/', 'text/html', limited)
    const main = home.body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    for (const version of versions) expect(main.includes(version.copy), releaseId).toBe(version.copy === copy)
    const meta = (home.body.match(/<meta\b[^>]*>/g) ?? []).filter((tag) => tag.includes('name="robots"'))
    expect(meta).toHaveLength(1)
    const directives = meta[0]
      ?.match(/content="([^"]+)"/)?.[1]
      ?.split(/[,\s]+/)
      .sort()
    expect(directives).toEqual(limited ? ['nofollow', 'noindex'] : ['follow', 'index'])
    const robots = await resource(baseUrl + '/robots.txt', 'text/plain', limited)
    const lines = robots.body.split(/\r?\n/).map((line) => line.trim())
    expect(lines).toContain('User-agent: *')
    expect(lines).toContain(limited ? 'Disallow: /' : 'Allow: /')
    expect(lines).not.toContain(limited ? 'Allow: /' : 'Disallow: /')
    const links = lines.filter((line) => /^sitemap:/i.test(line)).map((line) => line.replace(/^sitemap:\s*/i, ''))
    expect(links).toEqual(limited ? [] : [baseUrl + '/sitemap.xml'])
    // Not advertising the sitemap is different from removing the static XML.
    const sitemap = await resource(links[0] ?? baseUrl + '/sitemap.xml', 'application/xml', limited)
    const entries = [...sitemap.body.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((match) => match[1] ?? '')
    const urls = entries.map((entry) => entry.match(/<loc>([^<]+)<\/loc>/)?.[1])
    expect(urls.sort()).toEqual(
      ['/', '/contact', '/privacy', '/terms', '/zh-CN', '/zh-CN/contact', '/zh-CN/privacy', '/zh-CN/terms'].map((path) => baseUrl + path).sort(),
    )
    for (const entry of entries) expect(entry).toContain('<lastmod>' + day + '</lastmod>')
    return { pointer, home, robots, sitemap }
  }

  const [limited, launch, latest] = versions
  await publish(limited)
  const original = await snapshot(limited)
  await publish(launch)
  await snapshot(launch)
  await publish(latest)
  const current = await snapshot(latest)
  expect(manager.listRetainedReleases(tenantId).map((r) => r.releaseId)).toEqual(versions.map((v) => v.releaseId))

  // Pass the historical ID only, not the stored state or files. The manager can internally republish them.
  for (const [target, expected] of [
    [limited, original],
    [latest, current],
  ] as const) {
    const restored = await manager.rollbackToHistoricalRelease({ tenantId, targetReleaseId: target.releaseId, trustLevel })
    expect(restored.activeReleaseId).toBe(target.releaseId)
    expect(await snapshot(target)).toEqual(expected)
  }
  expect(external).not.toHaveBeenCalled()
})
