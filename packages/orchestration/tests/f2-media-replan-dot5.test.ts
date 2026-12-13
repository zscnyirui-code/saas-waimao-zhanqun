// F2-01/02/03/04/09. The test hands B4 and B5 records and B2's current facts
// to the calendar explicitly. No image bytes, social account or publishing job.
import { randomUUID } from 'node:crypto'
import type { ProductCatalogItem } from '@platform/catalog-facts'
import { createGrowthCalendarAndAnalyticsPro } from '@platform/growth-ops'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('商品主图从低清到补图、撤图、恢复，四周拍摄清单与商品展示引用逐轮对齐', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const network = vi.fn(() => {
    throw new Error('Local calendar only')
  })
  vi.stubGlobal('fetch', network)
  const startMondayIso = '2026-12-14T00:00:00.000Z'
  const now = () => new Date(startMondayIso)
  const runtime = createPlatformBackendRuntime({ now })
  const connect = vi.spyOn(runtime.growthOps, 'connectSocialAccount')
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke')
  const { catalogFacts } = runtime
  const tenantId = randomUUID()
  const actor = { type: 'USER', id: randomUUID() } as const
  const reader = catalogFacts.readerForTenant(tenantId)
  const calendar = createGrowthCalendarAndAnalyticsPro({ now })
  const storefrontBaseUrl = 'https://lighting.example.invalid'
  const photo = (hex: string, width: number, height: number) =>
    catalogFacts.registerAsset({ tenantId, sha256: hex.repeat(64), width, height, origin: 'MERCHANT', hasThirdPartyWatermark: false })
  const thumbnail = photo('a', 150, 150)
  const replacement = photo('b', 1200, 900)
  const control = photo('c', 1000, 800)
  const photos = [thumbnail, replacement, control]
  expect(photos.map((asset) => asset.publishable)).toEqual([false, true, true])

  function save(modelCode: string, primaryAssetId: string | null, productId?: string) {
    const product = catalogFacts.upsertProduct({ tenantId, productId, modelCode, primaryAssetId, categoryCode: 'lighting', variants: [] })
    expect(product).toMatchObject({ id: productId ?? expect.any(String), modelCode, primaryAssetId })
    return product
  }
  const lamp = save('SPOT-10', thumbnail.id)
  const panel = save('PANEL-60', control.id)
  expect(panel.id).not.toBe(lamp.id)
  async function confirmName(product?: ProductCatalogItem) {
    const draft = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: product ? 'PRODUCT' : 'COMPANY',
      subjectId: product?.id ?? null,
      attributeKey: product ? 'model_code' : 'company_name',
      value: { t: 'text', text: product?.modelCode ?? 'Fixture Lighting' },
      sourceKind: 'MERCHANT_INPUT',
    })
    const { confirmed } = await catalogFacts.confirmFact({ tenantId, actor, factId: draft.id, confirmedAtIso: startMondayIso })
    return confirmed.id
  }
  const companyFact = await confirmName()
  const lampFact = await confirmName(lamp)
  const panelFact = await confirmName(panel)

  async function checkPlan(current: ProductCatalogItem, needsPhoto: boolean) {
    // Keep both products AND all confirmed facts in the input, even for a missing
    // photo. The real planner must exclude that product and its fallback references.
    const facts = await reader.confirmedFor('COMPANY', null)
    const products = []
    for (const item of [current, panel]) {
      const [fact] = await reader.confirmedFor('PRODUCT', item.id)
      if (fact?.status !== 'CONFIRMED') throw new Error('Missing confirmed model code')
      facts.push(fact)
      const image = photos.find((asset) => asset.id === item.primaryAssetId)
      products.push({ productId: item.id, modelCode: item.modelCode, hasPublishableMedia: image?.publishable ?? false, confirmedFactId: fact.id })
    }
    expect(facts.map((fact) => fact.id)).toEqual([companyFact, lampFact, panelFact])
    const plan = calendar.generateFourWeekRollingCalendar({
      tenantId,
      startMondayIso,
      targetMarketTimezone: 'Europe/Berlin',
      storefrontBaseUrl,
      platformFrequenciesPerWeek: { linkedin: 2, facebook: 3 },
      products,
      companyConfirmedFacts: facts,
    })
    expect(plan.missingMediaShotList).toEqual(
      needsPhoto
        ? [
            {
              productId: lamp.id,
              modelCode: lamp.modelCode,
              suggestionZh: expect.stringContaining(lamp.modelCode),
            },
          ]
        : [],
    )
    if (needsPhoto) expect(plan.missingMediaShotList[0]?.suggestionZh).toContain('主图')
    for (const week of [0, 1, 2, 3]) {
      const posts = plan.slots.filter((slot) => slot.weekIndex === week)
      expect(posts.filter((slot) => slot.platform === 'linkedin')).toHaveLength(2)
      expect(posts.filter((slot) => slot.platform === 'facebook')).toHaveLength(3)
    }
    expect(plan.slots).toHaveLength(20)
    const allowed = needsPhoto ? [companyFact, panelFact] : [companyFact, lampFact, panelFact]
    for (const slot of plan.slots) {
      expect(slot.status).toBe('PLANNED')
      expect(allowed).toContain(slot.sourceFactId)
      const url = new URL(slot.utmLandingUrl)
      expect(url.origin).toBe(storefrontBaseUrl)
      expect(url.searchParams.get('utm_source')).toBe(slot.platform)
      expect(url.searchParams.get('utm_content')).toBe(slot.slotId)
      if (slot.pillarKind === 'PRODUCT_SHOWCASE') {
        expect([lamp.id, panel.id]).toContain(slot.productId)
        expect(slot.sourceFactId).toBe(slot.productId === lamp.id ? lampFact : panelFact)
        expect(url.pathname).toBe('/products/' + slot.productId)
      } else {
        expect(slot.productId).toBeNull()
        expect(url.pathname).toBe('/')
      }
    }
    for (const id of [lamp.id, panel.id]) {
      const times = plan.slots
        .filter((slot) => slot.productId === id)
        .map((slot) => Date.parse(slot.scheduledAtIso))
        .sort((a, b) => a - b)
      expect(times).toHaveLength(needsPhoto && id === lamp.id ? 0 : 2)
      const [first, second] = times
      if (first !== undefined && second !== undefined) expect(second - first).toBeGreaterThanOrEqual(14 * 86400000)
    }
    return plan
  }
  const first = await checkPlan(lamp, true)
  const before = structuredClone(first)
  await checkPlan(save(lamp.modelCode, replacement.id, lamp.id), false)
  await checkPlan(save(lamp.modelCode, null, lamp.id), true)
  await checkPlan(save(lamp.modelCode, replacement.id, lamp.id), false)
  expect(first).toEqual(before)
  expect(calendar.listPublishProvenance(tenantId)).toEqual([])
  expect(connect).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
