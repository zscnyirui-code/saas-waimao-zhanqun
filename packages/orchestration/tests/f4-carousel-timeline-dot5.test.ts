// F4-03/04/05. The fixture pairs B5 asset metadata with B2 facts by key and
// explicitly hands the returned carousel to the timeline builder. No video export.
import { randomUUID } from 'node:crypto'
import { type FactValue, formatFactValue } from '@platform/core'
import { createMediaStudioAndOpsPanoramaSuite } from '@platform/growth-ops'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('商品多图帖改序后竖版分镜保留每张图对应的已确认字幕，更正不回写旧预览', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const network = vi.fn(() => {
    throw new Error('Local storyboard only')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T09:00:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const connect = vi.spyOn(runtime.growthOps, 'connectSocialAccount')
  const studio = createMediaStudioAndOpsPanoramaSuite({ now })
  const render = vi.spyOn(studio, 'generateShortClipViaAdapter')
  const { catalogFacts } = runtime
  const tenantId = randomUUID()
  const actor = { type: 'USER', id: randomUUID() } as const
  const photo = (digit: string) => {
    const file = catalogFacts.registerAsset({
      tenantId,
      sha256: digit.repeat(64),
      width: 1080,
      height: 1920,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })
    expect(file.publishable).toBe(true)
    return file.id
  }
  const assets = {
    model_code: photo('1'),
    wattage: photo('2'),
    luminous_flux: photo('3'),
    material: photo('4'),
    finish: photo('5'),
    weight: photo('6'),
    brand: photo('7'),
  }
  type Key = keyof typeof assets
  expect(new Set(Object.values(assets)).size).toBe(7)
  const product = catalogFacts.upsertProduct({
    tenantId,
    modelCode: 'SPOT-12',
    categoryCode: 'lighting',
    primaryAssetId: assets.model_code,
    variants: [],
  })
  const draft = (attributeKey: Key, value: FactValue) =>
    catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey,
      value,
      sourceKind: 'MERCHANT_INPUT',
    })
  const confirm = (factId: string) => catalogFacts.confirmFact({ tenantId, actor, factId, confirmedAtIso: now().toISOString() })
  const seed: [Key, FactValue][] = [
    ['model_code', { t: 'text', text: product.modelCode }],
    ['wattage', { t: 'number', n: 12, unit: 'W' }],
    ['luminous_flux', { t: 'number', n: 1250, unit: 'lm' }],
    ['material', { t: 'text', text: 'Aluminium' }],
    ['finish', { t: 'text', text: 'Matte white' }],
    ['weight', { t: 'number', n: 0.45, unit: 'kg' }],
    ['brand', { t: 'text', text: 'Studio & Field' }],
  ]
  const confirmedIds = new Map<Key, string>()
  for (const [key, value] of seed) {
    const result = await confirm((await draft(key, value)).id)
    confirmedIds.set(key, result.confirmed.id)
  }

  const reader = catalogFacts.readerForTenant(tenantId)
  const track = 'royalty-free-b2b-ambient-01'
  async function preview(order: readonly Key[], durationSec: 15 | 30, expected: readonly [string, string][]) {
    const facts = await reader.confirmedFor('PRODUCT', product.id)
    expect(facts).toHaveLength(7)
    const captions = order.map((key) => {
      const fact = facts.find((item) => item.attributeKey === key)
      if (fact?.status !== 'CONFIRMED') throw new Error('Missing confirmed ' + key)
      expect(fact.id).toBe(confirmedIds.get(key))
      return formatFactValue(fact.value, 'en')
    })
    const carousel = studio.assembleCarouselPost({ slideAssetIds: order.map((key) => assets[key]), captions })
    const rows = expected.map(([assetId, caption]) => ({ assetId, caption }))
    expect(carousel).toEqual({ slideCount: 7, slides: rows })
    const timeline = studio.buildSlideshowVideoTimeline({
      slideAssetIds: carousel.slides.map((slide) => slide.assetId),
      captions: carousel.slides.map((slide) => slide.caption),
      durationSec,
      ratio: '9:16',
      selectedMusicTrackId: track,
    })
    expect(timeline).toMatchObject({ durationSec, ratio: '9:16', trackId: track, trackLicenseVerified: true })
    expect(timeline.scenes.map(({ index, assetId, caption }) => ({ index, assetId, caption }))).toEqual(rows.map((row, index) => ({ index, ...row })))
    // Neither endpoint duration divides evenly by seven. Check all internal
    // transitions for gaps or overlaps, not just the outer boundaries.
    let cursor = 0
    for (const scene of timeline.scenes) {
      expect(scene.startSec).toBe(cursor)
      expect(scene.endSec).toBeGreaterThan(scene.startSec)
      cursor = scene.endSec
    }
    expect(cursor).toBe(durationSec)
    return { carousel, timeline }
  }

  const initial = await preview(
    seed.map(([key]) => key),
    15,
    [
      [assets.model_code, 'SPOT-12'],
      [assets.wattage, '12 W'],
      [assets.luminous_flux, '1,250 lm'],
      [assets.material, 'Aluminium'],
      [assets.finish, 'Matte white'],
      [assets.weight, '0.45 kg'],
      [assets.brand, 'Studio & Field'],
    ],
  )
  const original = structuredClone(initial)
  const correction = await draft('luminous_flux', { t: 'number', n: 1375.5, unit: 'lm' })
  expect(correction.status).toBe('DRAFT')
  const reordered = ['brand', 'finish', 'weight', 'model_code', 'material', 'wattage', 'luminous_flux'] as const
  const revisedRows = (flux: string): [string, string][] => [
    [assets.brand, 'Studio & Field'],
    [assets.finish, 'Matte white'],
    [assets.weight, '0.45 kg'],
    [assets.model_code, 'SPOT-12'],
    [assets.material, 'Aluminium'],
    [assets.wattage, '12 W'],
    [assets.luminous_flux, flux],
  ]
  const pending = await preview(reordered, 30, revisedRows('1,250 lm'))
  const beforeApproval = structuredClone(pending)
  expect((await confirm(correction.id)).supersededFactId).toBe(confirmedIds.get('luminous_flux'))
  confirmedIds.set('luminous_flux', correction.id)
  await preview(reordered, 30, revisedRows('1,375.5 lm'))
  expect(pending).toEqual(beforeApproval)
  expect(initial).toEqual(original)
  expect(connect).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
  expect(render).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
