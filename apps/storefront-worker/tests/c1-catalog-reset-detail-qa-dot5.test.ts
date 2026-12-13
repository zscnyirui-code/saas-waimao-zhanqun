// C1-01/03/04, C5-09. Follow the actual buyer links on a statically curated
// collection and directory. No dynamic filtering, pagination or PIM page generation.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const words = {
  en: { prefix: '', category: 'Compact models', list: 'All work lights', name: 'Work light ', power: 'Rated power' },
  'zh-CN': { prefix: '/zh-CN', category: '紧凑系列', list: '全部工作灯', name: '工作灯 ', power: '额定功率' },
}
type Locale = keyof typeof words
type Lamp = { id: string; pageId: string; route: string; model: string; factId: string; watts: number }

function inventory(first: Lamp, second: Lamp) {
  function catalog(locale: Locale, sidebar: boolean) {
    const copy = words[locale]
    const title = sidebar ? copy.category : copy.list
    const lamps = sidebar ? [first] : locale === 'en' ? [first, second] : [second, first]
    const items = lamps.map((lamp) => ({
      id: lamp.id,
      name: copy.name + lamp.model,
      specSummary: { $fact: lamp.factId },
      link: { kind: 'page', pageId: lamp.pageId },
    }))
    const filterGroups = sidebar ? [{ key: 'wattage', name: copy.power, options: ['24W', '48W'] }] : []
    const props = {
      id: 'work-lights',
      _v: 1,
      _variant: sidebar ? 'filter-sidebar' : 'list-view',
      title,
      totalCount: items.length,
      items,
      filterGroups,
      reviews: [],
      suggestions: [],
    }
    return { root: { props: { title } }, content: [{ type: 'Catalog', props }] }
  }
  function detail(locale: Locale, lamp: Lamp) {
    const title = words[locale].name + lamp.model
    const source = { kind: 'rows', rows: [{ label: words[locale].power, value: { $fact: lamp.factId } }] }
    return {
      root: { props: { title } },
      content: [
        { type: 'Hero', props: { id: 'lamp', _v: 1, headline: title, media: { kind: 'none' }, align: 'start' } },
        { type: 'SpecTable', props: { id: 'spec', _v: 1, striped: false, source } },
      ],
    }
  }
  function page(id: string, route: string, body: (locale: Locale) => unknown): CompileInput['site']['pages'][number] {
    return { id, route, type: 'CUSTOM', document: { schemaVersion: 1, locales: { en: body('en'), 'zh-CN': body('zh-CN') } } }
  }
  return [
    page('c1000000-0000-4000-8000-000000000821', '/compact', (l) => catalog(l, true)),
    page('c1000000-0000-4000-8000-000000000822', '/search', (l) => catalog(l, false)),
    ...[first, second].map((lamp) => page(lamp.pageId, lamp.route, (l) => detail(l, lamp))),
  ]
}

function anchor(body: string, label: string, from: string) {
  const links = [...body.matchAll(/<a\b[^>]*\shref="([^"]+)"[^>]*>([^<]*)<\/a>/g)].filter((m) => m[2] === label)
  expect(links, label).toHaveLength(1)
  const href = links[0]?.[1]
  if (!href) throw Error('Missing ' + label + ' destination')
  return new URL(href, from).href
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('resets each sidebar to its own directory and follows the right specification even when the two locales reverse row order', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T13:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, siteEngine, catalogFacts, tenancy } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.82'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@work-lights.test' })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'light-owner',
    tenantName: 'Work Lights',
    tenantSlug: 'work-lights',
    idempotencyKey: 'register-work-lights',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER', id: owner.userId } as const
  async function confirm(pageId: string, route: string, model: string, watts: number): Promise<Lamp> {
    const product = catalogFacts.upsertProduct({ tenantId, modelCode: model, categoryCode: 'lighting', variants: [] })
    expect(product.modelCode).toBe(model)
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
    return { pageId, route, model, watts, id: product.id, factId: confirmed.id }
  }
  const a = await confirm('c1000000-0000-4000-8000-000000000823', '/lights/compact', 'WL-90C', 24)
  const b = await confirm('c1000000-0000-4000-8000-000000000824', '/lights/standard', 'WL-90S', 48)
  expect(a.id).not.toBe(b.id)
  const confirmedFacts = await catalogFacts.readerForTenant(tenantId).getMany([a.factId, b.factId])
  expect(confirmedFacts.size).toBe(2)
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'work-lights')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const demo = buildDemoCompileInput()
  const site = { ...demo.site, pages: [...demo.site.pages, ...inventory(a, b)] }
  const releaseId = 'catalog-reset'
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    site,
    tenantId,
    releaseId,
    baseUrl,
    today: now().toISOString().slice(0, 10),
    trustLevel: 'T1',
    confirmedFacts,
  })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, files, trustLevel: 'T1', servingState: 'NORMAL' })
  expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  async function read(url: string, locale: Locale) {
    expect(new URL(url).origin).toBe(baseUrl)
    const result = await worker.fetch(new Request(url))
    expect(result.status, url).toBe(200)
    expect(result.headers.has('location')).toBe(false)
    expect(result.headers.get('content-type')).toContain('text/html')
    const html = await result.text()
    expect(html).toContain('<html lang="' + locale + '"')
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    const switcher = html.match(/<div\b[^>]*data-lang-switcher="true"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? ''
    return { main, switcher }
  }
  async function checkDetail(url: string, lang: Locale, lamp: Lamp, other: Lamp) {
    const copy = words[lang]
    expect(url).toBe(baseUrl + copy.prefix + lamp.route)
    const { main, switcher } = await read(url, lang)
    expect(main).toContain('<h1>' + copy.name + lamp.model + '</h1>')
    expect(main).not.toContain(other.model)
    const rows = [...main.matchAll(/<th scope="row">([^<]*)<\/th><td>([^<]*)<\/td>/g)]
    expect(rows.map(([, key, value]) => [key, value])).toEqual([[copy.power, lamp.watts + ' W']])
    expect(main).not.toContain(other.watts + ' W')
    return switcher
  }
  for (const lang of ['en', 'zh-CN'] as const) {
    const copy = words[lang]
    const from = baseUrl + copy.prefix + '/compact?wattage=24W&page=2'
    const { main } = await read(from, lang)
    expect(main).toContain('<h2>' + copy.category + '</h2>')
    expect(main).toContain('<h3>' + copy.name + a.model + '</h3>')
    expect(main).not.toContain(b.model)
    const form = main.match(/<search\b[^>]*>([\s\S]*?)<\/search>/)?.[1] ?? ''
    expect(form).toContain('<legend>' + copy.power + '</legend>')
    expect(form).toMatch(/<input\b[^>]*name="wattage"[^>]*value="24W"/)
    const reset = anchor(form, 'Reset', from)
    expect(reset).toBe(baseUrl + copy.prefix + '/search')
    const { main: directory } = await read(reset, lang)
    expect(directory).toContain('<h2>' + copy.list + '</h2>')
    const rows = [...directory.matchAll(/<article\b[^>]*\bcatalog-list-item\b[^>]*>([\s\S]*?)<\/article>/g)].map((m) => m[1] ?? '')
    const expected = lang === 'en' ? [a, b] : [b, a]
    expect(rows.map((row) => row.match(/<h3>([^<]+)<\/h3>/)?.[1])).toEqual(expected.map((lamp) => copy.name + lamp.model))
    for (const [index, lamp] of expected.entries()) {
      const row = rows[index] ?? ''
      const other = lamp === a ? b : a
      expect(row).toContain('<p>' + lamp.watts + ' W</p>')
      expect(row).not.toContain(other.watts + ' W')
      const target = anchor(row, 'View details', reset)
      const switcher = await checkDetail(target, lang, lamp, other)
      const opposite = lang === 'en' ? 'zh-CN' : 'en'
      await checkDetail(anchor(switcher, opposite.toUpperCase(), target), opposite, lamp, other)
    }
  }
  expect(network).not.toHaveBeenCalled()
})
