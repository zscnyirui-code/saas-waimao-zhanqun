// B4-05 / 共用规范 §4 (B4-PRICE-CURRENCY-EXPONENT):
// 目录阶梯起价与区间两端按 @platform/core 币种最小单位精度展示（VND 0 位、USD 2 位、KWD 3 位），
// 保留币种、MOQ、版本快照存储与报价预填最小单位整数，以及到期自动转询价。
import { type AuditSink, fromMajor, toMajorString } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductPricePolicy } from '../src/index.ts'

interface CurrencyFixtureSpec {
  readonly currency: 'VND' | 'USD' | 'KWD'
  readonly lowMajor: string
  readonly highMajor: string
  readonly expectedLowMinor: number
  readonly expectedHighMinor: number
}

const CURRENCY_SPECS: readonly CurrencyFixtureSpec[] = [
  {
    currency: 'VND',
    lowMajor: '125000',
    highMajor: '165000',
    expectedLowMinor: 125000,
    expectedHighMinor: 165000,
  },
  {
    currency: 'USD',
    lowMajor: '12.50',
    highMajor: '16.50',
    expectedLowMinor: 1250,
    expectedHighMinor: 1650,
  },
  {
    currency: 'KWD',
    lowMajor: '12.345',
    highMajor: '16.789',
    expectedLowMinor: 12345,
    expectedHighMinor: 16789,
  },
]

async function createCurrencyStudioHarness(tenantId: string) {
  const audit: AuditSink = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({
    catalogFacts,
    audit,
    now: () => new Date('2026-12-14T08:00:00.000Z'),
  })

  await studio.setTradeTermsProfile(
    { type: 'USER', id: 'merchant-owner' },
    {
      tenantId,
      defaultIncoterm: 'FOB',
      defaultLoadingPort: 'Shenzhen',
      paymentTermsSummary: '30% T/T deposit, 70% before shipment',
      standardLeadTimeDays: 15,
      moqPolicy: 'MOQ per SKU tier',
      samplePolicy: 'Paid engineering sample',
      warrantyAndAfterSales: '3-year limited warranty',
    },
  )

  return { catalogFacts, studio }
}

describe('B4-PRICE-CURRENCY-EXPONENT 目录阶梯起价与区间价按币种最小单位精度展示', () => {
  it.each(CURRENCY_SPECS)(
    '$currency 阶梯价（TIERED_PUBLIC）按 core 币种精度展示起价，且保留 MOQ、快照整数、预填单价与到期降级',
    async ({ currency, lowMajor, highMajor, expectedLowMinor, expectedHighMinor }) => {
      const lowMoney = fromMajor(lowMajor, currency)
      const highMoney = fromMajor(highMajor, currency)
      expect(lowMoney.amount).toBe(expectedLowMinor)
      expect(highMoney.amount).toBe(expectedHighMinor)
      expect(toMajorString(lowMoney)).toBe(lowMajor)
      expect(toMajorString(highMoney)).toBe(highMajor)

      const tenantId = `tenant-tiered-${currency.toLowerCase()}`
      const { catalogFacts, studio } = await createCurrencyStudioHarness(tenantId)
      const product = catalogFacts.upsertProduct({
        tenantId,
        modelCode: `LAMP-${currency}-TIER`,
        categoryCode: 'lighting',
        variants: [{ sku: `SKU-${currency}-T1`, attributes: {} }],
      })

      const policy: ProductPricePolicy = {
        mode: 'TIERED_PUBLIC',
        currency,
        validUntilDate: '2026-12-31',
        tiers: [
          { minQty: 500, unitPriceMinor: lowMoney.amount },
          { minQty: 100, unitPriceMinor: highMoney.amount },
        ],
      }
      studio.setProductPricePolicy(tenantId, product.id, policy)

      const snapshot = studio.saveProductVersionSnapshot(tenantId, 'merchant-owner', product.id)
      expect(snapshot.pricePolicy).toEqual(policy)
      expect(studio.listProductVersions(tenantId, product.id)[0]?.pricePolicy).toEqual(policy)

      const storefront = studio.resolveProductPriceForStorefront(tenantId, product.id, '2026-12-14')
      expect(storefront).toEqual({
        effectiveMode: 'TIERED_PUBLIC',
        degradedDueToExpiry: false,
        displaySummaryEn: `From ${currency} ${lowMajor} (MOQ 100)`,
        referenceUnitPriceMinorForQuote: expectedHighMinor,
      })

      const prefilled = studio.prefillQuoteFromCatalogAndTradeTerms({
        tenantId,
        today: '2026-12-14',
        items: [
          { productId: product.id, quantity: 100 },
          { productId: product.id, quantity: 500 },
        ],
      })
      expect(prefilled.lines).toEqual([
        {
          productId: product.id,
          modelCode: product.modelCode,
          quantity: 100,
          unitPriceMinor: expectedHighMinor,
          requiresManualPriceEntry: false,
        },
        {
          productId: product.id,
          modelCode: product.modelCode,
          quantity: 500,
          unitPriceMinor: expectedLowMinor,
          requiresManualPriceEntry: false,
        },
      ])

      const expired = studio.resolveProductPriceForStorefront(tenantId, product.id, '2026-12-31')
      expect(expired).toEqual({
        effectiveMode: 'INQUIRY_ONLY',
        degradedDueToExpiry: true,
        displaySummaryEn: 'Contact us for updated quotation',
        referenceUnitPriceMinorForQuote: null,
      })
      const expiredQuote = studio.prefillQuoteFromCatalogAndTradeTerms({
        tenantId,
        today: '2026-12-31',
        items: [{ productId: product.id, quantity: 500 }],
      })
      expect(expiredQuote.lines).toEqual([
        {
          productId: product.id,
          modelCode: product.modelCode,
          quantity: 500,
          unitPriceMinor: null,
          requiresManualPriceEntry: true,
        },
      ])
    },
  )

  it.each(CURRENCY_SPECS)(
    '$currency 区间参考价（RANGE_REFERENCE）按 core 币种精度展示上下限，且保留快照整数、中点预填与到期降级',
    async ({ currency, lowMajor, highMajor, expectedLowMinor, expectedHighMinor }) => {
      const tenantId = `tenant-range-${currency.toLowerCase()}`
      const { catalogFacts, studio } = await createCurrencyStudioHarness(tenantId)
      const product = catalogFacts.upsertProduct({
        tenantId,
        modelCode: `LAMP-${currency}-RANGE`,
        categoryCode: 'lighting',
        variants: [{ sku: `SKU-${currency}-R1`, attributes: {} }],
      })

      const policy: ProductPricePolicy = {
        mode: 'RANGE_REFERENCE',
        currency,
        validUntilDate: '2026-12-20',
        rangeMinMinor: expectedLowMinor,
        rangeMaxMinor: expectedHighMinor,
      }
      studio.setProductPricePolicy(tenantId, product.id, policy)

      const snapshot = studio.saveProductVersionSnapshot(tenantId, 'merchant-owner', product.id)
      expect(snapshot.pricePolicy).toEqual(policy)

      const expectedMidpoint = Math.round((expectedLowMinor + expectedHighMinor) / 2)
      const storefront = studio.resolveProductPriceForStorefront(tenantId, product.id, '2026-12-14')
      expect(storefront).toEqual({
        effectiveMode: 'RANGE_REFERENCE',
        degradedDueToExpiry: false,
        displaySummaryEn: `${currency} ${lowMajor} - ${highMajor} (Reference)`,
        referenceUnitPriceMinorForQuote: expectedMidpoint,
      })

      const prefilled = studio.prefillQuoteFromCatalogAndTradeTerms({
        tenantId,
        today: '2026-12-14',
        items: [{ productId: product.id, quantity: 50 }],
      })
      expect(prefilled.lines).toEqual([
        {
          productId: product.id,
          modelCode: product.modelCode,
          quantity: 50,
          unitPriceMinor: expectedMidpoint,
          requiresManualPriceEntry: false,
        },
      ])

      const expired = studio.resolveProductPriceForStorefront(tenantId, product.id, '2026-12-20')
      expect(expired).toEqual({
        effectiveMode: 'INQUIRY_ONLY',
        degradedDueToExpiry: true,
        displaySummaryEn: 'Contact us for updated quotation',
        referenceUnitPriceMinorForQuote: null,
      })
    },
  )
})
