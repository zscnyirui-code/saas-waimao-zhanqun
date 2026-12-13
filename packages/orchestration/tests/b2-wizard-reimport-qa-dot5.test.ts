// B2-02/03/08, A3-02/03/16: use the local wizard's structured inputs, not a file decoder or a database.
import { expect, it } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

const revised = { source: 'revised.csv', name: 'Amber Fixture Works' }
const competing = { source: 'alternative.csv', name: 'Copper Fixture Works' }

it.each([
  [revised, competing],
  [competing, revised],
])('keeps the confirmed company name across rollback until the merchant selects %j over %j from two reimports', async (chosen, discarded) => {
  const confirmedAtIso = '2026-12-13T09:00:00.000Z'
  const { tenancy, orchestration: wizard, catalogFacts: ledger } = createPlatformBackendRuntime({ now: () => new Date(confirmedAtIso) })
  const actor = { type: 'USER', id: 'fixture-owner' } as const
  const ip = '192.0.2.20'
  const otp = await tenancy.requestLoginOtp({ email: 'reimport@example.test', ip })
  const { tenant } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: actor.id,
    tenantName: 'Wizard Fixture',
    tenantSlug: 'reimport-fixture',
    idempotencyKey: 'register-reimport-fixture',
    ip,
  })
  const tenantId = tenant.id
  const owner = tenancy.switchTenantContext({ userId: actor.id, targetTenantId: tenantId, requestId: 'wizard-reimport' })
  const reader = ledger.readerForTenant(tenantId)
  const confirm = (factId: string) => ledger.confirmFact({ tenantId, actor, factId, confirmedAtIso })
  async function importName(source: string, name: string) {
    const result = await wizard.importExternalMaterialsInWizard(owner, {
      tenantId,
      sourceKind: 'SPREADSHEET_EXPORT',
      sourceUrlOrRef: source,
      ownershipAttested: true,
      rawEntries: [{ subjectType: 'COMPANY', subjectId: null, attributeKey: 'company_name', rawValue: name }],
    })
    expect(result.importedCandidateCount).toBe(1)
  }
  async function checkName(name: string | null) {
    const status = await wizard.checkMinimumReadiness(tenantId)
    expect(status.confirmedCompanyName).toBe(name)
    expect(status.missingItems.includes('COMPANY_NAME')).toBe(name === null)
    // No products or contacts have been supplied.
    expect(status.ready).toBe(false)
  }

  wizard.startOrResumeOnboarding(owner, 'lighting')
  wizard.advanceOnboardingStep(owner, 'SELECT_INDUSTRY')
  const initialName = 'Original Fixture Works'
  await importName('original.csv', initialName)
  wizard.advanceOnboardingStep(owner, 'IMPORT_MATERIALS')
  await checkName(null)
  // The wizard returns a count. Take only the initial row's id from the export; no candidate order is assumed below.
  const firstId = ledger.exportFactsCsv(tenantId).split(/\r?\n/)[1]?.split(',')[0]
  if (!firstId) throw new Error('missing initial wizard fact')
  expect((await confirm(firstId)).confirmed).toMatchObject({ sourceFileId: 'original.csv', confirmedByUserId: actor.id })
  await checkName(initialName)

  wizard.rollbackOnboardingStep(owner, 'IMPORT_MATERIALS')
  expect(wizard.startOrResumeOnboarding(owner).currentStep).toBe('IMPORT_MATERIALS')
  await importName(revised.source, revised.name)
  await checkName(initialName)
  await importName(competing.source, competing.name)
  wizard.advanceOnboardingStep(owner, 'IMPORT_MATERIALS')
  const conflicts = ledger.listConflicts(tenantId)
  expect(conflicts).toHaveLength(1)
  const [group] = conflicts
  if (!group) throw new Error('missing company-name conflict')
  expect(group).toMatchObject({ subjectType: 'COMPANY', subjectId: null, attributeKey: 'company_name' })
  expect(group.candidates).toHaveLength(2)
  function candidateId(source: string, name: string) {
    const entry = group?.candidates.find((row) => row.sourceFileId === source)
    if (!entry) throw new Error('missing imported source')
    expect(entry).toMatchObject({ sourceKind: 'FILE_EXTRACTED', status: 'DRAFT', value: { t: 'text', text: name } })
    return entry.id
  }
  const keep = candidateId(chosen.source, chosen.name)
  const drop = candidateId(discarded.source, discarded.name)
  await checkName(initialName)
  const rejected = await ledger.rejectFact({ tenantId, actor, factId: drop, reason: 'Outdated name in supplier file' })
  expect(rejected).toMatchObject({ status: 'REJECTED', sourceFileId: discarded.source })
  expect(ledger.listConflicts(tenantId)).toEqual([])
  expect((await reader.getMany([keep])).get(keep)?.status).toBe('DRAFT')
  await checkName(initialName)

  const replacement = await confirm(keep)
  expect(replacement.supersededFactId).toBe(firstId)
  expect(replacement.confirmed).toMatchObject({ id: keep, sourceFileId: chosen.source, confirmedByUserId: actor.id })
  const facts = await reader.getMany([firstId, keep, drop])
  expect(facts.get(firstId)?.status).toBe('SUPERSEDED')
  expect(facts.get(drop)?.status).toBe('REJECTED')
  expect(facts.get(keep)?.status).toBe('CONFIRMED')
  expect((await reader.confirmedFor('COMPANY', null)).map(({ id }) => id)).toEqual([keep])
  await checkName(chosen.name)
})
