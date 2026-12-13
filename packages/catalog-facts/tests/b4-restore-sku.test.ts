// B4-03/13: compare a saved version with the current tenant catalogue, not other snapshots.
// Synthetic, in-memory PIM only. The datasheet renderer is a readback of the live localized copy.
import type { AuditEntry } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductVariantInput } from '../src/index.ts'

const shop = 'fixture-studio-a',
  other = 'fixture-studio-b',
  user = 'fixture-editor'
const locales = ['en', 'zh-CN'] as const
const variant = (sku: string, cct: string): ProductVariantInput => ({ sku, attributes: { color_temperature_cct: { t: 'list', items: [cct] } } })

function fixture(oldSku: string, currentSku = 'AX-101') {
  const events: AuditEntry[] = []
  const audit = {
    async record(event: AuditEntry) {
      events.push(event)
    },
  }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts: catalog, audit, now: () => new Date('2026-12-13T14:00:00Z') })
  function save(tenantId: string, modelCode: string, variants: ProductVariantInput[], productId?: string) {
    const item = catalog.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants, ...(productId ? { productId } : {}) })
    for (const locale of locales) {
      const title = (locale === 'en' ? 'Fixture ' : '示例 ') + modelCode
      studio.upsertProductLocalizedCopy({
        tenantId,
        productId: item.id,
        locale,
        primaryLocale: 'en',
        enabledLocales: locales,
        copy: { title, descriptionBody: title + ' body', bulletPoints: [title + ' detail'] },
      })
    }
    return studio.saveProductVersionSnapshot(tenantId, user, item.id)
  }
  function view(tenantId: string, productId: string) {
    const copy = locales.map(
      (locale) =>
        studio.generateProductDatasheetHtml({
          tenantId,
          productId,
          locale,
          today: '2026-12-13',
          confirmedFacts: [],
          verificationUrl: 'https://fixture.example.test/check',
        }).html,
    )
    return { matrix: studio.buildVariantComparisonMatrix(tenantId, productId), copy }
  }
  const history = (tenantId: string, productId: string) => studio.listProductVersions(tenantId, productId)
  const state = (tenantId: string, ...ids: string[]) =>
    structuredClone({
      csv: studio.exportProductsCatalogCsv(tenantId),
      products: ids.map((id) => ({ view: view(tenantId, id), versions: history(tenantId, id) })),
    })
  const first = save(shop, 'Desk-Old', [variant('AX-001', '2700 K'), variant(oldSku, '3000 K')])
  const id = first.product.id
  const original = view(shop, id)
  const second = save(shop, 'Desk-New', [variant('AX-001', '2700 K'), variant(currentSku, '5000 K')], id)
  const restore = () => studio.restoreProductVersion(shop, user, id, first.version)
  const wall = (tenantId: string, sku: string, productId?: string) =>
    save(tenantId, 'Wall', [variant('WX-002', '3500 K'), variant(sku, '4000 K')], productId).product.id
  return { id, first, second, original, view, history, state, events, restore, wall }
}

it.each([
  ['AX-100', 'AX-100'],
  [' AX-100  ', 'AX-100'],
  ['AX-100', '  AX-100 '],
])('rejects a second variant whose old SKU %j is now held as %j without changing either product', (oldSku, occupied) => {
  const f = fixture(oldSku)
  const wall = f.wall(shop, occupied)
  expect(f.history(shop, f.id)).toStrictEqual([f.first, f.second])
  const current = f.view(shop, f.id)
  expect(current.matrix.rows.map((row) => row.sku)).toStrictEqual(['AX-001', 'AX-101'])
  for (const sheet of current.copy) expect(sheet).toContain('Desk-New')
  const before = f.state(shop, f.id, wall)
  const auditBefore = structuredClone(f.events)
  expect(() => f.restore()).toThrow(expect.objectContaining({ name: 'AppError', code: 'conflict' }))
  expect(f.state(shop, f.id, wall)).toStrictEqual(before)
  expect(f.events).toStrictEqual(auditBefore)

  // A previous version of Wall is not an active reservation after the identifier is released.
  f.wall(shop, 'WX-003', wall)
  const control = { view: f.view(shop, wall), history: f.history(shop, wall) }
  expect(f.restore()).toStrictEqual(f.first)
  expect(f.view(shop, f.id)).toStrictEqual(f.original)
  expect({ view: f.view(shop, wall), history: f.history(shop, wall) }).toStrictEqual(control)
})

it('restores a free SKU while preserving the original display text and the SKU still held by this product', () => {
  const f = fixture(' AX-100 ')
  expect(f.restore()).toStrictEqual(f.first)
  expect(f.view(shop, f.id)).toStrictEqual(f.original)
  expect(f.original.matrix.rows.map((row) => row.sku)).toStrictEqual(['AX-001', ' AX-100 '])
  expect(f.history(shop, f.id).slice(0, 2)).toStrictEqual([f.first, f.second])
})

it('accepts an unchanged own SKU and still restores its older options and copy', () => {
  const f = fixture('AX-100', 'AX-100')
  expect(f.view(shop, f.id).matrix).not.toStrictEqual(f.original.matrix)
  expect(f.restore()).toStrictEqual(f.first)
  expect(f.view(shop, f.id)).toStrictEqual(f.original)
})

it('keeps case-sensitive comparisons and distinct tenant namespaces', () => {
  const f = fixture('AX-100')
  const local = f.wall(shop, 'ax-100')
  const foreign = f.wall(other, 'AX-100')
  const localBefore = f.view(shop, local)
  const foreignBefore = f.state(other, foreign)
  expect(f.restore()).toStrictEqual(f.first)
  expect(f.view(shop, f.id)).toStrictEqual(f.original)
  expect(f.view(shop, local)).toStrictEqual(localBefore)
  expect(f.state(other, foreign)).toStrictEqual(foreignBefore)
})
