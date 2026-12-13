import type { AuditEntry } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { CompanyProfileInput } from '../src/index.ts'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const PROFILE: CompanyProfileInput = {
  tenantId: 'tenant-profile-discrete-counts',
  actor: { type: 'USER', id: 'merchant-profile-discrete-counts' },
  legalNames: { en: 'Synthetic Factory Limited' },
  shortNames: { en: 'Synthetic Factory' },
  foundedYear: 2014,
  companyType: 'MANUFACTURER',
  registeredAddress: '1 Synthetic Industrial Road',
  employeeCount: 12,
  factoryAreaSqm: 310.5,
  productionLineCount: 2,
  annualCapacityUnits: 12000,
  mainMarkets: ['EU'],
}

function setup() {
  const entries: AuditEntry[] = []
  const audit = {
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now: () => new Date('2026-11-28T09:00:00.000Z') })
  return { catalogFacts, studio, entries }
}

describe('B3-01 company profile discrete values', () => {
  it('rejects a fractional founding year without creating a profile or ledger entries', async () => {
    const { catalogFacts, studio, entries } = setup()
    const ledgerBefore = catalogFacts.exportFactsCsv(PROFILE.tenantId)

    await expect(studio.upsertCompanyProfile({ ...PROFILE, foundedYear: 2014.5 })).rejects.toMatchObject({ code: 'invalid_input' })

    expect(studio.getCompanyProfile(PROFILE.tenantId)).toBeNull()
    expect(catalogFacts.exportFactsCsv(PROFILE.tenantId)).toBe(ledgerBefore)
    expect(entries).toEqual([])
  })

  it('rejects a fractional line count before replacing a saved profile or any of its facts', async () => {
    const { catalogFacts, studio, entries } = setup()
    const saved = await studio.upsertCompanyProfile(PROFILE, { autoConfirmFacts: true })
    const ledgerBefore = catalogFacts.exportFactsCsv(PROFILE.tenantId)
    const auditCount = entries.length

    await expect(studio.upsertCompanyProfile({ ...PROFILE, foundedYear: 2015, productionLineCount: 2.5 }, { autoConfirmFacts: true })).rejects.toMatchObject({
      code: 'invalid_input',
    })

    expect(studio.getCompanyProfile(PROFILE.tenantId)).toEqual(saved.profile)
    expect(catalogFacts.exportFactsCsv(PROFILE.tenantId)).toBe(ledgerBefore)
    expect(entries).toHaveLength(auditCount)
  })

  it('still synchronizes integer years and line counts and fractional factory area to the fact ledger', async () => {
    const { catalogFacts, studio } = setup()
    const { profile } = await studio.upsertCompanyProfile(PROFILE)
    const refs = profile.syncedNumericFactIds
    const facts = await catalogFacts.readerForTenant(PROFILE.tenantId).getMany([refs.founded_year, refs.production_lines, refs.factory_area_sqm])

    expect(profile).toMatchObject({ foundedYear: 2014, productionLineCount: 2, factoryAreaSqm: 310.5 })
    expect(facts.get(refs.founded_year)?.value).toEqual({ t: 'number', n: 2014 })
    expect(facts.get(refs.production_lines)?.value).toEqual({ t: 'number', n: 2 })
    expect(facts.get(refs.factory_area_sqm)?.value).toEqual({ t: 'number', n: 310.5, unit: 'sqm' })
  })
})
