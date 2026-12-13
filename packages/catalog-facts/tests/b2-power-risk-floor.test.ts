// B2-04 / B6-02/03: the two shipped FAMILY power fields keep their pack risk in the fact ledger.
import { APPLIANCE_PACK, LIGHTING_PACK } from '@platform/industry-packs'
import { expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

const actor = { type: 'USER', id: 'fixture-editor' } as const
const source = { tenantId: 'fixture-power', actor, subjectType: 'PRODUCT', subjectId: 'fixture-product', sourceKind: 'MERCHANT_INPUT' } as const
const fixture = () => createCatalogFactsService({ audit: { async record() {} } })
const fields = [
  { pack: LIGHTING_PACK, key: 'wattage' },
  { pack: APPLIANCE_PACK, key: 'rated_power' },
]

it.each(fields)('keeps the $key family floor when a merchant requests LOW', async ({ pack, key }) => {
  const definition = pack.attributes.find((attr) => attr.key === key)
  expect(definition).toMatchObject({
    familyCode: pack.code,
    layer: 'FAMILY',
    valueType: 'number',
    unit: 'W',
    allowedUnits: expect.arrayContaining(['W', 'kW']),
    riskLevel: 'MEDIUM',
  })
  const ledger = fixture()
  const reader = ledger.readerForTenant(source.tenantId)
  for (const value of [
    { t: 'number', n: 50, unit: 'W' },
    { t: 'number', n: 0.05, unit: 'kW' },
  ] as const) {
    const fact = await ledger.createCandidateFact({ ...source, attributeKey: key, value, riskLevel: 'LOW' })
    expect(fact).toMatchObject({ sourceKind: source.sourceKind, sourceFileId: null, confirmedByUserId: null, status: 'DRAFT', attributeKey: key, value })
    expect.soft(fact.riskLevel).toBe('MEDIUM')
    expect.soft((await reader.getMany([fact.id])).get(fact.id)).toMatchObject({ status: 'DRAFT', riskLevel: 'MEDIUM', value })
  }
  expect(await reader.confirmedFor(source.subjectType, source.subjectId)).toStrictEqual([])
})

it.each(fields)('keeps default and stronger risk for $key and does not confirm HIGH without evidence', async ({ key }) => {
  const ledger = fixture()
  const input = { ...source, attributeKey: key, value: { t: 'number', n: 120, unit: 'W' } } as const
  const ordinary = await ledger.createCandidateFact(input)
  expect(ordinary).toMatchObject({ status: 'DRAFT', riskLevel: 'MEDIUM' })
  const requested = await ledger.createCandidateFact({ ...input, riskLevel: 'HIGH' })
  const claim = await ledger.createCandidateFact({ ...input, riskLevel: 'LOW', value: { t: 'text', text: 'Rated #1 for reliability' } })
  for (const fact of [requested, claim]) {
    expect(fact).toMatchObject({ riskLevel: 'HIGH', status: 'DRAFT' })
    await expect(ledger.confirmFact({ tenantId: source.tenantId, actor, factId: fact.id, confirmedAtIso: '2026-12-13T00:00:00Z' })).rejects.toMatchObject({
      name: 'AppError',
      code: 'precondition_failed',
    })
  }
  expect(await ledger.readerForTenant(source.tenantId).confirmedFor(source.subjectType, source.subjectId)).toStrictEqual([])
})

it('does not apply the family rule to nearby text keys or a dimension', async () => {
  const ledger = fixture()
  for (const attributeKey of ['wattage_label', 'rated_power_note', 'dimensions']) {
    const fact = await ledger.createCandidateFact({ ...source, attributeKey, value: { t: 'text', text: 'Fixture' }, riskLevel: 'LOW' })
    expect(fact).toMatchObject({ riskLevel: 'LOW', status: 'DRAFT' })
  }
})
