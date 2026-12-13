// 仅通过商户目录的公开接口验证报价预填；不建立订单，不调用报价发送或支付服务。
import type { AuditSink } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type ProductPricePolicy } from '../src/index.ts'

const tenantId = 'fixture-quote-tier'
const today = '2025-04-09'
const terms = { incoterm: 'FOB', loadingPort: 'Fixture port', paymentTermsSummary: 'Fixture terms' } as const
const tiered: ProductPricePolicy = {
  mode: 'TIERED_PUBLIC',
  currency: 'USD',
  validUntilDate: '2025-05-01',
  // 保存次序不是门槛次序。取满足条件的最大 minQty，不是按录入顺序或按金额排序。
  tiers: [
    { minQty: 500, unitPriceMinor: 3100 },
    { minQty: 100, unitPriceMinor: 4500 },
  ],
}
async function fixture(policy: ProductPricePolicy | null = tiered) {
  const audit: AuditSink = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date(today + 'T12:00:00Z') })
  await studio.setTradeTermsProfile(
    { type: 'USER', id: 'fixture-owner' },
    {
      tenantId,
      defaultIncoterm: terms.incoterm,
      defaultLoadingPort: terms.loadingPort,
      paymentTermsSummary: terms.paymentTermsSummary,
      standardLeadTimeDays: 7,
      moqPolicy: 'Depends on SKU',
      samplePolicy: 'Sample by request',
      warrantyAndAfterSales: 'Fixture warranty',
    },
  )
  const item = catalogFacts.upsertProduct({ tenantId, modelCode: 'FIXTURE-LIGHT', categoryCode: 'lighting', variants: [{ sku: 'FIXTURE-1', attributes: {} }] })
  if (policy) studio.setProductPricePolicy(tenantId, item.id, policy)
  const quote = (quantities: readonly number[]) =>
    studio.prefillQuoteFromCatalogAndTradeTerms({ tenantId, today, items: quantities.map((quantity) => ({ productId: item.id, quantity })) })
  const line = (quantity: number, unitPriceMinor: number | null) => ({
    productId: item.id,
    modelCode: item.modelCode,
    quantity,
    unitPriceMinor,
    requiresManualPriceEntry: unitPriceMinor === null,
  })
  return { quote, line, storefront: () => studio.resolveProductPriceForStorefront(tenantId, item.id, today) }
}
describe('B4/E1 报价预填：阶梯价门槛适用于每一行的实际数量', () => {
  it.each([99, 99.875])('达不到 100 的实际正数量 %s 不套首档报价，人工填价', async (quantity) => {
    const { quote, line } = await fixture()
    expect(quote([quantity])).toEqual({ ...terms, lines: [line(quantity, null)] })
  })
  it.each([
    [100, 4500],
    [250, 4500],
    [499.875, 4500],
    [500, 3100],
    [1200, 3100],
  ] as const)('数量 %s 使用不超过它的最高门槛；单价 %i', async (quantity, amount) => {
    const { quote, line } = await fixture()
    expect(quote([quantity])).toEqual({ ...terms, lines: [line(quantity, amount)] })
  })
  it('混合数量保留原始行序和贸易条款，不合格行不能借用另一行的阶梯', async () => {
    const { quote, line } = await fixture()
    expect(quote([510, 10, 155, 88])).toEqual({ ...terms, lines: [line(510, 3100), line(10, null), line(155, 4500), line(88, null)] })
  })
  it('无数量的店面仍显示 From/首档 MOQ，并保留首档参考价（并非最低价）', async () => {
    const f = await fixture()
    expect(f.storefront()).toEqual({
      effectiveMode: 'TIERED_PUBLIC',
      degradedDueToExpiry: false,
      displaySummaryEn: 'From USD 31.00 (MOQ 100)',
      referenceUnitPriceMinorForQuote: 4500,
    })
  })
  it('合格的零金额是已知价格，不能被当作缺价', async () => {
    const f = await fixture({ mode: 'TIERED_PUBLIC', currency: 'USD', tiers: [{ minQty: 100, unitPriceMinor: 0 }] })
    expect(f.quote([100])).toEqual({ ...terms, lines: [f.line(100, 0)] })
  })
  it('到期日及更早过期的阶梯价不回填，即使满足最高门槛', async () => {
    for (const until of [today, '2025-04-08']) {
      const f = await fixture({ ...tiered, validUntilDate: until })
      expect(f.quote([500])).toEqual({ ...terms, lines: [f.line(500, null)] })
      expect(f.storefront()).toMatchObject({ effectiveMode: 'INQUIRY_ONLY', degradedDueToExpiry: true, referenceUnitPriceMinorForQuote: null })
    }
  })
  it('未设置或仅询价无参考价；区间价仍取舍入后的中点，不应用阶梯门槛', async () => {
    for (const policy of [null, { mode: 'INQUIRY_ONLY', currency: 'USD' }] as const) {
      const f = await fixture(policy)
      expect(f.quote([1, 600])).toEqual({ ...terms, lines: [f.line(1, null), f.line(600, null)] })
    }
    const f = await fixture({ mode: 'RANGE_REFERENCE', currency: 'USD', rangeMinMinor: 700, rangeMaxMinor: 901 })
    expect(f.quote([1, 600])).toEqual({ ...terms, lines: [f.line(1, 801), f.line(600, 801)] })
  })
  it('非正或非有限数量继续拒绝，不能伪装成需人工填价的有效报价行', async () => {
    const f = await fixture()
    for (const invalid of [0, -1, Number.POSITIVE_INFINITY, Number.NaN])
      expect(() => f.quote([invalid])).toThrow(expect.objectContaining({ code: 'invalid_input' }))
  })
})
