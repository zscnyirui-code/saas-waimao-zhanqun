// C2-01/03/06/07, B5-01/03. The merchant explicitly adopts the assigned slot on a fixed
// product page. This exercises metadata and buyer HTML, not image uploads or automatic layout.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer, type RenderAssetMeta } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const now = () => new Date('2026-12-13T12:00:00.000Z')
const route = '/products/panel-lamp'
const caption = 'Square panel lamp viewed from the front'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('leaves a product unillustrated until a usable merchant photo is assigned and republished, without changing the specification', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external requests in this fixture')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime({ now })
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(new Error('No model calls'))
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
  const ip = '192.0.2.78'
  const otp = await tenancy.requestLoginOtp({ email: 'panel-lamp@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'panel-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-lighting',
    idempotencyKey: 'register-fixture-lighting',
    ip,
  })
  const tenantId = tenant.id
  const actor = { type: 'USER' as const, id: owner.userId }
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-lighting')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const product = { tenantId, modelCode: 'Panel Lamp', categoryCode: 'lighting', variants: [{ sku: 'panel-38', attributes: {} }] }
  const lamp = catalogFacts.upsertProduct(product)
  expect(lamp.primaryAssetId).toBeNull()
  const power = await catalogFacts.createCandidateFact({
    tenantId,
    actor,
    subjectType: 'PRODUCT',
    subjectId: lamp.id,
    attributeKey: 'wattage',
    value: { t: 'number', n: 38, unit: 'W' },
    sourceKind: 'MERCHANT_INPUT',
  })
  const receipt = await catalogFacts.confirmFact({ tenantId, actor, factId: power.id, confirmedAtIso: now().toISOString() })
  expect(receipt.confirmed).toMatchObject({ id: power.id, status: 'CONFIRMED', confirmedByUserId: owner.userId })

  function register(origin: 'MERCHANT' | 'LICENSED_STOCK' | 'AI', digit: string, width: number, height: number) {
    return catalogFacts.registerAsset({ tenantId, origin, sha256: digit.repeat(64), width, height, hasThirdPartyWatermark: false })
  }
  const stock = register('LICENSED_STOCK', 'a', 1600, 1600)
  const generated = register('AI', 'b', 1600, 1600)
  const thumbnail = register('MERCHANT', 'c', 150, 150)
  const pool = [stock, generated, thumbnail]
  expect(pool.map((asset) => asset.publishable)).toEqual([true, true, false])

  function assign() {
    // The decorative slot comes first and prefers the same ratio; it must not take the only real photo.
    const result = builder.assignMerchantAssetsToSlots({
      slots: [
        { slotId: 'decor', requiresRealMerchantPhoto: false, preferredAspectRatio: 1 },
        { slotId: 'product', requiresRealMerchantPhoto: true, preferredAspectRatio: 1 },
      ],
      availableAssets: pool.map((asset) => ({ ...asset, assetId: asset.id })),
    })
    expect(result.decor).toEqual({ assetId: stock.id, placeholderNeeded: false })
    if (!result.product) throw new Error('Missing product slot')
    return result.product
  }

  async function compile(releaseId: string, slot: ReturnType<typeof assign>) {
    const facts = await catalogFacts.readerForTenant(tenantId).confirmedFor('PRODUCT', lamp.id)
    const preset = builder.selectIndustryPageBlocks({ pack: { code: 'lighting' }, pageType: 'PRODUCT', confirmedFacts: facts })
    expect(preset.find((block) => block.type === 'SpecTable')?.props.source).toEqual({
      kind: 'rows',
      rows: [{ label: 'Wattage', value: { $fact: power.id } }],
    })
    const media = slot.placeholderNeeded ? { kind: 'none' } : { kind: 'image', image: { assetId: slot.assetId, alt: caption } }
    const content = preset.map((block) => (block.type === 'Hero' ? { ...block, props: { ...block.props, headline: lamp.modelCode, media } } : block))
    const en = { root: { props: { title: lamp.modelCode } }, content }
    const demo = buildDemoCompileInput()
    const pages = [...demo.site.pages]
    pages.push({ id: 'c2000000-0000-4000-8000-000000000714', type: 'CUSTOM', route, document: { schemaVersion: 1, locales: { en } } })
    const assets = new Map<string, RenderAssetMeta>()
    for (const asset of pool) {
      const { id, width, height, sha256 } = asset
      assets.set(id, { id, width, height, contentSha256: sha256, publicPath: '/assets/' + id + '.webp', altText: 'Generic library description' })
    }
    const { files } = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      baseUrl,
      releaseId,
      today: now().toISOString().slice(0, 10),
      site: { pages, settings: { ...demo.site.settings, locales: ['en'] } },
      confirmedFacts: new Map(facts.map((fact) => [fact.id, fact])),
      assets,
    })
    return { tenantId, releaseId, trustLevel: demo.trustLevel, files }
  }

  async function read(releaseId: string) {
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
    const response = await worker.fetch(new Request(baseUrl + route))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
    expect(main).toContain('Panel Lamp')
    expect(main).toContain('<th scope="row">Wattage</th><td>38 W</td>')
    for (const other of [stock, generated, thumbnail]) expect(html).not.toContain(other.id)
    return { html, images: main.match(/<img\b[^>]*>/g) ?? [] }
  }

  const gap = assign()
  expect(gap).toEqual({ assetId: null, placeholderNeeded: true })
  await siteEngine.publishStaticRelease(await compile('panel-v1', gap))
  const original = await read('panel-v1')
  expect(original.images).toHaveLength(0)
  expect(original.html).not.toContain(caption)

  const photo = register('MERCHANT', 'd', 1440, 1320)
  expect(photo.publishable).toBe(true)
  pool.push(photo)
  const selected = assign()
  expect(selected).toEqual({ assetId: photo.id, placeholderNeeded: false })
  const revised = catalogFacts.upsertProduct({ ...product, productId: lamp.id, primaryAssetId: selected.assetId })
  expect(revised).toMatchObject({ id: lamp.id, primaryAssetId: photo.id })
  const next = await compile('panel-v2', selected)
  expect(await read('panel-v1')).toEqual(original)
  await siteEngine.publishStaticRelease(next)
  const { images } = await read('panel-v2')
  expect(images).toHaveLength(1)
  expect(images[0]).toContain('src="/assets/' + photo.id + '.webp"')
  expect(images[0]).toContain('alt="' + caption + '"')
  expect(images[0]).toContain('width="1440"')
  expect(images[0]).toContain('height="1320"')
  expect(invoke).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
