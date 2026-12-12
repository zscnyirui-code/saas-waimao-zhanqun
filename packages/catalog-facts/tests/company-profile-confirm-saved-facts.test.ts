import type { Actor, AuditEntry } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const TENANT_A = 'tenant-pkg30-alpha'
const HUMAN_OWNER: Actor = { type: 'USER', id: 'user-pkg30-owner-1' }

function createStudioHarness() {
  const entries: AuditEntry[] = []
  const audit = {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-11-28T09:00:00.000Z') })
  return { catalogFacts, studio, audit }
}

it('B3-01 商户二次确认未改动的数值草稿：沿用事实编号、返回受影响页面，重复确认不再写事实', async () => {
  const { catalogFacts, studio, audit } = createStudioHarness()
  const input = {
    tenantId: TENANT_A,
    actor: HUMAN_OWNER,
    legalNames: { en: 'Synthetic Company' },
    shortNames: {},
    foundedYear: 2001,
    companyType: 'MANUFACTURER' as const,
    registeredAddress: 'Synthetic address',
    employeeCount: 80,
    factoryAreaSqm: 3000,
    productionLineCount: 2,
    annualCapacityUnits: 100,
    mainMarkets: [],
  }
  const confirmFact = vi.spyOn(catalogFacts, 'confirmFact')
  const first = await studio.upsertCompanyProfile(input, { autoConfirmFacts: true })
  const oldId = first.profile.syncedNumericFactIds.employee_count
  expect(confirmFact).toHaveBeenCalledWith(
    expect.objectContaining({ factId: oldId, evidence: expect.objectContaining({ evidenceFileId: `company-profile:${TENANT_A}:employee_count` }) }),
  )
  await catalogFacts.usageRecorderForTenant(TENANT_A).replaceUsages({ type: 'PAGE_VERSION', id: 'staff-page' }, [{ factId: oldId, pointer: '/staff' }])

  const update = { ...input, employeeCount: 90 }
  const draft = await studio.upsertCompanyProfile(update)
  const candidateId = draft.profile.syncedNumericFactIds.employee_count
  const reader = catalogFacts.readerForTenant(TENANT_A)
  expect((await reader.getMany([candidateId])).get(candidateId)?.status).toBe('DRAFT')
  await expect(studio.upsertCompanyProfile({ ...update, actor: { type: 'SYSTEM', id: null } }, { autoConfirmFacts: true })).rejects.toMatchObject({
    code: 'forbidden',
  })
  expect((await reader.getMany([candidateId])).get(candidateId)?.status).toBe('DRAFT')

  const confirmed = await studio.upsertCompanyProfile(update, { autoConfirmFacts: true })
  expect(confirmed.profile.syncedNumericFactIds).toEqual(draft.profile.syncedNumericFactIds)
  expect(confirmed.pendingSyncPageIds).toEqual(['staff-page'])
  // 已保存的候选事实用原证据确认，不用重建的档案证据覆盖它。
  expect(confirmFact.mock.calls.find(([call]) => call.factId === candidateId)?.[0]).not.toHaveProperty('evidence')
  const facts = await reader.getMany([oldId, candidateId])
  expect(facts.get(oldId)?.status).toBe('SUPERSEDED')
  expect(facts.get(candidateId)?.status).toBe('CONFIRMED')

  const retry = await studio.upsertCompanyProfile(update, { autoConfirmFacts: true })
  expect(retry.profile.syncedNumericFactIds).toEqual(draft.profile.syncedNumericFactIds)
  expect(retry.pendingSyncPageIds).toEqual([])
  expect(audit.entries.filter((entry) => entry.action === 'fact.confirm' && entry.targetId === candidateId)).toHaveLength(1)
})
