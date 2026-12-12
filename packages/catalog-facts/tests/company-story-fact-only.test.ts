import type { Actor, FactRecord } from '@platform/core'
import { expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const TENANT_A = 'tenant-pkg30-alpha'
const HUMAN_OWNER: Actor = { type: 'USER', id: 'user-pkg30-owner-1' }

function createStudioHarness() {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-11-28T09:00:00.000Z') })
  return { catalogFacts, studio, audit }
}

it.each([
  ['en', 'Production lines: 3.'],
  ['zh-CN', '产线数量：3。'],
] as const)('B3-07 %s does not pad a single confirmed fact with unsupported company claims', async (locale, expected) => {
  const { studio } = createStudioHarness()
  await studio.upsertCompanyProfile({
    tenantId: TENANT_A,
    actor: HUMAN_OWNER,
    legalNames: { en: 'Unconfirmed name', 'zh-CN': '未确认名称' },
    shortNames: {},
    foundedYear: 2014,
    companyType: 'TRADING_COMPANY',
    registeredAddress: 'Synthetic address',
    employeeCount: 10,
    factoryAreaSqm: 0,
    productionLineCount: 3,
    annualCapacityUnits: 0,
    mainMarkets: [],
  })
  const fact: FactRecord = {
    id: '11111111-1111-4111-8111-111111111105',
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'production_lines',
    value: { t: 'number', n: 3 },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  }
  const story = studio.draftCompanyStoryFromConfirmedFacts({ tenantId: TENANT_A, locale, facts: [fact] })
  expect(story).toEqual({ shortBio: expected, mediumStory: expected, fullAboutNarrative: expected, usedFactIds: [fact.id] })
})

it('B3-07 the three draft lengths expand only when there are additional confirmed facts', () => {
  const { studio } = createStudioHarness()
  const facts = ['first', 'second', 'third', 'fourth', 'fifth'].map(
    (value, index): FactRecord => ({
      id: `11111111-1111-4111-8111-11111111111${index}`,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: `detail_${index + 1}`,
      value: { t: 'text', text: value },
      status: 'CONFIRMED',
      riskLevel: 'LOW',
      validUntil: null,
    }),
  )
  const story = studio.draftCompanyStoryFromConfirmedFacts({ tenantId: TENANT_A, locale: 'en', facts })
  expect(story.shortBio).toContain('second')
  expect(story.shortBio).not.toContain('third')
  expect(story.mediumStory).toContain('fourth')
  expect(story.mediumStory).not.toContain('fifth')
  expect(story.fullAboutNarrative).toContain('fifth')
  expect(story.usedFactIds).toEqual(facts.map((fact) => fact.id))
})
