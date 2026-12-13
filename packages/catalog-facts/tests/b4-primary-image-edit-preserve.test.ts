// B4-06: omitting a photo edit is different from clearing it.
// Register only in-memory metadata, then inspect the stored product rather than just the response.
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type MediaAssetRecord } from '../src/index.ts'

const tenantId = 'fixture-catalog'
const fields = (modelCode: string, sku: string) => ({ tenantId, modelCode, categoryCode: 'lighting', variants: [{ sku, attributes: {} }] })
const original = fields('Desk lamp', 'DL-1')

function fixture() {
  const audit = { async record() {} }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts: catalog, audit })
  const image = (digit: string, origin: MediaAssetRecord['origin'] = 'MERCHANT', owner = tenantId) =>
    catalog.registerAsset({
      tenantId: owner,
      sha256: digit.repeat(64),
      origin,
      width: 1600,
      height: 1200,
      hasThirdPartyWatermark: false,
    }).id
  const stored = (id: string) => studio.saveProductVersionSnapshot(tenantId, 'fixture-owner', id).product
  const csv = () => studio.exportProductsCatalogCsv(tenantId)
  return { catalog, image, stored, csv }
}

it.each([
  { name: 'omitted', change: fields('Reading lamp', 'DL-1') },
  { name: 'undefined', change: { ...fields('Desk lamp', 'DL-2'), primaryAssetId: undefined } },
])('persists the edit and preserves the current merchant photo when the field is $name', ({ change }) => {
  const { catalog, image, stored, csv } = fixture()
  const photo = image('1')
  const created = catalog.upsertProduct({ ...original, primaryAssetId: photo })
  const result = catalog.upsertProduct({ ...change, productId: created.id })
  const expected = { ...created, modelCode: change.modelCode, variants: change.variants, primaryAssetId: photo }
  expect.soft(result).toStrictEqual(expected)
  expect.soft(stored(created.id)).toStrictEqual(expected)
  expect(csv()).toContain(photo)
})

it('starts without an image, allows merchant replacements and clears only on explicit null', () => {
  const { catalog, image, stored, csv } = fixture()
  const created = catalog.upsertProduct(original)
  expect(created.primaryAssetId).toBeNull()
  const edit = { ...original, productId: created.id }
  for (const id of [image('1'), image('2')]) {
    expect(catalog.upsertProduct({ ...edit, primaryAssetId: id }).primaryAssetId).toBe(id)
    expect(stored(created.id).primaryAssetId).toBe(id)
    expect(csv()).toContain(id)
  }
  expect(catalog.upsertProduct({ ...edit, primaryAssetId: null }).primaryAssetId).toBeNull()
  expect(stored(created.id)).toStrictEqual(created)
})

it('retains the original row after an ineligible, foreign or conflicting edit', () => {
  const { catalog, image, stored, csv } = fixture()
  const created = catalog.upsertProduct({ ...original, primaryAssetId: image('1') })
  catalog.upsertProduct(fields('Wall lamp', 'WL-1'))
  const before = csv()
  const edit = { ...fields('Changed', 'DL-2'), productId: created.id }
  for (const [assetId, code] of [
    [image('2', 'AI'), 'validation_failed'],
    [image('3', 'LICENSED_STOCK'), 'validation_failed'],
    [image('4', 'MERCHANT', 'fixture-other'), 'not_found'],
  ] as const) {
    expect(() => catalog.upsertProduct({ ...edit, primaryAssetId: assetId })).toThrow(expect.objectContaining({ code }))
  }
  expect(() => catalog.upsertProduct({ ...fields('Changed', ' WL-1 '), productId: created.id })).toThrow(expect.objectContaining({ code: 'conflict' }))
  expect(stored(created.id)).toStrictEqual(created)
  expect(csv()).toBe(before)
})
