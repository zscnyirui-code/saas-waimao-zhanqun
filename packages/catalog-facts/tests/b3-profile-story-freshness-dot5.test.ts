import { afterEach, expect, it, vi } from 'vitest'
import { type CompanyProfileInput, createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const tenantId = 'synthetic-story-workshop'
const profile: CompanyProfileInput = {
  tenantId,
  actor: { type: 'USER', id: 'synthetic-story-owner' },
  legalNames: { en: 'Synthetic Lighting Workshop' },
  shortNames: {},
  foundedYear: 2016,
  companyType: 'MANUFACTURER',
  registeredAddress: 'Synthetic workshop',
  employeeCount: 72,
  productionLineCount: 3,
  factoryAreaSqm: 680.5,
  annualCapacityUnits: 9400,
  mainMarkets: [],
}
const correction = { ...profile, employeeCount: 96, productionLineCount: 6 }
const confirm = { autoConfirmFacts: true }

afterEach(() => {
  vi.unstubAllGlobals()
})

it('B3-01/06/07：保存更正不提前换故事数字，确认后英简繁草稿与引用一并切换，原稿可独立复核品牌词', async () => {
  const outbound = vi.fn().mockRejectedValue(new Error('offline fixture'))
  vi.stubGlobal('fetch', outbound)
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const reader = catalogFacts.readerForTenant(tenantId)
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-12-13T08:00:00Z') })
  const first = (await studio.upsertCompanyProfile(profile, confirm)).profile.syncedNumericFactIds
  const stable = [first.factory_area_sqm, first.annual_capacity]
  const originalIds = [first.employee_count, first.production_lines, ...stable]

  // 同一份车间简介只使用四项数据。直接传入账本读出的所有版本，不由用例预筛确认状态。
  async function draft(ids: readonly string[]) {
    const facts = [...(await reader.getMany(ids)).values()]
    expect(facts.map((f) => f.id)).toEqual(ids)
    const render = (locale: 'en' | 'zh-CN' | 'zh-TW') => studio.draftCompanyStoryFromConfirmedFacts({ tenantId, locale, facts })
    return { en: render('en'), cn: render('zh-CN'), tw: render('zh-TW') }
  }
  function expectStories(stories: Awaited<ReturnType<typeof draft>>, ids: readonly string[], staff: number, lines: number) {
    const en = `Workforce of ${staff}; Production lines: ${lines}`
    const cn = `员工规模：${staff}；产线数量：${lines}`
    const tw = `員工規模：${staff}；產線數量：${lines}`
    const cuts = (shortBio: string, fullAboutNarrative: string) => ({ shortBio, mediumStory: fullAboutNarrative, fullAboutNarrative, usedFactIds: ids })
    expect(stories).toEqual({
      en: cuts(en + '.', en + '; Factory area: 680.5 sqm; Annual capacity: 9,400 units.'),
      cn: cuts(cn + '。', cn + '；厂房面积：680.5 sqm；年产能：9,400 units。'),
      tw: cuts(tw + '。', tw + '；廠房面積：680.5 sqm；年產能：9,400 units。'),
    })
  }
  const original = await draft(originalIds)
  expectStories(original, originalIds, 72, 3)
  const pending = (await studio.upsertCompanyProfile(correction)).profile.syncedNumericFactIds
  expect(pending).toEqual({ ...first, employee_count: pending.employee_count, production_lines: pending.production_lines })
  const mixed = [first.employee_count, pending.employee_count, first.production_lines, pending.production_lines, ...stable]
  const statuses = async () => [...(await reader.getMany(mixed)).values()].map((f) => f.status)
  expect(await statuses()).toEqual(['CONFIRMED', 'DRAFT', 'CONFIRMED', 'DRAFT', 'CONFIRMED', 'CONFIRMED'])
  expect(await draft(mixed)).toEqual(original)

  const confirmed = await studio.upsertCompanyProfile(correction, confirm)
  expect(confirmed.profile.syncedNumericFactIds).toEqual(pending)
  expect(await statuses()).toEqual(['SUPERSEDED', 'CONFIRMED', 'SUPERSEDED', 'CONFIRMED', 'CONFIRMED', 'CONFIRMED'])
  const revised = await draft(mixed)
  expectStories(revised, [pending.employee_count, pending.production_lines, ...stable], 96, 6)

  const retry = await studio.upsertCompanyProfile(correction, confirm)
  expect(retry.profile.syncedNumericFactIds).toEqual(pending)
  expect((await reader.confirmedFor('COMPANY', null)).map((f) => f.id).sort()).toEqual(Object.values(pending).sort())
  expect(await draft(mixed)).toEqual(revised)
  expectStories(original, originalIds, 72, 3)

  // 显式检查英文候选文案，不代表自动采纳或发布。
  const requiredTerms = ['Workforce of 96', 'Production lines: 6']
  const forbiddenTerms = ['Workforce of 72', 'Production lines: 3']
  await studio.setBrandVoice(profile.actor, { tenantId, preset: 'TECHNICAL', requiredTerms, forbiddenTerms })
  expect(studio.validateCopyAgainstBrandVoice(tenantId, original.en.fullAboutNarrative)).toEqual({
    compliant: false,
    missingRequiredTerms: requiredTerms,
    hitForbiddenTerms: forbiddenTerms,
  })
  expect(studio.validateCopyAgainstBrandVoice(tenantId, revised.en.fullAboutNarrative)).toEqual({
    compliant: true,
    missingRequiredTerms: [],
    hitForbiddenTerms: [],
  })
  expect(outbound).not.toHaveBeenCalled()
})
