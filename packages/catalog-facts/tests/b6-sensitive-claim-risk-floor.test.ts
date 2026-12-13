// B6-06 / B2-03,05. Isolated merchant ledger, artificial list values and evidence IDs only.
import { APPLIANCE_PACK, LIGHTING_PACK } from '@platform/industry-packs'
import { expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

const source = {
  tenantId: 'fixture-merchant',
  actor: { type: 'USER', id: 'fixture-editor' },
  subjectType: 'PRODUCT',
  subjectId: 'fixture-item',
  sourceKind: 'MERCHANT_INPUT',
} as const
const value = { t: 'list' as const, items: ['Fixture B', 'Fixture A'] }
const ledger = () => createCatalogFactsService({ audit: { async record() {} } })
const fields = [
  { pack: LIGHTING_PACK, key: 'wireless_protocol', subcategoryCode: 'smart_lighting' },
  { pack: APPLIANCE_PACK, key: 'food_contact_material', subcategoryCode: 'kitchen_appliance' },
]
const levels = [undefined, 'LOW', 'MEDIUM', 'HIGH'] as const

it.each(fields)('uses the unique HIGH list definition for $key', ({ pack, key, subcategoryCode }) => {
  const definitions = pack.attributes.filter((attr) => attr.key === key)
  expect(definitions).toHaveLength(1)
  expect(definitions[0]).toMatchObject({ familyCode: pack.code, subcategoryCode, layer: 'SUBCATEGORY', valueType: 'list', riskLevel: 'HIGH' })
  expect(definitions[0]?.unit).toBeUndefined()
})

it.each(fields.flatMap(({ key }) => levels.map((level) => ({ key, level }))))(
  'requires evidence and human review for $key requested at $level',
  async ({ key, level }) => {
    const service = ledger()
    const reader = service.readerForTenant(source.tenantId)
    const draft = await service.createCandidateFact({ ...source, attributeKey: key, value, ...(level ? { riskLevel: level } : {}) })
    expect(draft).toMatchObject({ attributeKey: key, sourceKind: source.sourceKind, status: 'DRAFT', confirmedByUserId: null, riskLevel: 'HIGH', value })
    expect((await reader.getMany([draft.id])).get(draft.id)).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH', value })
    const review = {
      tenantId: source.tenantId,
      actor: { type: 'USER', id: 'fixture-reviewer' },
      factId: draft.id,
      confirmedAtIso: '2026-12-13T00:00:00Z',
    } as const
    const evidence = { evidenceFileId: 'fixture-evidence', certNumberMatched: true, holderMatched: true, modelMatched: true, expiryMatched: true }
    const missing = { name: 'AppError', code: 'precondition_failed' }
    await expect(service.confirmFact(review)).rejects.toMatchObject(missing)
    await expect(service.confirmFact({ ...review, evidence: { ...evidence, holderMatched: false } })).rejects.toMatchObject(missing)
    await expect(service.confirmFact({ ...review, actor: { type: 'SYSTEM', id: null }, evidence })).rejects.toMatchObject({
      name: 'AppError',
      code: 'forbidden',
    })
    expect(await reader.confirmedFor(source.subjectType, source.subjectId)).toStrictEqual([])
    const { confirmed } = await service.confirmFact({ ...review, evidence })
    expect(confirmed).toMatchObject({ id: draft.id, status: 'CONFIRMED', riskLevel: 'HIGH', confirmedByUserId: review.actor.id, evidence, value })
  },
)

it('keeps ordinary nearby labels LOW and the two FAMILY power fields MEDIUM', async () => {
  const service = ledger()
  for (const attributeKey of ['wireless_protocol_note', 'food_contact_material_label', 'companion_app']) {
    const draft = await service.createCandidateFact({ ...source, attributeKey, value: { t: 'text', text: 'Fixture label' }, riskLevel: 'LOW' })
    expect(draft).toMatchObject({ riskLevel: 'LOW', status: 'DRAFT' })
  }
  for (const attributeKey of ['wattage', 'rated_power']) {
    const draft = await service.createCandidateFact({ ...source, attributeKey, value: { t: 'number', n: 30, unit: 'W' }, riskLevel: 'LOW' })
    expect(draft).toMatchObject({ riskLevel: 'MEDIUM', status: 'DRAFT' })
  }
})
