// C8-07 × C7-03 × C9-01. Local host activation only. The migration hands the generated
// redirect map to the publisher explicitly; no admin automation or product expansion is implied.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createDomainHealthAndBatchPatchSuite } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const primary = 'www.luma.example.test'
const former = 'catalog.luma.example.test'
const origin = 'https://' + primary
const retired = '/archive/retired.php'
const guides = [
  {
    id: 'c8000000-0000-4000-8000-000000000010',
    route: '/catalog/luma-a10',
    old: '/catalog/luma-a10.html',
    copy: 'Luma A10 mounting guide: use the narrow bracket.',
  },
  {
    id: 'c8000000-0000-4000-8000-000000000012',
    route: '/catalog/luma-a12',
    old: '/catalog/our-luma-a12.aspx',
    copy: 'Luma A12 mounting guide: use the wide bracket.',
  },
]
const bookmarks = [...guides, { route: '/contact', old: '/contact-us.html', copy: 'Contact us' }]

function documentPage({ id, route, copy }: (typeof guides)[number]) {
  const en = {
    root: { props: { title: copy } },
    content: [{ type: 'RichText', props: { id: 'guide-body', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: copy }] }] } } }],
  }
  return { id, route, type: 'CUSTOM' as const, document: { schemaVersion: 1, locales: { en } } }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('resolves imported bookmarks to the correct model guide or inquiry form only after release, without guessing a page for a retired link', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Only in-process Worker GETs are expected')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, tenancy, adapters } = runtime
  expect(adapters.customDomain.sandbox && adapters.mail.sandbox).toBe(true)
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  const ip = '192.0.2.51'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@luma.example.test', ip })
  const {
    tenant: { id: tenantId },
  } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'luma-owner',
    tenantName: 'Luma Lighting',
    tenantSlug: 'luma-guides',
    idempotencyKey: 'register-luma-guides',
  })
  const platform = siteEngine.allocatePlatformSubdomain(tenantId, 'luma-guides')
  for (const hostname of [primary, former]) {
    const pending = await siteEngine.requestCustomDomain({ tenantId, hostname, trustLevel: 'T1' })
    const makePrimary = hostname === primary
    const active = await siteEngine.verifyDomainTxtAndActivate({ tenantId, hostname, observedTxtValues: [pending.txtRecordValue], makePrimary })
    expect(active).toMatchObject({ hostname, tenantId, isPrimary: makePrimary, txtVerified: true, sslStatus: 'ACTIVE' })
  }
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })
  const demo = buildDemoCompileInput()
  const site = { ...demo.site, pages: [...demo.site.pages, ...guides.map(documentPage)] }
  const hosts = [primary, former, platform]
  async function publish(releaseId: string, redirectMap?: Readonly<Record<string, string>>) {
    const { files } = renderer.compileStaticSiteRelease({ ...demo, tenantId, releaseId, baseUrl: origin, trustLevel: 'T1', site })
    await siteEngine.publishStaticRelease({ tenantId, releaseId, files, trustLevel: 'T1', servingState: 'NORMAL', ...(redirectMap ? { redirectMap } : {}) })
    for (const host of hosts) expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
  }
  const get = (url: string) => worker.fetch(new Request(url))
  async function missing(path: string) {
    const result = await get(origin + path)
    expect(result.status, path).toBe(404)
    expect(result.headers.get('location')).toBeNull()
    expect(await result.text()).toContain('The requested page could not be found.')
  }

  await publish('guides-before-import')
  const planner = createDomainHealthAndBatchPatchSuite({ blockRegistry: renderer.fullBlockRegistry })
  const redirectMap = planner.buildLegacyDomainRedirectMap({
    // The export contains both stale links and already-correct links.
    legacyPaths: [...bookmarks.flatMap(({ old, route }) => [old, route]), retired],
    targetRoutes: site.pages.filter((page) => page.type !== 'NOT_FOUND').map((page) => page.route),
  })
  expect(Object.keys(redirectMap).sort()).toEqual(bookmarks.map(({ old }) => old).sort())
  // Preparing the import cannot mutate a published edition.
  for (const { old } of bookmarks) await missing(old)
  await missing(retired)
  await publish('guides-with-import', redirectMap)

  async function redirect(url: string) {
    const response = await get(url)
    expect(response.status, url).toBe(301)
    const next = response.headers.get('location')
    if (!next) throw new Error('Missing redirect target: ' + url)
    expect(next).not.toBe(url)
    return next
  }
  async function landing(url: string) {
    const result = await get(url)
    expect(result.status, url).toBe(200)
    expect(result.headers.get('location')).toBeNull()
    expect(result.headers.get('content-type')).toContain('text/html')
    const html = await result.text()
    const canonicals = [...html.matchAll(/<link\b[^>]*\srel="canonical"[^>]*>/g)].map(([tag]) => tag.match(/\shref="([^"]+)"/)?.[1])
    expect(canonicals).toEqual([url])
    return html
  }
  for (const { old, route, copy } of bookmarks) {
    const clean = origin + route
    const current = await landing(clean)
    const content = current.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    expect(content).toContain(copy)
    for (const other of guides) if (other.route !== route) expect(content).not.toContain(other.copy)
    if (route === '/contact') expect(content.match(/<form\b[^>]*\saction="\/_api\/inquiry"/g)).toHaveLength(1)
    for (const host of hosts) {
      // A combined host and path jump is also valid. Never skip reading the Location.
      const first = await redirect('https://' + host + old)
      const target = first === origin + old ? await redirect(first) : first
      expect(target).toBe(clean)
      expect(await landing(target)).toBe(current)
    }
  }
  await missing(retired)
  const kept = await redirect('https://' + former + retired)
  expect(kept).toBe(origin + retired)
  await missing(new URL(kept).pathname)
  expect(external).not.toHaveBeenCalled()
})
