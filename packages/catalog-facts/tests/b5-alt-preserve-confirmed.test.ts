import type { FactRecord } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

function fixture() {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-11-28T09:00:00Z') })
  const asset = (tenantId: string, sha256: string) => catalogFacts.registerAsset({
    tenantId, sha256, width: 1200, height: 900, origin: 'MERCHANT', hasThirdPartyWatermark: false,
  }).id
  const drafts = (tenantId: string, assetId: string, locales: ('en' | 'de')[], text?: string) => {
    const confirmedFacts: FactRecord[] = text === undefined ? [] : [{
      id: '00000000-0000-4000-8000-000000000001',
      subjectType: 'PRODUCT', subjectId: 'synthetic-product', attributeKey: 'product_name',
      value: { t: 'text', text }, status: 'CONFIRMED', riskLevel: 'LOW', validUntil: null,
    }]
    return studio.generateMultilingualAltDrafts({ tenantId, assetId, locales, confirmedFacts })
  }
  return { studio, asset, drafts }
}

describe('B5-03: generating alt drafts after a merchant has confirmed text', () => {
  it('keeps the approved translation while refreshing the unconfirmed translation from current facts', () => {
    const { studio, asset, drafts } = fixture()
    const id = asset('alpha', 'front')
    const first = drafts('alpha', id, ['en', 'de'], 'Earlier model')
    expect(first.en).toEqual({ altText: 'Earlier model', confirmed: false })
    expect(first.de).toEqual({ altText: 'Earlier model', confirmed: false })
    studio.confirmAssetAltText('alpha', id, 'en', 'Front panel showing the power switch')
    const next = drafts('alpha', id, ['de', 'en'], 'Current model')
    expect(next.de).toEqual({ altText: 'Current model', confirmed: false })
    expect(next.en).toEqual({ altText: 'Front panel showing the power switch', confirmed: true })
  })

  it('retains the most recent merchant edit across repeated generation, including with no usable facts', () => {
    const { studio, asset, drafts } = fixture()
    const id = asset('alpha', 'side')
    drafts('alpha', id, ['en'], 'Base')
    studio.confirmAssetAltText('alpha', id, 'en', 'Side panel')
    studio.confirmAssetAltText('alpha', id, 'en', 'Side panel with two ports')
    expect(drafts('alpha', id, ['en']).en).toEqual({ altText: 'Side panel with two ports', confirmed: true })
    expect(drafts('alpha', id, ['en'], 'New factual caption').en).toEqual({ altText: 'Side panel with two ports', confirmed: true })
  })

  it('keeps approved text scoped to its asset and tenant without widening the requested locales', () => {
    const { studio, asset, drafts } = fixture()
    const a = asset('alpha', 'same-photo')
    const other = asset('alpha', 'other-photo')
    const b = asset('beta', 'same-photo')
    studio.confirmAssetAltText('alpha', a, 'de', 'Alpha: Ansicht von oben')
    expect(drafts('alpha', other, ['de'], 'Other photo')).toEqual({ de: { altText: 'Other photo', confirmed: false } })
    expect(drafts('beta', b, ['de'], 'Beta photo')).toEqual({ de: { altText: 'Beta photo', confirmed: false } })
    expect(drafts('alpha', a, ['en'], 'Alpha photo')).toEqual({ en: { altText: 'Alpha photo', confirmed: false } })
    expect(drafts('alpha', a, ['de']).de).toEqual({ altText: 'Alpha: Ansicht von oben', confirmed: true })
  })
})
