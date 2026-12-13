// B5-01 / B5-03. Synthetic catalog metadata only; no pixels, generators or uploads.
import type { FactRecord, SiteLocale } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService, type MediaAssetRecord } from '../src/index.ts'

const tenantId = 'fixture-alt'
const valid: FactRecord = {
  id: 'b5030000-0000-4000-8000-000000000001',
  subjectType: 'PRODUCT',
  subjectId: 'lamp',
  attributeKey: 'product_name',
  value: { t: 'text', text: 'Model Cedar' },
  status: 'CONFIRMED',
  riskLevel: 'LOW',
  validUntil: '2026-12-14',
}
const draft: FactRecord = { ...valid, id: 'b5030000-0000-4000-8000-000000000002', status: 'DRAFT', value: { t: 'text', text: 'Draft name' } }
const expired: FactRecord = { ...valid, id: 'b5030000-0000-4000-8000-000000000003', validUntil: '2026-12-13', value: { t: 'text', text: 'Expired name' } }
const unconfirmed = (altText: string) => ({ altText, confirmed: false })
const neutral = { 'zh-CN': unconfirmed('产品图片'), 'zh-TW': unconfirmed('產品圖像') }

function fixture(origin: MediaAssetRecord['origin']) {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-12-13T10:00:00Z') })
  const assetId = catalogFacts.registerAsset({ tenantId, origin, sha256: 'a'.repeat(64), width: 1600, height: 900, hasThirdPartyWatermark: false }).id
  return {
    generate: (locales: readonly SiteLocale[], confirmedFacts: readonly FactRecord[] = []) =>
      studio.generateMultilingualAltDrafts({ tenantId, assetId, locales, confirmedFacts }),
    confirm: (locale: SiteLocale, text: string) => studio.confirmAssetAltText(tenantId, assetId, locale, text),
  }
}

it.each(['AI', 'LICENSED_STOCK'] as const)('uses only neutral Chinese drafts for %s with absent, draft or expired facts', (origin) => {
  const { generate } = fixture(origin)
  for (const facts of [[], [draft], [expired]]) {
    expect.soft(generate(['zh-CN', 'zh-TW'], facts)).toStrictEqual(neutral)
  }
})

it.each(['AI', 'LICENSED_STOCK'] as const)('favors usable facts for %s while preserving a confirmed merchant caption and requested locales', (origin) => {
  const { generate, confirm } = fixture(origin)
  expect(generate(['zh-CN', 'zh-TW'], [draft, valid, expired])).toStrictEqual({
    'zh-CN': unconfirmed('Model Cedar'),
    'zh-TW': unconfirmed('Model Cedar'),
  })
  const text = '側面示意，附灰色支架'
  confirm('zh-TW', text)
  expect(generate(['zh-TW'], [valid])).toStrictEqual({ 'zh-TW': { altText: text, confirmed: true } })
  expect(generate(['zh-TW', 'zh-CN'], [expired])).toStrictEqual({ 'zh-TW': { altText: text, confirmed: true }, 'zh-CN': neutral['zh-CN'] })
})

it('retains the merchant fallback and does not translate non-Chinese defaults differently by source', () => {
  const merchant = unconfirmed('工业产品实拍图')
  expect(fixture('MERCHANT').generate(['zh-CN', 'zh-TW'])).toStrictEqual({ 'zh-CN': merchant, 'zh-TW': merchant })
  for (const origin of ['MERCHANT', 'AI', 'LICENSED_STOCK'] as const) {
    expect(fixture(origin).generate(['en', 'de'])).toStrictEqual({
      en: unconfirmed('Industrial product image'),
      de: unconfirmed('Industrielle Produktansicht'),
    })
  }
})
