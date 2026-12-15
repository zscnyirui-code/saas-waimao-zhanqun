// B4-06/08/13 (#1058): a saved ACTIVE product is not a reservation for a retired photo.
// Metadata and PIM snapshots only; no files, publication, retention or network service.
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const shop = 'studio-one'
const actor = { type: 'USER', id: 'catalog-owner' } as const

async function fixture() {
  const audit = { async record() {} }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts: catalog, audit, now: () => new Date('2026-12-14T08:00:00Z') })
  const photo = (tenantId: string, digit: string) =>
    catalog.registerAsset({ tenantId, sha256: digit.repeat(64), origin: 'MERCHANT', hasThirdPartyWatermark: false, width: 1800, height: 1400 }).id
  const a = photo(shop, 'a'),
    b = photo(shop, 'b')
  const category = studio.upsertCategoryNode({ tenantId: shop, code: 'lighting', names: { en: 'Lighting' }, parentId: null })
  const control = (tenantId: string, digit: string) => {
    const item = catalog.upsertProduct({ tenantId, modelCode: 'Wall', categoryCode: category.code, variants: [], primaryAssetId: photo(tenantId, digit) })
    studio.saveProductVersionSnapshot(tenantId, actor.id, item.id)
    return () => ({ row: row(tenantId, item.id), history: studio.listProductVersions(tenantId, item.id) })
  }
  // Both a different item in this shop and the same original photo digest in another shop are independent.
  const local = control(shop, 'c'),
    foreign = control('studio-two', 'a')
  function row(tenantId: string, id: string) {
    return studio
      .exportProductsCatalogCsv(tenantId)
      .split(/\r?\n/)
      .find((line) => line.startsWith(id + ','))
  }
  function save(modelCode: string, primaryAssetId: string, productId?: string) {
    const item = catalog.upsertProduct({
      tenantId: shop,
      productId,
      categoryCode: category.code,
      modelCode,
      primaryAssetId,
      variants: [{ sku: modelCode + '-W', attributes: { wattage: { t: 'number', n: 12, unit: 'W' } } }],
    })
    studio.upsertProductLocalizedCopy({
      tenantId: shop,
      productId: item.id,
      locale: 'en',
      primaryLocale: 'en',
      enabledLocales: ['en'],
      copy: { title: modelCode, descriptionBody: 'Desk lamp ' + modelCode, bulletPoints: ['White housing'] },
    })
    return item.id
  }
  const id = save('Desk-A', a)
  studio.assignProductCategories(shop, id, [category.id])
  studio.setProductPricePolicy(shop, id, { mode: 'INQUIRY_ONLY', currency: 'USD' })
  await studio.activateProductWithGate(shop, actor, id)
  const snapshot = () => studio.saveProductVersionSnapshot(shop, actor.id, id)
  const history = () => studio.listProductVersions(shop, id)
  function checkLive(modelCode: string, assetId: string) {
    expect(row(shop, id)).toBe([id, modelCode, category.code, 'ACTIVE', '1', modelCode + '-W', assetId].join(','))
    expect(studio.evaluateProductCompleteness(shop, id).publishReady).toBe(true)
    expect(studio.buildResponsiveImageDerivatives({ tenantId: shop, assetId }).length).toBeGreaterThan(0)
  }
  checkLive('Desk-A', a)
  const first = snapshot()
  expect(save('Desk-B', b, id)).toBe(id)
  const second = snapshot()
  const controlBefore = structuredClone([local(), foreign()])
  function checkState(expected: typeof first) {
    const { modelCode, primaryAssetId } = expected.product
    checkLive(modelCode, primaryAssetId ?? '')
    expect(history()).toStrictEqual([first, second])
    expect([local(), foreign()]).toStrictEqual(controlBefore)
  }
  checkState(second)
  const removeOriginal = async () => {
    await expect(studio.deleteAssetSafely(shop, actor, a)).resolves.toStrictEqual({ deleted: true })
    expect(() => studio.buildResponsiveImageDerivatives({ tenantId: shop, assetId: a })).toThrow(expect.objectContaining({ code: 'not_found' }))
    checkState(second)
  }
  const restore = () => studio.restoreProductVersion(shop, actor.id, id, first.version)
  return { first, second, removeOriginal, restore, checkState }
}

it('restores the ACTIVE snapshot and live photo A if the original still exists without changing either snapshot', async () => {
  const f = await fixture()
  expect(f.restore()).toStrictEqual(f.first)
  f.checkState(f.first)
})

it('rejects an ACTIVE snapshot whose photo A was removed, preserving live B and both versions', async () => {
  const f = await fixture()
  await f.removeOriginal()
  expect(() => f.restore()).toThrow(expect.objectContaining({ name: 'AppError' }))
  f.checkState(f.second)
})
