// E1-PREFILL-CURRENCY (E1-01/03, B4-05):
// 同店同型号同数量（50 件）依次设定相同最小单位整数（12345）但不同币种的阶梯价：
// VND 12345 (exponent 0)、USD 123.45 (exponent 2)、KWD 12.345 (exponent 3)。
// 兼容入口逐行核对结构化源币种、小数指数、最小单位整数与来源版本指纹，
// 后续改价不污染旧结果；不解析展示文案、不回退默认币种、不自行换汇；
// 过期、无价、低于 MOQ 留空并要求人工填价，跨租户拒绝，旧接口与锁不变。
import { type AuditSink, fromMajor, toMajorString } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductPricePolicy, type QuotePrefillWithCurrencyResult } from '../src/index.ts'

async function createHarness(tenantId: string, today = '2026-12-21') {
  const audit: AuditSink = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({
    catalogFacts,
    audit,
    now: () => new Date(`${today}T08:00:00.000Z`),
  })

  await studio.setTradeTermsProfile(
    { type: 'USER', id: 'merchant-owner' },
    {
      tenantId,
      defaultIncoterm: 'FOB',
      defaultLoadingPort: 'Ningbo',
      paymentTermsSummary: '30% T/T deposit, 70% before shipment',
      standardLeadTimeDays: 15,
      moqPolicy: 'MOQ 50 pcs per model',
      samplePolicy: 'Paid sample available',
      warrantyAndAfterSales: '2-year warranty',
    },
  )

  return { catalogFacts, studio }
}

describe('E1-PREFILL-CURRENCY 目录报价预填可核对来源币种兼容契约', () => {
  it('同店同型号 50 件同最小单位整数 12345：VND / USD / KWD 三版来源币种、小数指数与版本可逐行核对且旧结果不可变', async () => {
    const tenantId = 'tenant-e1-prefill-currency'
    const today = '2026-12-21'
    const { catalogFacts, studio } = await createHarness(tenantId, today)

    const product = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'LIGHT-E1-050',
      categoryCode: 'lighting',
      variants: [{ sku: 'SKU-E1-050', attributes: {} }],
    })

    const specs = [
      { currency: 'VND' as const, major: '12345', expectedMinor: 12345, expectedExponent: 0 },
      { currency: 'USD' as const, major: '123.45', expectedMinor: 12345, expectedExponent: 2 },
      { currency: 'KWD' as const, major: '12.345', expectedMinor: 12345, expectedExponent: 3 },
    ]

    const results: QuotePrefillWithCurrencyResult[] = []
    const legacyResults = []

    for (const spec of specs) {
      const m = fromMajor(spec.major, spec.currency)
      expect(m.amount).toBe(spec.expectedMinor)
      expect(toMajorString(m)).toBe(spec.major)

      const policy: ProductPricePolicy = {
        mode: 'TIERED_PUBLIC',
        currency: spec.currency,
        validUntilDate: '2027-06-30',
        tiers: [{ minQty: 50, unitPriceMinor: m.amount }],
      }
      studio.setProductPricePolicy(tenantId, product.id, policy)

      const prefill = studio.prefillQuoteWithSourceCurrency({
        tenantId,
        today,
        items: [{ productId: product.id, quantity: 50 }],
      })
      results.push(prefill)

      const legacy = studio.prefillQuoteFromCatalogAndTradeTerms({
        tenantId,
        today,
        items: [{ productId: product.id, quantity: 50 }],
      })
      legacyResults.push(legacy)
    }

    // 验证旧接口返回形状与行为 100% 保持不变（三次均为相同 JSON：unitPriceMinor: 12345, 无 currency/sourcePolicyVersion）
    for (const legacy of legacyResults) {
      expect(legacy).toStrictEqual({
        incoterm: 'FOB',
        loadingPort: 'Ningbo',
        paymentTermsSummary: '30% T/T deposit, 70% before shipment',
        lines: [
          {
            productId: product.id,
            modelCode: 'LIGHT-E1-050',
            quantity: 50,
            unitPriceMinor: 12345,
            requiresManualPriceEntry: false,
          },
        ],
      })
    }

    // 逐行核对兼容入口：后续改价绝不修改之前取得的旧结果
    expect(results).toHaveLength(3)
    const [vndRes, usdRes, kwdRes] = results as [QuotePrefillWithCurrencyResult, QuotePrefillWithCurrencyResult, QuotePrefillWithCurrencyResult]

    expect(vndRes.requiresHumanApproval).toBe(true)
    expect(usdRes.requiresHumanApproval).toBe(true)
    expect(kwdRes.requiresHumanApproval).toBe(true)

    expect(vndRes.lines[0]).toMatchObject({
      productId: product.id,
      modelCode: 'LIGHT-E1-050',
      quantity: 50,
      unitPriceMinor: 12345,
      currency: 'VND',
      currencyExponent: 0,
      sourcePolicyMode: 'TIERED_PUBLIC',
      requiresManualPriceEntry: false,
    })
    expect(usdRes.lines[0]).toMatchObject({
      productId: product.id,
      modelCode: 'LIGHT-E1-050',
      quantity: 50,
      unitPriceMinor: 12345,
      currency: 'USD',
      currencyExponent: 2,
      sourcePolicyMode: 'TIERED_PUBLIC',
      requiresManualPriceEntry: false,
    })
    expect(kwdRes.lines[0]).toMatchObject({
      productId: product.id,
      modelCode: 'LIGHT-E1-050',
      quantity: 50,
      unitPriceMinor: 12345,
      currency: 'KWD',
      currencyExponent: 3,
      sourcePolicyMode: 'TIERED_PUBLIC',
      requiresManualPriceEntry: false,
    })

    // 三版来源策略版本标识必须互不相同，且非空
    const versions = [vndRes.lines[0]?.sourcePolicyVersion, usdRes.lines[0]?.sourcePolicyVersion, kwdRes.lines[0]?.sourcePolicyVersion]
    for (const v of versions) {
      expect(typeof v).toBe('string')
      expect(v?.length).toBeGreaterThan(0)
    }
    expect(new Set(versions).size).toBe(3)

    // 快照对象被冻结，防止下游意外原地篡改
    expect(Object.isFrozen(vndRes)).toBe(true)
    expect(Object.isFrozen(vndRes.lines)).toBe(true)
    expect(Object.isFrozen(vndRes.lines[0])).toBe(true)
  })

  it('区间价（RANGE_REFERENCE）保留结构化源币种与小数指数，不回退默认币种', async () => {
    const tenantId = 'tenant-e1-range-currency'
    const today = '2026-12-21'
    const { catalogFacts, studio } = await createHarness(tenantId, today)

    const product = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'VALVE-RANGE-KWD',
      categoryCode: 'valves',
      variants: [{ sku: 'SKU-VR-1', attributes: {} }],
    })

    studio.setProductPricePolicy(tenantId, product.id, {
      mode: 'RANGE_REFERENCE',
      currency: 'kwd',
      validUntilDate: '2027-01-31',
      rangeMinMinor: 10000,
      rangeMaxMinor: 14690,
    })

    const res = studio.prefillQuoteWithSourceCurrency({
      tenantId,
      today,
      items: [{ productId: product.id, quantity: 50 }],
    })

    expect(res.lines[0]).toMatchObject({
      productId: product.id,
      modelCode: 'VALVE-RANGE-KWD',
      quantity: 50,
      unitPriceMinor: 12345,
      currency: 'KWD',
      currencyExponent: 3,
      sourcePolicyMode: 'RANGE_REFERENCE',
      requiresManualPriceEntry: false,
    })
    expect(res.lines[0]?.sourcePolicyVersion).toBeTruthy()
  })

  it('已过期、未设价、INQUIRY_ONLY 或数量低于最低阶梯时留空单价与币种并要求人工填价', async () => {
    const tenantId = 'tenant-e1-blank-cases'
    const today = '2026-12-21'
    const { catalogFacts, studio } = await createHarness(tenantId, today)

    const noPolicy = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'ITEM-NO-POLICY',
      categoryCode: 'lighting',
      variants: [{ sku: 'SKU-NP', attributes: {} }],
    })
    const inquiryOnly = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'ITEM-INQUIRY',
      categoryCode: 'lighting',
      variants: [{ sku: 'SKU-INQ', attributes: {} }],
    })
    const expired = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'ITEM-EXPIRED',
      categoryCode: 'lighting',
      variants: [{ sku: 'SKU-EXP', attributes: {} }],
    })
    const belowMoq = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'ITEM-MOQ',
      categoryCode: 'lighting',
      variants: [{ sku: 'SKU-MOQ', attributes: {} }],
    })

    studio.setProductPricePolicy(tenantId, inquiryOnly.id, {
      mode: 'INQUIRY_ONLY',
      currency: 'USD',
    })
    studio.setProductPricePolicy(tenantId, expired.id, {
      mode: 'TIERED_PUBLIC',
      currency: 'USD',
      validUntilDate: '2026-12-21',
      tiers: [{ minQty: 10, unitPriceMinor: 12345 }],
    })
    studio.setProductPricePolicy(tenantId, belowMoq.id, {
      mode: 'TIERED_PUBLIC',
      currency: 'KWD',
      validUntilDate: '2027-06-30',
      tiers: [{ minQty: 50, unitPriceMinor: 12345 }],
    })

    const res = studio.prefillQuoteWithSourceCurrency({
      tenantId,
      today,
      items: [
        { productId: noPolicy.id, quantity: 50 },
        { productId: inquiryOnly.id, quantity: 50 },
        { productId: expired.id, quantity: 50 },
        { productId: belowMoq.id, quantity: 10 },
      ],
    })

    for (const line of res.lines) {
      expect(line.unitPriceMinor).toBeNull()
      expect(line.currency).toBeNull()
      expect(line.currencyExponent).toBeNull()
      expect(line.requiresManualPriceEntry).toBe(true)
      expect(line.sourcePolicyVersion).toBeNull()
    }
    expect(res.lines[0]?.sourcePolicyMode).toBeNull()
    expect(res.lines[1]?.sourcePolicyMode).toBe('INQUIRY_ONLY')
    expect(res.lines[2]?.sourcePolicyMode).toBe('INQUIRY_ONLY')
    expect(res.lines[3]?.sourcePolicyMode).toBe('TIERED_PUBLIC')
  })

  it('跨租户调用预填兼容入口必须拒绝', async () => {
    const { catalogFacts, studio } = await createHarness('tenant-a', '2026-12-21')
    await studio.setTradeTermsProfile(
      { type: 'USER', id: 'merchant-b' },
      {
        tenantId: 'tenant-b',
        defaultIncoterm: 'CIF',
        defaultLoadingPort: 'Shanghai',
        paymentTermsSummary: 'L/C at sight',
        standardLeadTimeDays: 20,
        moqPolicy: 'MOQ 50',
        samplePolicy: 'N/A',
        warrantyAndAfterSales: '1-year warranty',
      },
    )

    const productA = catalogFacts.upsertProduct({
      tenantId: 'tenant-a',
      modelCode: 'A-ONLY',
      categoryCode: 'lighting',
      variants: [{ sku: 'SKU-A1', attributes: {} }],
    })
    studio.setProductPricePolicy('tenant-a', productA.id, {
      mode: 'TIERED_PUBLIC',
      currency: 'USD',
      validUntilDate: '2027-06-30',
      tiers: [{ minQty: 1, unitPriceMinor: 12345 }],
    })

    expect(() =>
      studio.prefillQuoteWithSourceCurrency({
        tenantId: 'tenant-b',
        today: '2026-12-21',
        items: [{ productId: productA.id, quantity: 50 }],
      }),
    ).toThrow(/not found/i)
  })
})
