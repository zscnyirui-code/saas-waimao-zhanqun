// B5-01/03/04/09 and B4-06/08: synthetic asset metadata in a fresh in-memory PIM.
// The caller supplies the page binding. No actual publishing, pixel processing or object-store cleanup.
import type { AuditEntry, AuditSink } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductCatalogItem } from '../src/index.ts'

it('两个在架型号换用白底图且发布页不再引用后才可清理共享原图，重登同摘要不带回旧图说明', async () => {
  const tenantId = 'fixture-shared-light'
  const actor = { type: 'USER', id: 'fixture-owner' } as const
  const events: AuditEntry[] = []
  const audit: AuditSink = {
    async record(event) {
      events.push(event)
    },
  }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts: catalog, audit, now: () => new Date('2026-12-13T11:00:00Z') })
  const removals = () => events.filter((event) => event.action === 'media.asset.delete')
  const register = () =>
    catalog.registerAsset({ tenantId, sha256: '7'.repeat(64), origin: 'MERCHANT', hasThirdPartyWatermark: false, width: 1800, height: 1600 })
  const original = register()
  const duplicate = register()
  expect(original).toMatchObject({ origin: 'MERCHANT', publishable: true })
  expect(duplicate.id).toBe(original.id)
  const descriptions = (assetId: string) => studio.generateMultilingualAltDrafts({ tenantId, assetId, locales: ['en', 'zh-CN'], confirmedFacts: [] })
  const originalAlt = { en: { altText: 'Round lamp on a workbench', confirmed: true }, 'zh-CN': { altText: '工作台上的圆形灯具', confirmed: true } }
  studio.confirmAssetAltText(tenantId, original.id, 'en', originalAlt.en.altText)
  studio.confirmAssetAltText(tenantId, duplicate.id, 'zh-CN', originalAlt['zh-CN'].altText)
  expect(descriptions(original.id)).toEqual(originalAlt)

  const category = studio.upsertCategoryNode({ tenantId, code: 'lighting', names: { en: 'Lighting' }, parentId: null })
  async function activate(modelCode: string, n: number, primaryAssetId: string) {
    const item = catalog.upsertProduct({
      tenantId,
      modelCode,
      categoryCode: category.code,
      primaryAssetId,
      variants: [{ sku: modelCode + '-W', attributes: { wattage: { t: 'number', n, unit: 'W' } } }],
    })
    const productId = item.id
    studio.assignProductCategories(tenantId, productId, [category.id])
    studio.setProductPricePolicy(tenantId, productId, { mode: 'INQUIRY_ONLY', currency: 'USD' })
    studio.upsertProductLocalizedCopy({
      tenantId,
      productId,
      locale: 'en',
      primaryLocale: 'en',
      enabledLocales: ['en'],
      copy: { title: modelCode, descriptionBody: 'Round work lamp', bulletPoints: ['White housing'] },
    })
    const active = await studio.activateProductWithGate(tenantId, actor, productId)
    expect(active).toMatchObject({ id: productId, status: 'ACTIVE', primaryAssetId })
    return active
  }
  const small = await activate('Panel-S', 16, original.id)
  const large = await activate('Panel-L', 24, duplicate.id)
  function checkCatalog(first: string, second: string) {
    // All fixture fields are comma-free. Read both fresh export rows as well as the image-readiness gate.
    const rows = studio.exportProductsCatalogCsv(tenantId).split(/\r?\n/).slice(1)
    expect(rows).toHaveLength(2)
    for (const [item, id] of [
      [small, first],
      [large, second],
    ] as const) {
      expect(rows).toContain([item.id, item.modelCode, category.code, 'ACTIVE', '1', item.modelCode + '-W', id].join(','))
      expect(studio.evaluateProductCompleteness(tenantId, item.id).publishReady).toBe(true)
    }
  }
  const binding = { tenantId, assetId: original.id, pageId: 'fixture-family-catalogue' }
  const remove = () => studio.deleteAssetSafely(tenantId, actor, original.id)
  function checkRetained(first: string) {
    checkCatalog(first, original.id)
    expect(descriptions(original.id)).toEqual(originalAlt)
    expect(removals()).toEqual([])
  }
  studio.bindAssetToPage({ ...binding, pageStatus: 'PUBLISHED' })
  await expect(remove()).rejects.toMatchObject({ code: 'conflict', details: { publishedPages: [binding.pageId] } })
  checkRetained(original.id)
  studio.unbindAssetFromPage(binding)
  await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
  checkRetained(original.id)

  const { cutoutAsset: white } = studio.createWhiteBgCutoutSpec({ tenantId, sourceAssetId: original.id, brightnessDeltaPct: 5 })
  expect(white).toMatchObject({ origin: 'MERCHANT', publishable: true })
  expect(white.id).not.toBe(original.id)
  expect(white.sha256).not.toBe(original.sha256)
  const whiteText = 'Round lamp against a white background'
  studio.confirmAssetAltText(tenantId, white.id, 'en', whiteText)
  function replace(item: ProductCatalogItem) {
    const updated = catalog.upsertProduct({
      tenantId,
      productId: item.id,
      modelCode: item.modelCode,
      categoryCode: item.categoryCode,
      variants: item.variants,
      primaryAssetId: white.id,
    })
    expect(updated).toMatchObject({ id: item.id, status: 'ACTIVE', primaryAssetId: white.id, variants: item.variants })
  }
  replace(small)
  await expect(remove()).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining(large.id) })
  checkRetained(white.id)
  replace(large)
  checkCatalog(white.id, white.id)
  await expect(remove()).resolves.toEqual({ deleted: true })
  await expect(remove()).rejects.toMatchObject({ code: 'not_found' })
  const fresh = register()
  expect(fresh.sha256).toBe(original.sha256)
  expect(fresh.id).not.toBe(original.id)
  expect(register().id).toBe(fresh.id)
  expect(descriptions(fresh.id)).toEqual({
    en: { altText: expect.any(String), confirmed: false },
    'zh-CN': { altText: expect.any(String), confirmed: false },
  })
  const defaults = descriptions(fresh.id)
  expect(defaults.en?.altText).not.toBe(originalAlt.en.altText)
  expect(defaults['zh-CN']?.altText).not.toBe(originalAlt['zh-CN'].altText)
  expect(descriptions(white.id).en).toEqual({ altText: whiteText, confirmed: true })
  checkCatalog(white.id, white.id)
  expect(removals()).toEqual([{ tenantId, actor, action: 'media.asset.delete', targetType: 'media_asset', targetId: original.id }])
})
