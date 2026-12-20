// C10-02/C6-12: withdrawing analytics at the site level must reach even unedited buyer pages.
// Read the fresh Worker responses only. No tracking script, browser, consent event or third party runs.
import { createHash } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c1000000-0000-4000-8000-000000001002'
const ga = 'G-DEMO1234'
const pixel = '000000000012'
const stages = {
  both: { ga4MeasurementId: ga, metaPixelId: pixel },
  single: { ga4MeasurementId: ga },
  off: {},
}
type Stage = keyof typeof stages
const languages = {
  en: {
    home: '/',
    privacy: '/buyer-notice',
    body: 'Demo content: business contact details are only used to answer inquiries.',
    accept: 'Accept',
    decline: 'Decline',
  },
  'zh-CN': { home: '/zh-CN', privacy: '/zh-CN/buyer-notice', body: '商务联系方式仅用于回复询盘与提供报价支持。', accept: '接受', decline: '拒绝' },
}
type Language = keyof typeof languages

function inspectHtml(html: string, lang: Language, stage: Stage) {
  expect(html).toContain('<html lang="' + lang + '"')
  for (const token of [ga, pixel, 'googletagmanager.com', 'connect.facebook.net']) expect(html).not.toContain(token)
  const banners = html.match(/<aside\b[^>]*data-cookie-consent-banner="true"[^>]*>[\s\S]*?<\/aside>/g) ?? []
  if (stage === 'off') {
    expect(banners).toHaveLength(0)
    expect(html).not.toMatch(/data-consent-(accept|reject)/)
  } else {
    expect(banners).toHaveLength(1)
    const actions = [...(banners[0] ?? '').matchAll(/<button\b[^>]*data-consent-(accept|reject)="true"[^>]*>([^<]+)<\/button>/g)]
    const labels = actions.map(([, kind, label]) => [kind, label])
    expect(labels).toHaveLength(2)
    expect(labels).toContainEqual(['accept', languages[lang].accept])
    expect(labels).toContainEqual(['reject', languages[lang].decline])
  }
  const scripts = [...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"[^>]*>/gi)]
  expect(scripts).toHaveLength(1)
  const path = scripts[0]?.[1]
  if (!path) throw new Error('Missing buyer script URL')
  expect(path).toMatch(/^\/assets\/site\.[0-9a-f]{12}\.js$/)
  return path
}

function inspectBundle(js: string, stage: Stage) {
  for (const marker of [pixel, 'connect.facebook.net', 'fbevents.js', 'data-meta-pixel-id']) expect(js.includes(marker), marker).toBe(stage === 'both')
  for (const marker of [ga, 'googletagmanager.com', 'gtag/js', 'dataLayer']) expect(js.includes(marker), marker).toBe(stage !== 'off')
  for (const action of ['data-cookie-consent-banner', 'data-consent-accept', 'data-consent-reject']) expect(js.includes(action), action).toBe(stage !== 'off')
  expect(js).toContain('form[data-inquiry-form]')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('removes Meta, then GA4, from the delivered home and linked privacy pages without losing the inquiry form', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('No external requests in this local release test')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const hostname = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'consent-lights')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const pointer = () => runtime.adapters.edgeKv.resolveHost(hostname)
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()
  const demo = buildDemoCompileInput()
  // A non-default merchant route catches a hard-coded privacy destination.
  const pages = demo.site.pages.map((page) => (page.type === 'PRIVACY' ? { ...page, route: '/buyer-notice' } : page))
  function input(stage: Stage): CompileInput {
    const settings = { ...demo.site.settings, analytics: stages[stage] }
    return { ...demo, tenantId, baseUrl, releaseId: 'notice-' + stage, site: { settings, pages } }
  }
  async function get(path: string, contentType: string) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type'), path).toContain(contentType)
    return response.text()
  }
  async function read(stage: Stage) {
    const active = await pointer()
    expect(active).toMatchObject({ tenantId, releaseId: 'notice-' + stage })
    const html: string[] = []
    const paths = new Set<string>()
    for (const lang of ['en', 'zh-CN'] as const) {
      const locale = languages[lang]
      const home = await get(locale.home, 'text/html')
      paths.add(inspectHtml(home, lang, stage))
      expect(home.match(/<form\b[^>]*action="\/_api\/inquiry"[^>]*data-inquiry-form="true"[^>]*>/g)).toHaveLength(1)
      const footer = home.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? ''
      const links = [...footer.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)].map((match) => match[1]).filter((href) => href?.endsWith('/buyer-notice'))
      expect(links).toEqual([locale.privacy])
      const href = links[0]
      if (!href) throw new Error('Missing merchant privacy link')
      const privacy = await get(href, 'text/html')
      paths.add(inspectHtml(privacy, lang, stage))
      expect(privacy.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1]).toContain(locale.body)
      html.push(home, privacy)
    }
    expect(paths.size).toBe(1)
    const [path] = paths
    if (!path) throw new Error('Missing shared bundle')
    const js = await get(path, 'application/javascript')
    const hash = createHash('sha256').update(js).digest('hex')
    expect(path).toBe('/assets/site.' + hash.slice(0, 12) + '.js')
    inspectBundle(js, stage)
    return { active, html, path, js }
  }
  async function publish(version: CompileInput, artifact: CompiledReleaseArtifact) {
    const { releaseId, trustLevel, servingState } = version
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel, servingState, files: artifact.files })
  }

  let version = input('both')
  let artifact = renderer.compileStaticSiteRelease(version)
  await publish(version, artifact)
  let current = await read('both')
  const fingerprints = new Set([current.path])
  for (const [previous, stage] of [
    ['both', 'single'],
    ['single', 'off'],
  ] as const) {
    const next = input(stage)
    const result = compileIncrementalSiteRelease(artifact, version, next, renderer.fullBlockRegistry)
    expect(result.mode).toBe('FULL_REBUILD')
    expect(result.reusedPageIds).toEqual([])
    expect([...result.recompiledPageIds].sort()).toEqual(pages.map((page) => page.id).sort())
    expect(result.artifact).toEqual(renderer.compileStaticSiteRelease(next))
    expect(await read(previous)).toEqual(current)
    await publish(next, result.artifact)
    current = await read(stage)
    expect(fingerprints.has(current.path)).toBe(false)
    fingerprints.add(current.path)
    version = next
    artifact = result.artifact
  }
  expect(external).not.toHaveBeenCalled()
})
