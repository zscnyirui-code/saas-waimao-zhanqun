import type { AuditEntry } from '@platform/core'
import { expect, it } from 'vitest'
import { type CompanyProfileInput, createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const tenantId = 'synthetic-profile-tenant'
const pageId = 'synthetic-about-page'
const profile: CompanyProfileInput = {
  tenantId,
  actor: { type: 'USER', id: 'synthetic-profile-owner' },
  legalNames: { en: 'Synthetic Sample' },
  shortNames: {},
  foundedYear: 2000,
  companyType: 'MANUFACTURER',
  registeredAddress: 'Synthetic Test Address',
  employeeCount: 100,
  factoryAreaSqm: 500,
  productionLineCount: 2,
  annualCapacityUnits: 200,
  mainMarkets: [],
}

async function prepareReplacement() {
  const entries: AuditEntry[] = []
  const audit = {
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
  const facts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts: facts, audit, now: () => new Date('2026-12-01T08:00:00Z') })
  const original = await studio.upsertCompanyProfile(profile, { autoConfirmFacts: true })
  const oldId = original.profile.syncedNumericFactIds.employee_count
  await facts.usageRecorderForTenant(tenantId).replaceUsages({ type: 'PAGE_VERSION', id: pageId }, [
    { factId: oldId, pointer: '/hero/staff' },
    { factId: oldId, pointer: '/footer/staff' },
  ])
  const update = { ...profile, employeeCount: 150 }
  const draft = await studio.upsertCompanyProfile(update)
  const candidateId = draft.profile.syncedNumericFactIds.employee_count
  const reader = facts.readerForTenant(tenantId)
  const upsertCounts = () =>
    entries
      .filter((e) => e.action === 'brand.company_profile.upsert' && e.tenantId === tenantId && e.targetId === tenantId)
      .map((e) => e.metadata?.pendingSyncPageCount)
  return { studio, update, reader, oldId, candidateId, draft, upsertCounts }
}

it('仅保存替换草稿：仍使用原确认事实的页面不应被返回，也不应被审计为待同步', async () => {
  const { reader, oldId, candidateId, draft, upsertCounts } = await prepareReplacement()
  const records = await reader.getMany([oldId, candidateId])
  expect(candidateId).not.toBe(oldId)
  expect(records.get(oldId)?.status).toBe('CONFIRMED')
  expect(records.get(candidateId)?.status).toBe('DRAFT')
  expect.soft(draft.pendingSyncPageIds).toEqual([])
  expect.soft(upsertCounts()).toEqual([0, 0])
})

it('确认草稿：同一页面的多处引用只计一次；再次确认不重复标记', async () => {
  const { studio, update, reader, oldId, candidateId, upsertCounts } = await prepareReplacement()
  const before = upsertCounts().length
  const confirmed = await studio.upsertCompanyProfile(update, { autoConfirmFacts: true })
  const records = await reader.getMany([oldId, candidateId])
  expect(records.get(oldId)?.status).toBe('SUPERSEDED')
  expect(records.get(candidateId)?.status).toBe('CONFIRMED')
  expect(confirmed.pendingSyncPageIds).toEqual([pageId])
  expect(upsertCounts().slice(before)).toEqual([1])

  const retry = await studio.upsertCompanyProfile(update, { autoConfirmFacts: true })
  expect(retry.profile.syncedNumericFactIds.employee_count).toBe(candidateId)
  expect(retry.pendingSyncPageIds).toEqual([])
  expect(upsertCounts().slice(before)).toEqual([1, 0])
})
