// B4-05: exercise only the merchant catalog, saved versions, storefront view and quote preview.
import type { AuditSink } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductPricePolicy } from '../src/index.ts'

const tenantId = 'calendar-fixture'
const tiered = { mode: 'TIERED_PUBLIC', currency: 'USD', tiers: [{ minQty: 2, unitPriceMinor: 2100 }] } as const
const range = { mode: 'RANGE_REFERENCE', currency: 'USD', rangeMinMinor: 500, rangeMaxMinor: 700 } as const
const inquiry = { mode: 'INQUIRY_ONLY', currency: 'USD' } as const

async function fixture() {
  const audit: AuditSink = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2028-02-28T12:00:00Z') })
  await studio.setTradeTermsProfile(
    { type: 'USER', id: 'owner' },
    {
      tenantId,
      defaultIncoterm: 'FOB',
      defaultLoadingPort: 'Fixture',
      paymentTermsSummary: 'Fixture',
      standardLeadTimeDays: 3,
      moqPolicy: '2 pieces',
      samplePolicy: 'On request',
      warrantyAndAfterSales: 'Fixture',
    },
  )
  const productId = catalogFacts.upsertProduct({ tenantId, modelCode: 'CLOCK', categoryCode: 'lighting', variants: [{ sku: 'CLOCK-A', attributes: {} }] }).id
  return {
    save: (policy: ProductPricePolicy) => studio.setProductPricePolicy(tenantId, productId, policy),
    snapshot: () => studio.saveProductVersionSnapshot(tenantId, 'owner', productId),
    versions: () => studio.listProductVersions(tenantId, productId),
    view: (today: string) => ({
      storefront: studio.resolveProductPriceForStorefront(tenantId, productId, today),
      line: studio.prefillQuoteFromCatalogAndTradeTerms({ tenantId, today, items: [{ productId, quantity: 5 }] }).lines[0],
    }),
  }
}

it.each([
  ['2025-02-29', tiered],
  ['2100-02-29', range],
  ['2028-04-31', range],
  ['2028-13-01', tiered],
  ['2028-01-00', inquiry],
  ['', inquiry],
  ['2028-2-09', range],
  ['2028-02-29T00:00:00Z', tiered],
  [' 2028-02-29 ', inquiry],
] as const)('rejects date "%s" before replacing the catalog policy or its evidence', async (validUntilDate, policy) => {
  const f = await fixture()
  const original = { ...tiered, validUntilDate: '2028-02-29' }
  f.save(original)
  const prior = f.snapshot()
  const before = f.view('2028-02-28')
  expect(before.line).toMatchObject({ unitPriceMinor: 2100, requiresManualPriceEntry: false })
  expect.soft(() => f.save({ ...policy, validUntilDate })).toThrow(expect.objectContaining({ name: 'AppError', code: 'invalid_input' }))
  expect.soft(f.versions()).toStrictEqual([prior])
  expect.soft(f.view('2028-02-28')).toStrictEqual(before)
  expect(f.snapshot().pricePolicy).toStrictEqual(original)
})

it.each([
  ['2000', range, 600],
  ['2028', tiered, 2100],
] as const)('allows a real leap day in %s and expires exactly on that day', async (year, policy, price) => {
  const f = await fixture()
  const validUntilDate = year + '-02-29'
  f.save({ ...policy, validUntilDate })
  expect(f.snapshot().pricePolicy).toStrictEqual({ ...policy, validUntilDate })
  expect(f.view(year + '-02-28')).toMatchObject({
    storefront: { effectiveMode: policy.mode, degradedDueToExpiry: false, referenceUnitPriceMinorForQuote: price },
    line: { unitPriceMinor: price, requiresManualPriceEntry: false },
  })
  expect(f.view(validUntilDate)).toMatchObject({
    storefront: { effectiveMode: 'INQUIRY_ONLY', degradedDueToExpiry: true, referenceUnitPriceMinorForQuote: null },
    line: { unitPriceMinor: null, requiresManualPriceEntry: true },
  })
})

it('retains null and omitted expiry as distinct saved forms without inventing a deadline', async () => {
  const f = await fixture()
  for (const policy of [{ ...tiered, validUntilDate: null }, tiered] as const) {
    f.save(policy)
    expect(f.snapshot().pricePolicy).toStrictEqual(policy)
    expect(f.view('2030-01-01')).toMatchObject({
      storefront: { effectiveMode: 'TIERED_PUBLIC', degradedDueToExpiry: false },
      line: { unitPriceMinor: 2100, requiresManualPriceEntry: false },
    })
  }
})
