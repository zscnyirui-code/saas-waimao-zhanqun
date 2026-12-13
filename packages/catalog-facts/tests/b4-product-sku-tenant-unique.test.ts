// B4-03 / 0330: product variants share a tenant-scoped SKU namespace.
// Compare trimmed keys without changing the display text. Read through the existing CSV projection.
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const conflict = expect.objectContaining({ name: 'AppError', code: 'conflict' })
const tenant = 'fixture-merchant'
function fixture() {
  const audit = { async record() {} }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts: catalog, audit })
  const csv = () => studio.exportProductsCatalogCsv(tenant)
  const save = (modelCode: string, skus: string[], productId?: string, tenantId = tenant) =>
    catalog.upsertProduct({
      tenantId,
      modelCode,
      categoryCode: 'lighting',
      variants: skus.map((sku) => ({ sku, attributes: {} })),
      ...(productId === undefined ? {} : { productId }),
    })
  return { save, csv }
}

it.each([
  ['AX-10', 'AX-10'],
  [' AX-10  ', 'AX-10'],
  ['AX-10', ' AX-10  '],
])('rejects a new product using an occupied SKU (%j vs %j) without reserving its free sibling', (stored, incoming) => {
  const { save, csv } = fixture()
  save('Birch', ['AX-01', stored])
  const before = csv()
  expect.soft(() => save('Elm', ['BX-10', incoming])).toThrow(conflict)
  expect.soft(csv()).toBe(before)
  expect(save('Cedar', ['BX-10']).variants[0]?.sku).toBe('BX-10')
})

it('rejects an edit of another product atomically, retaining its original SKU and model', () => {
  const { save, csv } = fixture()
  save('Birch', [' AX-10 '])
  const target = save('Elm', ['BX-10', 'BX-11'])
  const before = csv()
  expect.soft(() => save('Changed', ['BX-10', 'CX-10', 'AX-10'], target.id)).toThrow(conflict)
  expect.soft(csv()).toBe(before)
  expect(() => save('Cedar', ['BX-11'])).toThrow(conflict)
  expect(save('Cedar', ['CX-10']).variants[0]?.sku).toBe('CX-10')
})

it('allows own SKU resaves, preserves displayed spaces and releases a replaced SKU', () => {
  const { save } = fixture()
  const product = save('Birch', ['AX-10'])
  const own = save('Birch', [' AX-10 '], product.id)
  expect(own).toMatchObject({ id: product.id, variants: [{ sku: ' AX-10 ' }] })
  expect(save('Birch', [' AX-10 '], product.id)).toStrictEqual(own)
  save('Birch', ['AX-11'], product.id)
  expect(save('Elm', ['AX-10']).id).not.toBe(product.id)
})

it('keeps case-sensitive keys, separates tenants and still rejects duplicates in one input', () => {
  const { save, csv } = fixture()
  save('Birch', ['AX-10'])
  expect(save('Elm', ['ax-10']).variants[0]?.sku).toBe('ax-10')
  const before = csv()
  expect(save('Birch', ['AX-10'], undefined, 'fixture-other').tenantId).toBe('fixture-other')
  expect(() => save('Cedar', ['CX-01', ' CX-01 '])).toThrow(conflict)
  expect(csv()).toBe(before)
})
