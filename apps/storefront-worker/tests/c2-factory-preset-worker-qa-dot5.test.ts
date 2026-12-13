// C2-01/02/03/04/06: explicitly adopt the planner's factory node and the built-in factory blocks.
// No model, wizard wiring, browser, public site, upload, certification or live customer data.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const factoryPageId = 'c2000000-0000-4000-8000-000000000401'
const factoryId = 'c2000000-0000-4000-8000-000000000402'
const now = () => new Date('2026-12-13T10:00:00.000Z')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('publishes a manufacturer’s confirmed factory figures only on release and keeps the trading site free of a factory page', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Only in-process requests are expected')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, catalogFacts, siteEngine, tenancy } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  const builder = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    blockRegistry: renderer.fullBlockRegistry,
    now,
  })

  async function merchant(label: string, companyType: 'MANUFACTURER' | 'TRADING_COMPANY') {
    const ip = '192.0.2.76'
    const otp = await tenancy.requestLoginOtp({ email: label + '@example.test', ip })
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: label + '-owner',
      tenantName: label,
      tenantSlug: label,
      idempotencyKey: 'register-' + label,
      ip,
    })
    const hostname = siteEngine.allocatePlatformSubdomain(tenant.id, label)
    expect(hostname).toMatch(/\.test$/)
    const plan = builder.planSiteNavigationTree({ companyType, productCount: 0, hasOemCapability: false, hasEngineeringDownloads: false })
    const factory = plan.filter((node) => node.pageType === 'FACTORY')
    expect(factory).toHaveLength(companyType === 'MANUFACTURER' ? 1 : 0)
    return { tenantId: tenant.id, actor: { type: 'USER' as const, id: owner.userId }, hostname, factory: factory[0] }
  }

  const maker = await merchant('workshop-lighting', 'MANUFACTURER')
  const trader = await merchant('lighting-trade', 'TRADING_COMPANY')
  expect(maker.factory).toMatchObject({ route: '/factory', labelEn: 'Factory & QC' })

  async function propose(attributeKey: string, n: number) {
    const fact = await catalogFacts.createCandidateFact({
      tenantId: maker.tenantId,
      actor: maker.actor,
      subjectType: 'FACTORY',
      subjectId: factoryId,
      attributeKey,
      value: { t: 'number', n },
      sourceKind: 'MERCHANT_INPUT',
    })
    expect(fact.status).toBe('DRAFT')
    return fact.id
  }
  async function confirm(factId: string, supersededFactId: string | null = null) {
    const result = await catalogFacts.confirmFact({ tenantId: maker.tenantId, actor: maker.actor, factId, confirmedAtIso: now().toISOString() })
    expect(result).toMatchObject({ confirmed: { id: factId, status: 'CONFIRMED', confirmedByUserId: maker.actor.id }, supersededFactId })
  }
  const lines = await propose('production_lines', 4)
  const packing = await propose('packing_stations', 12)
  await confirm(lines)
  await confirm(packing)

  // The fixture supplies only the surrounding site and binds the planned node to its generated document.
  async function compile(shop: typeof maker, releaseId: string, lineId?: string) {
    const demo = buildDemoCompileInput()
    const pages = [...demo.site.pages]
    const nav = [...demo.site.settings.header.nav]
    const facts = await catalogFacts.readerForTenant(shop.tenantId).confirmedFor('FACTORY', factoryId)
    if (shop.factory) {
      const { pageType, route, labelEn, labelZh } = shop.factory
      const blocks = builder.selectIndustryPageBlocks({ pack: { code: 'lighting' }, pageType, confirmedFacts: facts })
      const stats = blocks.filter((block) => block.type === 'FactoryStats')
      expect(stats).toHaveLength(1)
      expect(stats[0]?.props.items).toHaveLength(2)
      expect(stats[0]?.props.items).toEqual(
        expect.arrayContaining([
          { label: 'Production Lines', value: { $fact: lineId } },
          { label: 'Packing Stations', value: { $fact: packing } },
        ]),
      )
      expect(blocks.some((block) => block.type === 'CertificateWall')).toBe(false)
      const en = { root: { props: { title: labelEn } }, content: blocks }
      pages.push({ id: factoryPageId, type: pageType, route, document: { schemaVersion: 1, locales: { en } } })
      nav.push({ label: { en: labelEn, 'zh-CN': labelZh }, link: { kind: 'page', pageId: factoryPageId } })
    } else {
      expect(facts).toHaveLength(0)
    }
    const settings = demo.site.settings
    const { files } = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId: shop.tenantId,
      baseUrl: 'https://' + shop.hostname,
      releaseId,
      today: now().toISOString().slice(0, 10),
      site: { pages, settings: { ...settings, locales: ['en'], header: { ...settings.header, nav } } },
      confirmedFacts: new Map(facts.map((fact) => [fact.id, fact])),
    })
    return { tenantId: shop.tenantId, releaseId, trustLevel: demo.trustLevel, files }
  }

  async function read(shop: typeof maker, releaseId: string, productionLines?: number) {
    const pointer = await adapters.edgeKv.resolveHost(shop.hostname)
    expect(pointer).toMatchObject({ tenantId: shop.tenantId, releaseId })
    async function get(path: string, status: number) {
      const response = await worker.fetch(new Request('https://' + shop.hostname + path))
      expect(response.status, path).toBe(status)
      expect(response.headers.get('content-type')).toContain('text/html')
      return response.text()
    }
    const home = await get('/', 200)
    const nav = home.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? ''
    expect(nav).toContain('href="/contact"')
    if (productionLines === undefined) {
      expect(nav).not.toContain('/factory')
      expect(nav).not.toContain('Factory &amp; QC')
      return { home, pointer, detail: await get('/factory', 404) }
    }
    const links = [...nav.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>Factory &amp; QC<\/a>/g)].map((m) => m[1])
    expect(links).toEqual(['/factory'])
    const detail = await get(links[0] ?? '', 200)
    const main = detail.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    const rows = [...main.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]+)<\/dd>/g)].map(([, label, value]) => [label, value])
    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual(['Production Lines', String(productionLines)])
    expect(rows).toContainEqual(['Packing Stations', '12'])
    expect(main).not.toContain('block-certificate-wall')
    expect(main.match(/<form\b[^>]*action="\/_api\/inquiry"/g)).toHaveLength(1)
    return { home, pointer, detail }
  }

  await siteEngine.publishStaticRelease(await compile(trader, 'trade-v1'))
  const tradeSite = await read(trader, 'trade-v1')
  await siteEngine.publishStaticRelease(await compile(maker, 'factory-v1', lines))
  const original = await read(maker, 'factory-v1', 4)
  const revised = await propose('production_lines', 6)
  const draft = await compile(maker, 'factory-pending', lines)
  expect(draft.files['factory/index.html']?.content).toContain('<dt>Production Lines</dt><dd>4</dd>')
  expect(await read(maker, 'factory-v1', 4)).toEqual(original)
  await confirm(revised, lines)
  const replacement = await compile(maker, 'factory-v2', revised)
  expect(replacement.files['factory/index.html']?.content).toContain('<dt>Production Lines</dt><dd>6</dd>')
  expect(await read(maker, 'factory-v1', 4)).toEqual(original)
  await siteEngine.publishStaticRelease(replacement)
  await read(maker, 'factory-v2', 6)
  expect(await read(trader, 'trade-v1')).toEqual(tradeSite)
  expect(external).not.toHaveBeenCalled()
})
