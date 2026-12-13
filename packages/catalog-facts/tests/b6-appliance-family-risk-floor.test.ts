// B6-01/03 + B2-03/05: the three high-risk appliance FAMILY fields use the same
// review policy for text, list and enum values. Synthetic ledger and evidence IDs only.
import type { FactValue } from '@platform/core'
import { APPLIANCE_PACK, LIGHTING_PACK } from '@platform/industry-packs'
import { expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

const source = {
  tenantId: 'fixture-appliance',
  actor: { type: 'USER', id: 'fixture-editor' },
  subjectType: 'PRODUCT',
  subjectId: 'fixture-item',
  sourceKind: 'MERCHANT_INPUT',
} as const
const fields = [
  { key: 'rated_voltage_frequency', value: { t: 'text', text: 'Fixture V/Hz' }, unit: 'V/Hz' },
  { key: 'safety_protections', value: { t: 'list', items: ['Fixture A', 'Fixture B'] }, unit: undefined },
  { key: 'energy_efficiency_rating', value: { t: 'enum', code: 'tier_2' }, unit: undefined },
] satisfies { key: string; value: FactValue; unit: string | undefined }[]
const levels = [undefined, 'LOW', 'MEDIUM', 'HIGH'] as const
const fixture = () => createCatalogFactsService({ audit: { async record() {} } })

it.each(fields)('uses the unique HIGH appliance family definition for $key', ({ key, value, unit }) => {
  const specs = APPLIANCE_PACK.attributes.filter((field) => field.key === key)
  expect(specs).toHaveLength(1)
  expect(specs[0]).toMatchObject({ familyCode: APPLIANCE_PACK.code, layer: 'FAMILY', valueType: value.t, riskLevel: 'HIGH' })
  expect(specs[0]?.subcategoryCode).toBeUndefined()
  expect(specs[0]?.unit).toBe(unit)
  if (value.t === 'enum') expect(specs[0]?.enumOptions?.some((option) => option.code === value.code)).toBe(true)
})

it.each(fields.flatMap(({ key, value }) => levels.map((level) => ({ key, value, level }))))(
  'holds $key at HIGH with requested level $level and requires evidenced human confirmation',
  async ({ key, value, level }) => {
    const ledger = fixture()
    const reader = ledger.readerForTenant(source.tenantId)
    const draft = await ledger.createCandidateFact({ ...source, attributeKey: key, value, ...(level ? { riskLevel: level } : {}) })
    expect(draft).toMatchObject({ attributeKey: key, value, sourceKind: source.sourceKind, status: 'DRAFT', confirmedByUserId: null, riskLevel: 'HIGH' })
    expect((await reader.getMany([draft.id])).get(draft.id)).toMatchObject({ value, status: 'DRAFT', riskLevel: 'HIGH' })
    const input = { tenantId: source.tenantId, actor: { type: 'USER', id: 'fixture-human' }, factId: draft.id, confirmedAtIso: '2026-12-13T08:00:00Z' } as const
    const evidence = { evidenceFileId: 'fixture-evidence', certNumberMatched: true, holderMatched: true, modelMatched: true, expiryMatched: true }
    const blocked = { name: 'AppError', code: 'precondition_failed' }
    await expect(ledger.confirmFact(input)).rejects.toMatchObject(blocked)
    await expect(ledger.confirmFact({ ...input, evidence: { ...evidence, modelMatched: false } })).rejects.toMatchObject(blocked)
    await expect(ledger.confirmFact({ ...input, evidence, actor: { type: 'SYSTEM', id: null } })).rejects.toMatchObject({ code: 'forbidden' })
    expect(await reader.confirmedFor(source.subjectType, source.subjectId)).toEqual([])
    const { confirmed } = await ledger.confirmFact({ ...input, evidence })
    expect(confirmed).toMatchObject({ id: draft.id, status: 'CONFIRMED', riskLevel: 'HIGH', confirmedByUserId: input.actor.id, value, evidence })
  },
)

it('keeps custom lookalikes separate and preserves existing power and lighting definitions', async () => {
  const ledger = fixture()
  for (const { key, value } of fields) {
    const draft = await ledger.createCandidateFact({ ...source, attributeKey: 'x_' + key, value })
    expect(draft).toMatchObject({ status: 'DRAFT', riskLevel: 'MEDIUM', value })
  }
  for (const attributeKey of ['rated_power', 'wattage']) {
    const draft = await ledger.createCandidateFact({ ...source, attributeKey, riskLevel: 'LOW', value: { t: 'number', n: 12, unit: 'W' } })
    expect(draft).toMatchObject({ status: 'DRAFT', riskLevel: 'MEDIUM' })
  }
  expect(LIGHTING_PACK.attributes.find((field) => field.key === 'ip_rating')).toMatchObject({
    familyCode: LIGHTING_PACK.code,
    layer: 'FAMILY',
    valueType: 'enum',
    riskLevel: 'HIGH',
  })
})
