import type { FactRecord, FactValue, SiteLocale } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

function fact(id: number, attributeKey: string, value: FactValue): FactRecord {
  return {
    id: `10000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey,
    value,
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  }
}

function draft(locale: SiteLocale, facts: readonly FactRecord[]) {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-12-01T15:00:00Z') })
  return studio.draftCompanyStoryFromConfirmedFacts({ tenantId: 'test-story-locales', locale, facts })
}

const confirmed = [
  fact(1, 'founded_year', { t: 'number', n: 2020 }),
  fact(2, 'factory_area_sqm', { t: 'number', n: 28.5, unit: 'sqm' }),
  fact(3, 'employee_count', { t: 'number', n: 0 }),
  fact(4, 'production_lines', { t: 'number', n: 3 }),
  fact(5, 'annual_capacity', { t: 'number', n: 85, unit: '箱/年' }),
] as const

it.each([
  ['zh-TW', ['創立年份：2,020', '廠房面積：28.5 sqm', '員工規模：0', '產線數量：3', '年產能：85 箱/年'], '；', '。'],
  ['zh-CN', ['创立年份：2,020', '厂房面积：28.5 sqm', '员工规模：0', '产线数量：3', '年产能：85 箱/年'], '；', '。'],
  ['en', ['Established in 2,020', 'Factory area: 28.5 sqm', 'Workforce of 0', 'Production lines: 3', 'Annual capacity: 85 箱/年'], '; ', '.'],
] as const)('B3-07 %s: localize only the five stock labels, preserving all draft cuts, measurements and order', (locale, fragments, separator, stop) => {
  expect(draft(locale, confirmed)).toEqual({
    shortBio: fragments.slice(0, 2).join(separator) + stop,
    mediumStory: fragments.slice(0, 4).join(separator) + stop,
    fullAboutNarrative: fragments.join(separator) + stop,
    usedFactIds: confirmed.map((f) => f.id),
  })
})

it('zh-TW leaves seller wording and unknown keys verbatim and does not invent absent or unusable facts', () => {
  const seller = fact(6, '自定义字段', { t: 'text', text: '原厂员工 A-09' })
  const expired: FactRecord = { ...confirmed[1], validUntil: '2026-10-31' }
  const unconfirmed: FactRecord = { ...confirmed[4], status: 'DRAFT' }
  const text = '自定义字段：原厂员工 A-09。'
  expect(draft('zh-TW', [seller, expired, unconfirmed])).toEqual({ shortBio: text, mediumStory: text, fullAboutNarrative: text, usedFactIds: [seller.id] })
})

it('zh-TW retains the no-confirmed-facts error rather than synthesizing a localized story', () => {
  expect(() => draft('zh-TW', [])).toThrowError(expect.objectContaining({ code: 'fact_unconfirmed' }))
})
