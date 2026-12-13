// F2-04/06, C8-07, C9-01. Two explicit /products/<id> pages, not a page
// generator. The caller recompiles locally with the primary base URL; no tracking collector.
import { createGrowthCalendarAndAnalyticsPro } from '@platform/growth-ops'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('keeps four UTM keys tied to the right lamp and a clean canonical when old calendar links move to the primary host', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only an in-process storefront is expected')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-14T00:00:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { catalogFacts, siteEngine, tenancy, adapters } = runtime
  expect(adapters.customDomain.sandbox).toBe(true)
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(new Error('No model calls'))
  const connect = vi.spyOn(runtime.growthOps, 'connectSocialAccount')
  const ip = '192.0.2.63'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'merchant@worklamp.test' })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'owner-utm',
    tenantName: 'Clip Lighting',
    tenantSlug: 'clip-lighting',
    idempotencyKey: 'register-clip-lighting',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER', id: owner.userId } as const
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'clip-lighting')
  expect(host).toMatch(/\.test$/)
  const origin = 'https://' + host
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  async function lamp(modelCode: string, power: number, hex: string, pageId: string) {
    const asset = catalogFacts.registerAsset({ tenantId, sha256: hex.repeat(64), width: 1024, height: 1024, origin: 'MERCHANT', hasThirdPartyWatermark: false })
    const product = catalogFacts.upsertProduct({ tenantId, modelCode, primaryAssetId: asset.id, categoryCode: 'lighting', variants: [] })
    const candidate = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey: 'wattage',
      value: { t: 'number', n: power, unit: 'W' },
      sourceKind: 'MERCHANT_INPUT',
    })
    const { confirmed } = await catalogFacts.confirmFact({ tenantId, actor, factId: candidate.id, confirmedAtIso: now().toISOString() })
    expect(confirmed).toMatchObject({ status: 'CONFIRMED', subjectId: product.id, value: { t: 'number', n: power, unit: 'W' } })
    const source = { kind: 'rows', rows: [{ label: 'Wattage', value: { $fact: confirmed.id } }] }
    const en = {
      root: { props: { title: modelCode } },
      content: [
        { type: 'Hero', props: { id: 'intro', _v: 1, headline: modelCode, media: { kind: 'none' }, align: 'start' } },
        { type: 'SpecTable', props: { id: 'power', _v: 1, striped: false, source } },
      ],
    }
    const page: CompileInput['site']['pages'][number] = {
      id: pageId,
      route: '/products/' + product.id,
      type: 'CUSTOM',
      document: { schemaVersion: 1, locales: { en } },
    }
    return { page, power, input: { productId: product.id, modelCode, hasPublishableMedia: asset.publishable, confirmedFactId: confirmed.id } }
  }
  const lamps = [await lamp('CL-430A', 24, 'a', 'f2000000-0000-4000-8000-000000001401'), await lamp('CL-430B', 48, 'b', 'f2000000-0000-4000-8000-000000001402')]
  const confirmedFacts = await catalogFacts.readerForTenant(tenantId).getMany(lamps.map((lamp) => lamp.input.confirmedFactId))
  expect(confirmedFacts.size).toBe(2)
  const demo = buildDemoCompileInput()
  const renderer = createStaticSiteRenderer()
  async function stage(baseUrl: string, releaseId: string) {
    const { files } = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      baseUrl,
      releaseId,
      today: '2026-12-14',
      trustLevel: 'T1',
      site: { settings: { ...demo.site.settings, locales: ['en'] }, pages: [...demo.site.pages, ...lamps.map((lamp) => lamp.page)] },
      confirmedFacts,
    })
    await siteEngine.publishStaticRelease({ tenantId, releaseId, files, trustLevel: 'T1', servingState: 'NORMAL' })
  }
  await stage(origin, 'platform')
  const calendar = createGrowthCalendarAndAnalyticsPro({ now })
  const { slots } = calendar.generateFourWeekRollingCalendar({
    tenantId,
    startMondayIso: now().toISOString(),
    targetMarketTimezone: 'Europe/Berlin',
    storefrontBaseUrl: origin,
    platformFrequenciesPerWeek: { facebook: 3, linkedin: 2, pinterest: 1 },
    products: lamps.map((lamp) => lamp.input),
    companyConfirmedFacts: [...confirmedFacts.values()],
  })
  expect(slots).toHaveLength(24)
  expect(new Set(slots.map((slot) => slot.slotId)).size).toBe(slots.length)
  for (const week of [0, 1, 2, 3]) {
    const platforms = slots
      .filter((slot) => slot.weekIndex === week)
      .map((slot) => slot.platform)
      .sort()
    expect(platforms).toEqual(['facebook', 'facebook', 'facebook', 'linkedin', 'linkedin', 'pinterest'])
  }
  const showcases = slots.filter((slot) => slot.pillarKind === 'PRODUCT_SHOWCASE')
  expect(showcases).toHaveLength(4)
  for (const item of lamps) {
    const selected = showcases.filter((slot) => slot.productId === item.input.productId)
    expect(selected.map((slot) => slot.weekIndex)).toEqual([0, 2])
    expect(selected.map((slot) => slot.sourceFactId)).toEqual([item.input.confirmedFactId, item.input.confirmedFactId])
  }

  async function checkLink(slot: (typeof slots)[number], target: string) {
    expect(slot.status).toBe('PLANNED')
    const expected = {
      utm_source: slot.platform,
      utm_medium: 'social',
      utm_campaign: 'rolling_w' + (slot.weekIndex + 1) + '_' + slot.pillarKind.toLowerCase(),
      utm_content: slot.slotId,
    }
    const item = lamps.find((lamp) => lamp.input.productId === slot.productId)
    if (slot.pillarKind === 'PRODUCT_SHOWCASE') expect(item).toBeDefined()
    else expect(slot.productId).toBeNull()
    const path = item?.page.route ?? '/'
    function verifyLink(link: URL, base: string) {
      expect(link.origin).toBe(base)
      expect(link.pathname).toBe(path)
      expect(link.searchParams.size).toBe(4)
      expect(Object.fromEntries(link.searchParams)).toEqual(expected)
    }
    const old = new URL(slot.utmLandingUrl)
    verifyLink(old, origin)
    let response = await worker.fetch(new Request(old))
    if (target !== origin) {
      expect(response.status).toBe(301)
      const location = response.headers.get('location')
      if (!location) throw new Error('Missing destination for ' + slot.slotId)
      const destination = new URL(location)
      verifyLink(destination, target)
      response = await worker.fetch(new Request(destination))
    }
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? ''
    const links = (head.match(/<link\b[^>]*>/gi) ?? []).filter((tag) => /\srel=["']canonical["']/i.test(tag))
    expect(links.map((tag) => /\shref=["']([^"']+)["']/i.exec(tag)?.[1])).toEqual([target + path])
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    expect(main).toContain('<h1>')
    if (item) {
      expect(main).toContain('<h1>' + item.input.modelCode + '</h1>')
      expect(main).toContain('<th scope="row">Wattage</th><td>' + item.power + ' W</td>')
    }
    for (const other of lamps) {
      if (other === item) continue
      expect(main).not.toContain(other.input.modelCode)
      expect(main).not.toContain('<td>' + other.power + ' W</td>')
    }
  }
  for (const slot of slots) await checkLink(slot, origin)
  // Follow the original plan again, not a plan regenerated against the new host.
  const hostname = 'www.clip-lighting.example.test'
  const pending = await siteEngine.requestCustomDomain({ tenantId, hostname, trustLevel: 'T1' })
  const primary = await siteEngine.verifyDomainTxtAndActivate({ tenantId, hostname, observedTxtValues: [pending.txtRecordValue], makePrimary: true })
  expect(primary).toMatchObject({ hostname, isPrimary: true, txtVerified: true, sslStatus: 'ACTIVE' })
  const primaryOrigin = 'https://' + primary.hostname
  await stage(primaryOrigin, 'custom')
  for (const slot of slots) await checkLink(slot, primaryOrigin)
  expect(calendar.listPublishProvenance(tenantId)).toEqual([])
  expect(connect).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
