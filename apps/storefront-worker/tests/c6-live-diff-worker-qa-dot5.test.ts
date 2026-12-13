// C6-11: compare the release manager's preflight summary with the buyer-facing
// change. The candidate fingerprints come from the compiler; the live ones must
// come from the retained release. No admin UI or external deployment is involved.
import { createHash } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c6000000-0000-4000-8000-000000001100'
const trustLevel = 'T1'
const warehouse = 'Compare warehouse lighting layouts.'
const workshop = 'Compare workshop lighting layouts.'
const chinese = '比较车间照明方案。'
const article = (id: string, route: string, en: string, zh: string) => {
  const prose = (text: string) => ({
    root: { props: { title: text } },
    content: [{ type: 'RichText', props: { id: 'body', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
  })
  return { id, type: 'CUSTOM' as const, route, document: { schemaVersion: 1, locales: { en: prose(en), 'zh-CN': prose(zh) } } }
}
const retired = article('c6000000-0000-4000-8000-000000001101', '/mounting', 'Review the mounting diagram.', '阅读安装示意图。')
const added = article('c6000000-0000-4000-8000-000000001102', '/samples', 'Choose a sample kit.', '选择样品套装。')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('predicts the exact added, revised and withdrawn local buyer pages, then reports a clean comparison against the new live release', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect(adapters.profile).toBe('local')
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'guide-diff')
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

  function compile(specVersion: 1 | 2) {
    const demo = buildDemoCompileInput()
    const releaseId = 'guides-' + specVersion
    const guide = article('c6000000-0000-4000-8000-000000001103', '/lighting', specVersion === 1 ? warehouse : workshop, chinese)
    const pages = [...demo.site.pages, guide, specVersion === 1 ? retired : added]
    const site = { ...demo.site, pages }
    const { files } = renderer.compileStaticSiteRelease({ ...demo, tenantId, baseUrl, releaseId, trustLevel, site })
    return { releaseId, specVersion, files }
  }
  type Release = ReturnType<typeof compile>
  async function publish(release: Release) {
    const result = await manager.publishWithPrewarmAndAutoRollback({ tenantId, hostname, trustLevel, ...release })
    expect(result).toMatchObject({ outcome: 'PUBLISHED_LIVE', activeReleaseId: release.releaseId, smokeResult: { passed: true } })
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId: release.releaseId })
  }

  const paths = ['/', '/contact', '/terms', '/privacy', '/lighting', retired.route, added.route]
  const routes = paths.flatMap((path) => [path, path === '/' ? '/zh-CN' : '/zh-CN' + path])
  function compare(draft: Release) {
    // Build the request from the two language versions of each addressable
    // page. Localized 404 documents and search assets aren't page addresses.
    const draftPages = routes.flatMap((route) => {
      const file = draft.files[route === '/' ? 'index.html' : route.slice(1) + '/index.html']
      if (!file) return []
      const contentFingerprint = createHash('sha256').update(file.content, 'utf8').digest('hex')
      return [{ route, contentFingerprint }]
    })
    expect(draftPages).toHaveLength(12)
    const summary = manager.computeDraftVsLiveDiff({ tenantId, draftSpecVersion: draft.specVersion, draftPages })
    return {
      ...summary,
      addedRoutes: [...summary.addedRoutes].sort(),
      removedRoutes: [...summary.removedRoutes].sort(),
      modifiedRoutes: [...summary.modifiedRoutes].sort(),
    }
  }

  async function snapshot(expected: 1 | 2) {
    const excluded = expected === 1 ? added : retired
    const visible = expected === 1 ? retired : added
    const pages = new Map<string, string>()
    for (const route of routes) {
      const res = await worker.fetch(new Request(baseUrl + route))
      const html = await res.text()
      const locale = route.startsWith('/zh-CN') ? 'zh-CN' : 'en'
      expect(res.headers.get('content-type'), route).toContain('text/html')
      expect(html, route).toContain('<html lang="' + locale + '"')
      if (route.endsWith(excluded.route)) {
        expect(res.status, route).toBe(404)
        expect(html).not.toContain(excluded.document.locales[locale].root.props.title)
        continue
      }
      expect(res.status, route).toBe(200)
      const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
      if (route.endsWith(visible.route)) expect(main).toContain(visible.document.locales[locale].root.props.title)
      if (route === '/lighting') {
        expect(main).toContain(expected === 1 ? warehouse : workshop)
        expect(main).not.toContain(expected === 1 ? workshop : warehouse)
      }
      if (route === '/zh-CN/lighting') expect(main).toContain(chinese)
      pages.set(route, html)
    }
    expect(pages.size).toBe(12)
    return pages
  }

  const first = compile(1)
  await publish(first)
  const next = compile(2)
  const summary = compare(next)
  expect(summary).toStrictEqual({
    hasUnpublishedChanges: true,
    liveReleaseId: first.releaseId,
    liveSpecVersion: 1,
    draftSpecVersion: 2,
    addedRoutes: ['/samples', '/zh-CN/samples'],
    removedRoutes: ['/mounting', '/zh-CN/mounting'],
    modifiedRoutes: ['/lighting'],
  })
  expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId: first.releaseId })
  const before = await snapshot(1)
  await publish(next)
  const after = await snapshot(2)
  expect(routes.filter((path) => !before.has(path) && after.has(path)).sort()).toEqual(summary.addedRoutes)
  expect(routes.filter((path) => before.has(path) && !after.has(path)).sort()).toEqual(summary.removedRoutes)
  expect(routes.filter((path) => before.has(path) && after.has(path) && before.get(path) !== after.get(path)).sort()).toEqual(summary.modifiedRoutes)
  expect(compare(next)).toStrictEqual({
    hasUnpublishedChanges: false,
    liveReleaseId: next.releaseId,
    liveSpecVersion: 2,
    draftSpecVersion: 2,
    addedRoutes: [],
    removedRoutes: [],
    modifiedRoutes: [],
  })
  expect(external).not.toHaveBeenCalled()
})
