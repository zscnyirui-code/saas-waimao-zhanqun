// C1-01/03, C7-03, B4-02. Explicit CUSTOM pages at the product-link convention,
// not automatic PRODUCT template expansion or changing a PIM listing status.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const words = {
  en: { prefix: '', lamp: 'Panel lamp ', action: 'View specifications', power: 'Rated power' },
  'zh-CN': { prefix: '/zh-CN', lamp: '面板灯 ', action: '查看规格', power: '额定功率' },
}
type Lamp = { id: string; pageId: string; modelCode: string; factId: string; watts: number }

function documentFor(lamp: Lamp, home: boolean) {
  function page(locale: Locale) {
    const { lamp: label, action, power } = words[locale]
    const title = label + lamp.modelCode
    const hero = { id: 'panel', _v: 1, headline: title, media: { kind: 'none' }, align: 'start' }
    const primaryAction = { label: action, link: { kind: 'product', productId: lamp.id } }
    const source = { kind: 'rows', rows: [{ label: power, value: { $fact: lamp.factId } }] }
    const content = home
      ? [{ type: 'Hero', props: { ...hero, primaryAction } }]
      : [
          { type: 'Hero', props: hero },
          { type: 'SpecTable', props: { id: 'panel-specs', _v: 1, striped: false, source } },
        ]
    return { root: { props: { title } }, content }
  }
  return { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('switches both featured product links only on publication while saved links retain their own model and confirmed power', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T12:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, siteEngine, catalogFacts, tenancy } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.71'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@panel-pair.test' })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'panel-owner',
    tenantName: 'Panel Pair',
    tenantSlug: 'panel-pair',
    idempotencyKey: 'register-panel-pair',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER', id: owner.userId } as const
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'panel-pair')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  async function register(pageId: string, modelCode: string, watts: number): Promise<Lamp> {
    const product = catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] })
    expect(product.modelCode).toBe(modelCode)
    const candidate = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey: 'wattage',
      sourceKind: 'MERCHANT_INPUT',
      value: { t: 'number', n: watts, unit: 'W' },
    })
    const { confirmed } = await catalogFacts.confirmFact({ tenantId, actor, factId: candidate.id, confirmedAtIso: now().toISOString() })
    expect(confirmed).toMatchObject({ subjectId: product.id, status: 'CONFIRMED', value: { t: 'number', n: watts, unit: 'W' } })
    return { pageId, id: product.id, modelCode: product.modelCode, factId: confirmed.id, watts }
  }

  async function compile(releaseId: string, featured: Lamp, products: Lamp[]) {
    const demo = buildDemoCompileInput()
    const pages: CompileInput['site']['pages'][number][] = demo.site.pages.map((p) => (p.type === 'HOME' ? { ...p, document: documentFor(featured, true) } : p))
    for (const item of products) pages.push({ id: item.pageId, type: 'CUSTOM', route: '/products/' + item.id, document: documentFor(item, false) })
    const confirmedFacts = await catalogFacts.readerForTenant(tenantId).getMany(products.map((item) => item.factId))
    for (const item of products) expect(confirmedFacts.get(item.factId)).toMatchObject({ subjectId: item.id, status: 'CONFIRMED' })
    const { files } = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      releaseId,
      baseUrl,
      today: now().toISOString().slice(0, 10),
      trustLevel: 'T1',
      confirmedFacts,
      site: { ...demo.site, pages },
    })
    return { tenantId, releaseId, trustLevel: 'T1' as const, servingState: 'NORMAL' as const, files }
  }

  async function read(url: string, locale: Locale, status = 200) {
    expect(new URL(url).origin).toBe(baseUrl)
    const result = await worker.fetch(new Request(url))
    expect(result.status, url).toBe(status)
    expect(result.headers.has('location')).toBe(false)
    expect(result.headers.get('content-type')).toContain('text/html')
    const html = await result.text()
    expect(html).toContain('<html lang="' + locale + '"')
    return html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  }

  function address(locale: Locale, lamp: Lamp) {
    return baseUrl + words[locale].prefix + '/products/' + lamp.id
  }
  async function detail(url: string, locale: Locale, expected: Lamp, other: Lamp) {
    const { lamp, power } = words[locale]
    const main = await read(url, locale)
    expect(main).toContain('<h1>' + lamp + expected.modelCode + '</h1>')
    expect(main).not.toContain(other.modelCode)
    const rows = [...main.matchAll(/<th scope="row">([^<]*)<\/th><td>([^<]*)<\/td>/g)]
    expect(rows.map(([, key, value]) => [key, value])).toEqual([[power, expected.watts + ' W']])
    expect(main).not.toContain(other.watts + ' W')
    return main
  }
  async function fromHome(locale: Locale, featured: Lamp, other: Lamp) {
    const { prefix, lamp, action } = words[locale]
    const url = baseUrl + (prefix || '/')
    const home = await read(url, locale)
    expect(home).toContain('<h1>' + lamp + featured.modelCode + '</h1>')
    expect(home).not.toContain(other.modelCode)
    const buttons = home.match(/<div class="hero-actions">([\s\S]*?)<\/div>/)?.[1] ?? ''
    const links = [...buttons.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
    expect(links.map((m) => m[2])).toEqual([action])
    const href = links[0]?.[1]
    if (!href) throw Error('Missing featured product link')
    const target = new URL(href, url).href
    expect(target).toBe(address(locale, featured))
    return { home, target, main: await detail(target, locale, featured, other) }
  }

  const first = await register('c1000000-0000-4000-8000-000000000411', 'PL-410X', 36)
  const v1 = await compile('panel-original', first, [first])
  await siteEngine.publishStaticRelease(v1)
  const original = await adapters.edgeKv.resolveHost(host)
  expect(original).toMatchObject({ tenantId, releaseId: v1.releaseId })
  const second = await register('c1000000-0000-4000-8000-000000000412', 'PL-410Y', 54)
  expect(second.id).not.toBe(first.id)
  expect(second.factId).not.toBe(first.factId)
  const saved = { en: await fromHome('en', first, second), 'zh-CN': await fromHome('zh-CN', first, second) }
  const candidate = await compile('panel-updated', second, [first, second])
  expect(await adapters.edgeKv.resolveHost(host)).toEqual(original)
  for (const locale of locales) {
    expect(await fromHome(locale, first, second)).toEqual(saved[locale])
    const missing = await read(address(locale, second), locale, 404)
    expect(missing).not.toContain(second.modelCode)
  }
  await siteEngine.publishStaticRelease(candidate)
  expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId: candidate.releaseId })
  for (const locale of locales) {
    const current = await fromHome(locale, second, first)
    expect(current.target).not.toBe(saved[locale].target)
    expect(await detail(saved[locale].target, locale, first, second)).toBe(saved[locale].main)
  }
  expect(network).not.toHaveBeenCalled()
})
