// A3-16 / B1-15 / B2-01,03: exercise the ordinary spreadsheet wizard and read its draft ledger.
import { expect, it } from 'vitest'
import { createPlatformBackendRuntime, type OnboardingSourceImportInput } from '../src/index.ts'

async function importSheet(rawEntries: OnboardingSourceImportInput['rawEntries'], accepted: number) {
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-01T12:00:00Z') })
  const { tenancy, catalogFacts } = runtime
  const userId = 'b1150001-0000-4000-8000-000000000001'
  const ip = '192.0.2.15'
  const otp = await tenancy.requestLoginOtp({ email: 'wizard@example.test', ip })
  const { tenant } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    tenantName: 'Wizard fixture',
    tenantSlug: 'wizard-fixture',
    idempotencyKey: 'b1-wizard-fixture-registration',
    ip,
  })
  const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenant.id, requestId: 'b1-wizard-fixture' })
  const result = await runtime.orchestration.importExternalMaterialsInWizard(owner, {
    tenantId: tenant.id,
    sourceKind: 'SPREADSHEET_EXPORT',
    sourceUrlOrRef: 'fixture-materials.csv',
    ownershipAttested: true,
    rawEntries,
  })
  expect(result.importedCandidateCount).toBe(accepted)
  // Use the exported id column only to enumerate the new tenant's facts. Read nullable ids and typed values from the actual ledger.
  const lines = catalogFacts.exportFactsCsv(tenant.id).trimEnd().split(/\r?\n/).slice(1)
  const ids = lines.map((line) => line.slice(0, line.indexOf(',')))
  expect(ids).toHaveLength(accepted)
  const reader = catalogFacts.readerForTenant(tenant.id)
  const rows = await reader.getMany(ids)
  expect(rows.size).toBe(accepted)
  return [...rows.values()].map(({ subjectType, subjectId, attributeKey, value, status }) => ({ subjectType, subjectId, attributeKey, value, status }))
}
it('a missing attribute between products must not reassign later identical material values to a skipped subject', async () => {
  const rows = await importSheet(
    [
      { subjectType: 'PRODUCT', subjectId: 'part-first', attributeKey: 'model_number', rawValue: 'Series A' },
      { subjectType: 'FACTORY', subjectId: 'skip-factory', attributeKey: '  ', rawValue: 'No label' },
      { subjectType: 'PRODUCT', subjectId: 'part-west', attributeKey: 'material', rawValue: 'Ceramic' },
      { subjectType: 'PRODUCT', subjectId: 'part-east', attributeKey: 'material', rawValue: 'Ceramic' },
    ],
    3,
  )
  expect(rows).toEqual(
    expect.arrayContaining([
      { subjectType: 'PRODUCT', subjectId: 'part-first', attributeKey: 'model_number', value: { t: 'text', text: 'Series A' }, status: 'DRAFT' },
      { subjectType: 'PRODUCT', subjectId: 'part-west', attributeKey: 'material', value: { t: 'text', text: 'Ceramic' }, status: 'DRAFT' },
      { subjectType: 'PRODUCT', subjectId: 'part-east', attributeKey: 'material', value: { t: 'text', text: 'Ceramic' }, status: 'DRAFT' },
    ]),
  )
})
it('after a blank value the wizard retains nullable subjects and the later named factory with its own typed value', async () => {
  const rows = await importSheet(
    [
      { subjectType: 'PRODUCT', subjectId: 'part-one', attributeKey: 'moq', rawValue: '17' },
      { subjectType: 'PRODUCT', subjectId: 'skip-part', attributeKey: 'wattage', rawValue: '  ' },
      { subjectType: 'COMPANY', subjectId: null, attributeKey: 'company_name', rawValue: 'Fixture Works' },
      { subjectType: 'PRODUCT', attributeKey: 'material', rawValue: 'Glass' },
      { subjectType: 'FACTORY', subjectId: 'factory-east', attributeKey: 'employees', rawValue: '26' },
    ],
    4,
  )
  expect(rows).toEqual(
    expect.arrayContaining([
      { subjectType: 'PRODUCT', subjectId: 'part-one', attributeKey: 'moq', value: { t: 'number', n: 17 }, status: 'DRAFT' },
      { subjectType: 'COMPANY', subjectId: null, attributeKey: 'company_name', value: { t: 'text', text: 'Fixture Works' }, status: 'DRAFT' },
      { subjectType: 'PRODUCT', subjectId: null, attributeKey: 'material', value: { t: 'text', text: 'Glass' }, status: 'DRAFT' },
      { subjectType: 'FACTORY', subjectId: 'factory-east', attributeKey: 'employees', value: { t: 'number', n: 26 }, status: 'DRAFT' },
    ]),
  )
})
it('a filename used for parser provenance is never an anonymous subject id, including an unfiltered sheet', async () => {
  expect(await importSheet([{ subjectType: 'PRODUCT', attributeKey: 'input_voltage', rawValue: ' 12 V ' }], 1)).toEqual([
    { subjectType: 'PRODUCT', subjectId: null, attributeKey: 'input_voltage', value: { t: 'number', n: 12, unit: 'V' }, status: 'DRAFT' },
  ])
})
