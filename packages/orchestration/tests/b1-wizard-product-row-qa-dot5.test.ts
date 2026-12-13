import { describe, expect, it } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

function productRow(subjectId: string, rawValue: string) {
  return { subjectType: 'PRODUCT' as const, subjectId, attributeKey: 'wattage', rawValue }
}

async function importCandidateSpecs(rawEntries: ReturnType<typeof productRow>[]) {
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T00:00:00Z') })
  const email = 'import-fixture@example.test'
  const ip = '192.0.2.33'
  const userId = 'owner-fixture'
  const otp = await runtime.tenancy.requestLoginOtp({ email, ip })
  const { tenant } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    tenantName: 'Row Import Fixture',
    tenantSlug: 'row-import-fixture',
    idempotencyKey: 'row-import-fixture-register',
    ip,
  })
  const owner = runtime.tenancy.switchTenantContext({
    userId,
    targetTenantId: tenant.id,
    requestId: 'row-import-fixture-request',
  })
  const result = await runtime.orchestration.importExternalMaterialsInWizard(owner, {
    tenantId: tenant.id,
    sourceKind: 'SPREADSHEET_EXPORT',
    sourceUrlOrRef: 'synthetic-products.csv',
    ownershipAttested: true,
    rawEntries,
  })
  const factIds = runtime.growthOps.auditLedger
    .queryForTenant(tenant.id)
    .filter((event) => event.action === 'fact.propose')
    .flatMap((event) => (event.targetId ? [event.targetId] : []))
  const reader = runtime.catalogFacts.readerForTenant(tenant.id)
  const facts = [...(await reader.getMany(factIds)).values()]
  expect(result.importedCandidateCount).toBe(2)
  expect(facts).toHaveLength(2)
  for (const entry of rawEntries) {
    expect(await reader.confirmedFor('PRODUCT', entry.subjectId)).toEqual([])
  }
  return facts
}

describe('A3-16 / B1-15 / B2-01 | spreadsheet candidates preserve product row identity', () => {
  const downstreamRows = [productRow('model-B', '75 W'), productRow('model-C', '95 W')]
  const expectedFacts = [
    expect.objectContaining({
      subjectType: 'PRODUCT',
      subjectId: 'model-B',
      attributeKey: 'wattage',
      value: { t: 'number', n: 75, unit: 'W' },
      status: 'DRAFT',
    }),
    expect.objectContaining({
      subjectType: 'PRODUCT',
      subjectId: 'model-C',
      attributeKey: 'wattage',
      value: { t: 'number', n: 95, unit: 'W' },
      status: 'DRAFT',
    }),
  ]

  it('stores only unconfirmed candidates for the declared products when all supplied rows are usable', async () => {
    expect(await importCandidateSpecs(downstreamRows)).toEqual(expect.arrayContaining(expectedFacts))
  })

  it('ignores a blank wattage without assigning later rows’ specs to earlier models', async () => {
    const facts = await importCandidateSpecs([productRow('model-A', '   '), ...downstreamRows])
    expect(facts).toEqual(expect.arrayContaining(expectedFacts))
  })
})
