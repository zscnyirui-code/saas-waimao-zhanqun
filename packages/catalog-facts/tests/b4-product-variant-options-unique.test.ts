// B4-03 / 0330 product_variant_options_uq: compare nonempty option maps within one product.
// JSON object order is immaterial, but list positions and the complete typed values matter.
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductVariantInput } from '../src/index.ts'

const conflict = expect.objectContaining({ name: 'AppError', code: 'conflict' })
const tenantId = 'fixture-catalog'
const power = { t: 'number', n: 12, unit: 'W' } as const
const color = { t: 'text', text: 'White' } as const
const options = { power, color }
type Options = ProductVariantInput['attributes']
const variant = (sku: string, attributes: Options): ProductVariantInput => ({ sku, attributes })

function fixture() {
  const audit = { async record() {} }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ audit, catalogFacts: catalog })
  const save = (modelCode: string, variants: ProductVariantInput[], productId?: string, tenant = tenantId) =>
    catalog.upsertProduct({
      tenantId: tenant,
      modelCode,
      categoryCode: 'lighting',
      variants,
      ...(productId === undefined ? {} : { productId }),
    })
  const csv = () => studio.exportProductsCatalogCsv(tenantId)
  const snapshot = (id: string) => studio.saveProductVersionSnapshot(tenantId, 'fixture-editor', id)
  return { save, csv, studio, snapshot }
}

it.each([
  { name: 'identical', repeat: structuredClone(options) },
  { name: 'reordered attribute keys', repeat: { color, power } },
])('rejects $name options on separate SKUs at creation, reserving no row or sibling SKU', ({ repeat }) => {
  const { save, csv } = fixture()
  const before = csv()
  const siblings = [variant('A', options), variant('B', { power })]
  expect.soft(() => save('Lamp', [...siblings, variant('C', repeat)])).toThrow(conflict)
  expect.soft(csv()).toBe(before)
  expect(save('Lamp', siblings).variants).toStrictEqual(siblings)
})

it('rejects reordered fields within one FactValue atomically, retaining previous history, model and SKU ownership', () => {
  const { save, csv, studio, snapshot } = fixture()
  const created = save('Original', [variant('A', { power }), variant('B', { power: { t: 'number', n: 8, unit: 'W' } })])
  const version = snapshot(created.id)
  const before = csv()
  const duplicate = [variant('C', { power }), variant('D', { power: { unit: 'W', n: 12, t: 'number' } })]
  expect.soft(() => save('Changed', duplicate, created.id)).toThrow(conflict)
  expect.soft(csv()).toBe(before)
  expect(studio.listProductVersions(tenantId, created.id)).toStrictEqual([version])
  expect.soft(snapshot(created.id).product).toStrictEqual(created)
  expect.soft(() => save('Other', [variant('B', {})])).toThrow(conflict)
  expect(save('Other', [variant('C', {})]).variants[0]?.sku).toBe('C')
})

it('preserves placeholders, different magnitudes, units and ordered list entries', () => {
  const { save, snapshot } = fixture()
  const variants = [
    variant('Blank A', {}),
    variant('Blank B', {}),
    variant('Unit A', { power }),
    variant('Unit B', { power: { ...power, unit: 'kW' } }),
    variant('Value', { power: { ...power, n: 24 } }),
    variant('List A', { colors: { t: 'list', items: ['White', 'Blue'] } }),
    variant('List B', { colors: { t: 'list', items: ['Blue', 'White'] } }),
  ]
  const created = save('Fixture', variants)
  expect(snapshot(created.id).product.variants).toStrictEqual(variants)
  expect(save('Fixture', variants, created.id)).toStrictEqual(created)
})

it('permits reuse across products and across tenants without broadening SKU scope', () => {
  const { save } = fixture()
  const first = save('Lamp', [variant('A', options)])
  expect(save('Lamp 2', [variant('B', options)]).id).not.toBe(first.id)
  expect(save('Lamp', [variant('A', options)], undefined, 'fixture-other').tenantId).toBe('fixture-other')
  expect(() => save('Lamp 3', [variant('A', { power })])).toThrow(conflict)
})
