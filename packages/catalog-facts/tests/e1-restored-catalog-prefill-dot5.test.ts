// E1-03, B4-05/13, B3-02: a product snapshot owns a price policy, not the
// merchant's current terms or today's date. Only deterministic prefill, no issue or payment.
import type { AuditSink } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductPricePolicy, type TradeTermsProfile } from '../src/index.ts'

it('到期日恢复旧商品时只让该行回到人工填价；恢复有效版本仍取当前企业条款', async () => {
  let today = '2030-04-29'
  const audit: AuditSink = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date(today + 'T12:00:00Z') })
  const tenantId = 'fixture-prefill'
  const owner = { type: 'USER', id: 'fixture-owner' } as const
  const base: TradeTermsProfile = {
    tenantId,
    defaultIncoterm: 'FOB',
    defaultLoadingPort: 'Fixture port A',
    paymentTermsSummary: 'Original terms',
    standardLeadTimeDays: 10,
    moqPolicy: 'By model',
    samplePolicy: 'On request',
    warrantyAndAfterSales: 'Fixture warranty',
  }
  const current: TradeTermsProfile = { ...base, defaultIncoterm: 'CIF', defaultLoadingPort: 'Fixture port B', paymentTermsSummary: 'Current terms' }
  await studio.setTradeTermsProfile(owner, base)
  const add = (modelCode: string) =>
    catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [{ sku: modelCode, attributes: {} }] })
  const a = add('Desk-A')
  const b = add('Panel-B')
  expect(a.id).not.toBe(b.id)
  const expiry = '2030-05-01'
  const valid = '2030-06-01'
  const policy = (validUntilDate: string, small: number, bulk: number): ProductPricePolicy => ({
    mode: 'TIERED_PUBLIC',
    currency: 'USD',
    validUntilDate,
    tiers: [
      { minQty: 100, unitPriceMinor: small },
      { minQty: 500, unitPriceMinor: bulk },
    ],
  })
  const save = (item: typeof a, price: ProductPricePolicy) => {
    studio.setProductPricePolicy(tenantId, item.id, price)
    return studio.saveProductVersionSnapshot(tenantId, owner.id, item.id)
  }
  const quantity = 500
  const prefill = () => studio.prefillQuoteFromCatalogAndTradeTerms({ tenantId, today, items: [a, b].map(({ id }) => ({ productId: id, quantity })) })
  const storefront = (item: typeof a) => studio.resolveProductPriceForStorefront(tenantId, item.id, today)
  const line = (item: typeof a, unitPriceMinor: number | null) => ({
    productId: item.id,
    modelCode: item.modelCode,
    quantity,
    unitPriceMinor,
    requiresManualPriceEntry: unitPriceMinor === null,
  })
  const expected = (terms: TradeTermsProfile, amount: number | null) => ({
    incoterm: terms.defaultIncoterm,
    loadingPort: terms.defaultLoadingPort,
    paymentTermsSummary: terms.paymentTermsSummary,
    lines: [line(a, amount), line(b, 790)],
  })

  const first = save(a, policy(expiry, 1250, 1050))
  const steady = save(b, policy(valid, 970, 790))
  const before = prefill()
  const bView = storefront(b)
  expect(before).toStrictEqual(expected(base, 1050))
  expect(bView).toMatchObject({ effectiveMode: 'TIERED_PUBLIC', degradedDueToExpiry: false })
  today = '2030-04-30'
  const second = save(a, policy(valid, 1280, 1150))
  expect([first.version, second.version]).toStrictEqual([1, 2])
  // Both product snapshots predate the company-wide change.
  await studio.setTradeTermsProfile(owner, current)
  today = expiry
  const active = prefill()
  const aView = storefront(a)
  expect(active).toStrictEqual(expected(current, 1150))
  expect(aView).toMatchObject({ effectiveMode: 'TIERED_PUBLIC', degradedDueToExpiry: false, displaySummaryEn: 'From USD 11.50 (MOQ 100)' })
  const checkHistory = () => {
    expect(studio.listProductVersions(tenantId, a.id)).toStrictEqual([first, second])
    expect(studio.listProductVersions(tenantId, b.id)).toStrictEqual([steady])
    expect(studio.getTradeTermsProfile(tenantId)).toStrictEqual(current)
    expect(storefront(b)).toStrictEqual(bView)
    expect(before).toStrictEqual(expected(base, 1050))
    expect(active).toStrictEqual(expected(current, 1150))
  }
  expect(studio.restoreProductVersion(tenantId, owner.id, a.id, first.version)).toStrictEqual(first)
  expect(storefront(a)).toMatchObject({
    effectiveMode: 'INQUIRY_ONLY',
    degradedDueToExpiry: true,
    referenceUnitPriceMinorForQuote: null,
    displaySummaryEn: 'Contact us for updated quotation',
  })
  const manual = prefill()
  expect(manual).toStrictEqual(expected(current, null))
  checkHistory()

  expect(studio.restoreProductVersion(tenantId, owner.id, a.id, second.version)).toStrictEqual(second)
  expect(storefront(a)).toStrictEqual(aView)
  expect(prefill()).toStrictEqual(expected(current, 1150))
  expect(manual).toStrictEqual(expected(current, null))
  checkHistory()
})
