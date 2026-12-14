// B4-02/12 × B2-03 (B4-SHEET-FACT-PRECEDENCE):
// 英简规格书中同款同键单值功率只列当前有效确认值一次；候选（DRAFT）不抢占；
// 确认更正后旧事实 SUPERSEDED 且不并列旧父属性；保留不同键、合法多选（list）及其他型号。
import type { AuditSink, FactRecord } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

interface DatasheetRow {
  readonly key: string
  readonly value: string
}

function decodeHtml(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function parseDatasheetRows(html: string): readonly DatasheetRow[] {
  const rows: DatasheetRow[] = []
  for (const match of html.matchAll(/<tr>\s*<th>([\s\S]*?)<\/th>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/gi)) {
    rows.push({
      key: decodeHtml((match[1] ?? '').trim()),
      value: decodeHtml((match[2] ?? '').trim()),
    })
  }
  return rows
}

describe('B4-SHEET-FACT-PRECEDENCE 产品规格书同名参数优先级与去重', () => {
  it('英简规格书中同款同键单值功率只列当前有效确认值一次，候选不抢占、更正后不并列旧父属性，且保留不同键、合法多选与其他型号', async () => {
    const tenantId = 'tenant-sheet-precedence'
    const today = '2026-12-14'
    const humanOwner = { type: 'USER' as const, id: 'owner-lighting-1' }
    const audit: AuditSink = { async record() {} }
    const catalogFacts = createCatalogFactsService({ audit })
    const studio = createBrandAndCatalogStudio({
      catalogFacts,
      audit,
      now: () => new Date('2026-12-14T08:00:00.000Z'),
    })

    const lpA = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'LP-A',
      categoryCode: 'lighting',
      variants: [{ sku: 'LP-A-STD', attributes: {} }],
    })
    const lpB = catalogFacts.upsertProduct({
      tenantId,
      modelCode: 'LP-B',
      categoryCode: 'lighting',
      variants: [{ sku: 'LP-B-STD', attributes: {} }],
    })

    for (const [product, enTitle, zhTitle] of [
      [lpA, 'LP-A Downlight', 'LP-A 筒灯'],
      [lpB, 'LP-B Downlight', 'LP-B 筒灯'],
    ] as const) {
      studio.upsertProductLocalizedCopy({
        tenantId,
        productId: product.id,
        primaryLocale: 'en',
        enabledLocales: ['en', 'zh-CN'],
        locale: 'en',
        copy: { title: enTitle, descriptionBody: `${enTitle} specification`, bulletPoints: ['COB LED'] },
      })
      studio.upsertProductLocalizedCopy({
        tenantId,
        productId: product.id,
        primaryLocale: 'en',
        enabledLocales: ['en', 'zh-CN'],
        locale: 'zh-CN',
        copy: { title: zhTitle, descriptionBody: `${zhTitle} 规格说明`, bulletPoints: ['COB 光源'] },
      })
    }

    // LP-A 父属性同时含单值功率 18 W、不同键外壳材质、以及合法多选光束角
    studio.setProductParentAttributes(tenantId, lpA.id, {
      wattage: { t: 'number', n: 18, unit: 'W' },
      housing_material: { t: 'text', text: 'Die-cast Aluminum' },
      beam_angles: { t: 'list', items: ['24 deg', '36 deg', '60 deg'] },
    })
    // LP-B 父属性与账本均为 12 W
    studio.setProductParentAttributes(tenantId, lpB.id, {
      wattage: { t: 'number', n: 12, unit: 'W' },
    })

    // 账本初始确认：LP-A wattage=18 W、luminous_flux=1980 lm、color_temperatures 多选列表；LP-B wattage=12 W
    const lpAWatt18Draft = await catalogFacts.createCandidateFact({
      tenantId,
      actor: humanOwner,
      subjectType: 'PRODUCT',
      subjectId: lpA.id,
      attributeKey: 'wattage',
      value: { t: 'number', n: 18, unit: 'W' },
      sourceKind: 'MERCHANT_INPUT',
    })
    const { confirmed: lpAWatt18 } = await catalogFacts.confirmFact({
      tenantId,
      actor: humanOwner,
      factId: lpAWatt18Draft.id,
      confirmedAtIso: '2026-12-14T08:05:00.000Z',
    })

    const lpALumenDraft = await catalogFacts.createCandidateFact({
      tenantId,
      actor: humanOwner,
      subjectType: 'PRODUCT',
      subjectId: lpA.id,
      attributeKey: 'luminous_flux',
      value: { t: 'number', n: 1980, unit: 'lm' },
      sourceKind: 'MERCHANT_INPUT',
    })
    await catalogFacts.confirmFact({
      tenantId,
      actor: humanOwner,
      factId: lpALumenDraft.id,
      confirmedAtIso: '2026-12-14T08:06:00.000Z',
    })

    const lpACctDraft = await catalogFacts.createCandidateFact({
      tenantId,
      actor: humanOwner,
      subjectType: 'PRODUCT',
      subjectId: lpA.id,
      attributeKey: 'color_temperatures',
      value: { t: 'list', items: ['3000K', '4000K', '5000K'] },
      sourceKind: 'MERCHANT_INPUT',
    })
    await catalogFacts.confirmFact({
      tenantId,
      actor: humanOwner,
      factId: lpACctDraft.id,
      confirmedAtIso: '2026-12-14T08:07:00.000Z',
    })

    const lpBWatt12Draft = await catalogFacts.createCandidateFact({
      tenantId,
      actor: humanOwner,
      subjectType: 'PRODUCT',
      subjectId: lpB.id,
      attributeKey: 'wattage',
      value: { t: 'number', n: 12, unit: 'W' },
      sourceKind: 'MERCHANT_INPUT',
    })
    await catalogFacts.confirmFact({
      tenantId,
      actor: humanOwner,
      factId: lpBWatt12Draft.id,
      confirmedAtIso: '2026-12-14T08:08:00.000Z',
    })

    const reader = catalogFacts.readerForTenant(tenantId)

    function renderRows(productId: string, locale: 'en' | 'zh-CN', facts: readonly FactRecord[]) {
      const { html } = studio.generateProductDatasheetHtml({
        tenantId,
        productId,
        locale,
        today,
        confirmedFacts: facts,
        verificationUrl: `https://verify.lighting.test/p/${productId}`,
      })
      return parseDatasheetRows(html)
    }

    // 1. 初始状态：父属性 wattage=18 W 与已确认事实 wattage=18 W 同名，英简规格书只列一次 18 W
    const initialFactsA = await reader.confirmedFor('PRODUCT', lpA.id)
    for (const locale of ['en', 'zh-CN'] as const) {
      const rows = renderRows(lpA.id, locale, initialFactsA)
      expect(
        rows.filter((r) => r.key === 'wattage'),
        `initial:${locale}:wattage`,
      ).toEqual([{ key: 'wattage', value: '18 W' }])
      expect(
        rows.filter((r) => r.key === 'housing_material'),
        `initial:${locale}:housing_material`,
      ).toEqual([{ key: 'housing_material', value: 'Die-cast Aluminum' }])
      expect(
        rows.filter((r) => r.key === 'luminous_flux'),
        `initial:${locale}:luminous_flux`,
      ).toHaveLength(1)
      expect(
        rows.filter((r) => r.key === 'beam_angles'),
        `initial:${locale}:beam_angles`,
      ).toEqual([
        {
          key: 'beam_angles',
          value: locale === 'zh-CN' ? '24 deg、36 deg、60 deg' : '24 deg, 36 deg, 60 deg',
        },
      ])
      expect(
        rows.filter((r) => r.key === 'color_temperatures'),
        `initial:${locale}:color_temperatures`,
      ).toEqual([
        {
          key: 'color_temperatures',
          value: locale === 'zh-CN' ? '3000K、4000K、5000K' : '3000K, 4000K, 5000K',
        },
      ])
    }

    // 2. 起草 24 W 候选（以及针对父属性 housing_material 的未确认候选）：候选不抢占，仍只列一次 18 W 与原材质
    const lpAWatt24Draft = await catalogFacts.createCandidateFact({
      tenantId,
      actor: humanOwner,
      subjectType: 'PRODUCT',
      subjectId: lpA.id,
      attributeKey: 'wattage',
      value: { t: 'number', n: 24, unit: 'W' },
      sourceKind: 'MERCHANT_INPUT',
    })
    const housingDraft = await catalogFacts.createCandidateFact({
      tenantId,
      actor: humanOwner,
      subjectType: 'PRODUCT',
      subjectId: lpA.id,
      attributeKey: 'housing_material',
      value: { t: 'text', text: 'Unconfirmed Plastic Draft' },
      sourceKind: 'MERCHANT_INPUT',
    })

    const factsWithDraftCandidates: readonly FactRecord[] = [
      ...(await reader.confirmedFor('PRODUCT', lpA.id)),
      {
        id: lpAWatt24Draft.id,
        subjectType: lpAWatt24Draft.subjectType,
        subjectId: lpAWatt24Draft.subjectId,
        attributeKey: lpAWatt24Draft.attributeKey,
        value: lpAWatt24Draft.value,
        status: lpAWatt24Draft.status,
        riskLevel: lpAWatt24Draft.riskLevel,
        validUntil: lpAWatt24Draft.validUntil,
      },
      {
        id: housingDraft.id,
        subjectType: housingDraft.subjectType,
        subjectId: housingDraft.subjectId,
        attributeKey: housingDraft.attributeKey,
        value: housingDraft.value,
        status: housingDraft.status,
        riskLevel: housingDraft.riskLevel,
        validUntil: housingDraft.validUntil,
      },
    ]

    for (const locale of ['en', 'zh-CN'] as const) {
      const rows = renderRows(lpA.id, locale, factsWithDraftCandidates)
      expect(
        rows.filter((r) => r.key === 'wattage'),
        `draft:${locale}:wattage`,
      ).toEqual([{ key: 'wattage', value: '18 W' }])
      expect(
        rows.filter((r) => r.key === 'housing_material'),
        `draft:${locale}:housing_material`,
      ).toEqual([{ key: 'housing_material', value: 'Die-cast Aluminum' }])
    }

    // 3. 人工确认 24 W：全局账本将 18 W 置为 SUPERSEDED，英简规格书只列 24 W 一次，绝不并列旧父属性 18 W
    const confirmResult = await catalogFacts.confirmFact({
      tenantId,
      actor: humanOwner,
      factId: lpAWatt24Draft.id,
      confirmedAtIso: '2026-12-14T08:15:00.000Z',
    })
    expect(confirmResult.supersededFactId).toBe(lpAWatt18.id)

    const afterConfirmFactsA = await reader.confirmedFor('PRODUCT', lpA.id)
    expect(afterConfirmFactsA.filter((f) => f.attributeKey === 'wattage').map((f) => f.value)).toEqual([{ t: 'number', n: 24, unit: 'W' }])

    const supersededRecord = (await reader.getMany([lpAWatt18.id])).get(lpAWatt18.id)
    expect(supersededRecord?.status).toBe('SUPERSEDED')

    for (const locale of ['en', 'zh-CN'] as const) {
      for (const factInput of [afterConfirmFactsA, [...afterConfirmFactsA, ...(supersededRecord ? [supersededRecord] : [])]]) {
        const rowsA = renderRows(lpA.id, locale, factInput)
        expect(
          rowsA.filter((r) => r.key === 'wattage'),
          `confirmed:${locale}:wattage`,
        ).toEqual([{ key: 'wattage', value: '24 W' }])
        expect(rowsA.some((r) => r.value === '18 W')).toBe(false)
        expect(rowsA.filter((r) => r.key === 'housing_material')).toEqual([{ key: 'housing_material', value: 'Die-cast Aluminum' }])
        expect(rowsA.filter((r) => r.key === 'beam_angles')).toHaveLength(1)
        expect(rowsA.filter((r) => r.key === 'color_temperatures')).toHaveLength(1)
        expect(rowsA.filter((r) => r.key === 'luminous_flux')).toHaveLength(1)
      }
    }

    // 4. 其他型号 LP-B 不受影响，英简规格书始终只列一次 12 W
    const factsB = await reader.confirmedFor('PRODUCT', lpB.id)
    for (const locale of ['en', 'zh-CN'] as const) {
      const rowsB = renderRows(lpB.id, locale, factsB)
      expect(
        rowsB.filter((r) => r.key === 'wattage'),
        `lpB:${locale}:wattage`,
      ).toEqual([{ key: 'wattage', value: '12 W' }])
    }
  })
})
