// B4-03 / 0330: a submitted variant requires an attribute map. An empty map is valid.
// Only the final variant is malformed; its ordinary JSON payload models a merchant request.
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductVariantInput } from '../src/index.ts'

const tenantId = 'fixture-lighting'
const invalid = expect.objectContaining({ name: 'AppError', code: 'invalid_input' })
const conflict = expect.objectContaining({ name: 'AppError', code: 'conflict' })
const blank = (sku: string): ProductVariantInput => ({ sku, attributes: {} })
const custom = (sku: string): ProductVariantInput => ({
  sku,
  attributes: {
    x_beam_modes: { t: 'list', items: ['Wide', 'Narrow'] },
    x_mount_depth: { t: 'number', n: 12, unit: 'mm' },
  },
})

function fixture() {
  const audit = { async record() {} }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ audit, catalogFacts: catalog })
  const save = (modelCode: string, variants: ProductVariantInput[], productId?: string) =>
    catalog.upsertProduct({
      tenantId,
      modelCode,
      categoryCode: 'lighting',
      variants,
      ...(productId === undefined ? {} : { productId }),
    })
  const csv = () => studio.exportProductsCatalogCsv(tenantId)
  const readSnapshot = (id: string) => studio.saveProductVersionSnapshot(tenantId, 'fixture-editor', id).product
  return { save, csv, readSnapshot }
}

const malformed = [
  { label: 'missing', fields: {} },
  { label: 'null', fields: { attributes: null } },
  { label: 'empty array', fields: { attributes: [] } },
  { label: 'list of valid typed values', fields: { attributes: [{ t: 'number', n: 12, unit: 'mm' }] } },
  { label: 'number', fields: { attributes: 1 } },
  { label: 'boolean', fields: { attributes: false } },
  { label: 'empty string', fields: { attributes: '' } },
  { label: 'plain string', fields: { attributes: 'Wide' } },
]

it.each(malformed)('rejects $label attributes on creation without creating a product or claiming sibling SKUs', ({ fields }) => {
  const { save, csv } = fixture()
  const before = csv()
  const last = { sku: 'B', ...fields } as unknown as ProductVariantInput
  expect.soft(() => save('Fixture', [custom('A'), last])).toThrow(invalid)
  expect(csv()).toBe(before)
  const corrected = [custom('A'), blank('B')]
  expect(save('Fixture', corrected).variants).toStrictEqual(corrected)
})

it.each(malformed)('rejects $label attributes on edit without replacing the model, options or current SKUs', ({ fields }) => {
  const { save, csv, readSnapshot } = fixture()
  const created = save('Original', [custom('A'), blank('B')])
  const before = csv()
  const last = { sku: 'D', ...fields } as unknown as ProductVariantInput
  expect.soft(() => save('Changed', [custom('C'), last], created.id)).toThrow(invalid)
  expect.soft(csv()).toBe(before)
  expect(readSnapshot(created.id)).toStrictEqual(created)
  expect(() => save('Other', [blank('B')])).toThrow(conflict)
  expect(save('Other', [blank('C'), blank('D')]).variants).toHaveLength(2)
})

it('preserves empty objects and custom typed attributes while rejecting duplicate nonempty combinations', () => {
  const { save, readSnapshot } = fixture()
  const variants = [blank('A'), blank('B'), custom('C')]
  const created = save('Original', variants)
  expect(readSnapshot(created.id).variants).toStrictEqual(variants)
  expect(() => save('Changed', [custom('C'), custom('D')], created.id)).toThrow(conflict)
  expect(readSnapshot(created.id)).toStrictEqual(created)
})
