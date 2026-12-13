// B4-06 / B5-01 / 0330: a registered asset must be a merchant upload to be the primary product image.
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type MediaAssetRecord } from '../src/index.ts'

const tenantId = 'fixture-merchant'
const product = { tenantId, modelCode: 'Birch', categoryCode: 'lighting', variants: [{ sku: 'B12', attributes: {} }] }
function fixture() {
  const audit = { async record() {} }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts: catalog, audit, now: () => new Date('2026-12-13T10:00:00Z') })
  const asset = (origin: MediaAssetRecord['origin'], owner = tenantId) =>
    catalog.registerAsset({
      tenantId: owner,
      origin,
      sha256: { MERCHANT: 'a', AI: 'b', LICENSED_STOCK: 'c' }[origin].repeat(64),
      width: 1600,
      height: 900,
      hasThirdPartyWatermark: false,
    })
  const csv = () => studio.exportProductsCatalogCsv(tenantId)
  const snapshot = (id: string) => studio.saveProductVersionSnapshot(tenantId, 'fixture-owner', id).product
  return { catalog, asset, csv, snapshot }
}

it.each(['LICENSED_STOCK', 'AI'] as const)('does not create a new product with a registered %s primary image', (origin) => {
  const { catalog, asset, csv } = fixture()
  const image = asset(origin)
  expect(image.origin).toBe(origin)
  const before = csv()
  expect
    .soft(() => catalog.upsertProduct({ ...product, primaryAssetId: image.id }))
    .toThrow(expect.objectContaining({ name: 'AppError', code: 'validation_failed' }))
  expect(csv()).toBe(before)
})

it.each(['LICENSED_STOCK', 'AI'] as const)('rejects a %s replacement without changing the previous product or its merchant image', (origin) => {
  const { catalog, asset, csv, snapshot } = fixture()
  const photo = asset('MERCHANT')
  const original = catalog.upsertProduct({ ...product, primaryAssetId: photo.id })
  expect(original.primaryAssetId).toBe(photo.id)
  const before = csv()
  expect(before).toContain(photo.id)
  const attempted = {
    ...product,
    productId: original.id,
    modelCode: 'Changed',
    variants: [{ sku: 'Changed', attributes: {} }],
    primaryAssetId: asset(origin).id,
  }
  expect.soft(() => catalog.upsertProduct(attempted)).toThrow(expect.objectContaining({ name: 'AppError', code: 'validation_failed' }))
  expect.soft(csv()).toBe(before)
  expect(snapshot(original.id)).toStrictEqual(original)
})

it('keeps foreign assets unavailable regardless of origin and accepts a same-tenant merchant image', () => {
  const { catalog, asset, csv, snapshot } = fixture()
  const before = csv()
  for (const origin of ['MERCHANT', 'LICENSED_STOCK'] as const) {
    const other = asset(origin, 'fixture-other')
    expect(() => catalog.upsertProduct({ ...product, primaryAssetId: other.id })).toThrow(expect.objectContaining({ name: 'AppError', code: 'not_found' }))
  }
  expect(csv()).toBe(before)
  const local = asset('MERCHANT')
  const created = catalog.upsertProduct({ ...product, primaryAssetId: local.id })
  expect(snapshot(created.id)).toMatchObject({ id: created.id, tenantId, primaryAssetId: local.id })
})
