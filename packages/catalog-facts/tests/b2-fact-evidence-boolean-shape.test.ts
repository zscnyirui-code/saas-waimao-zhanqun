// B2-05 / B2-09: optional evidence flags are booleans, not free-form fields.
// All entries and audit records are private synthetic data; no certificates or external services.
import type { AuditEntry } from '@platform/core'
import { expect, it } from 'vitest'
import { createCatalogFactsService, type FactEvidenceBinding } from '../src/index.ts'

const tenantId = 'fixture-evidence'
const actor = { type: 'USER', id: 'fixture-editor' } as const
const file = { evidenceFileId: 'fixture-reference' }
const flags = ['certNumberMatched', 'holderMatched', 'modelMatched', 'expiryMatched', 'thirdPartyHolderAuthorized'] as const

function fixture() {
  const events: AuditEntry[] = []
  const ledger = createCatalogFactsService({
    audit: {
      async record(entry) {
        events.push(entry)
      },
    },
  })
  const propose = (text: string, evidence: FactEvidenceBinding | null = null, riskLevel: 'LOW' | 'HIGH' = 'LOW') =>
    ledger.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: 'fixture-item',
      sourceKind: 'MERCHANT_INPUT',
      attributeKey: 'housing_color',
      value: { t: 'text', text },
      riskLevel,
      evidence,
    })
  const review = (factId: string) => ({ tenantId, actor, factId, confirmedAtIso: '2026-12-13T00:00:00Z' })
  const snapshot = () => ({ csv: ledger.exportFactsCsv(tenantId), events: structuredClone(events) })
  return { ledger, propose, review, snapshot, reader: ledger.readerForTenant(tenantId) }
}

it.each(flags)('requires a boolean when %s is present on a new draft', async (flag) => {
  const { propose, snapshot } = fixture()
  const before = snapshot()
  for (const value of ['pending', 1, null]) {
    const input = { ...file, [flag]: value } as unknown as FactEvidenceBinding
    await expect(propose('Silver', input)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
    expect(snapshot()).toStrictEqual(before)
  }
})

it.each(flags)('rejects a non-boolean %s on review without changing the draft, active fact or audit', async (flag) => {
  const { ledger, propose, review, snapshot, reader } = fixture()
  const prior = await propose('Silver')
  await ledger.confirmFact(review(prior.id))
  const draft = await propose('White')
  const ids = [prior.id, draft.id]
  const rows = await reader.getMany(ids)
  expect(rows.get(prior.id)?.status).toBe('CONFIRMED')
  expect(rows.get(draft.id)?.status).toBe('DRAFT')
  const before = snapshot()
  for (const value of ['pending', 1, null]) {
    const evidence = { ...file, [flag]: value } as unknown as FactEvidenceBinding
    await expect(ledger.confirmFact({ ...review(draft.id), evidence })).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
    expect(snapshot()).toStrictEqual(before)
    expect(await reader.getMany(ids)).toStrictEqual(rows)
  }
  expect((await reader.confirmedFor('PRODUCT', 'fixture-item')).map((row) => row.id)).toStrictEqual([prior.id])
})

it('retains omission, partial evidence and genuine booleans on drafts', async () => {
  const { propose } = fixture()
  expect((await propose('Silver')).evidence).toBeNull()
  for (const evidence of [file, { ...file, modelMatched: true, expiryMatched: false }])
    expect((await propose('White', evidence)).evidence).toStrictEqual(evidence)
  for (const flag of flags)
    for (const value of [false, true]) {
      const evidence = { ...file, [flag]: value }
      expect((await propose('Blue', evidence)).evidence).toStrictEqual(evidence)
    }
})

it('preserves the existing evidence and reviewer requirements for high-risk facts', async () => {
  const { ledger, propose, review, snapshot } = fixture()
  const draft = await propose('Silver', null, 'HIGH')
  expect(draft).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH' })
  const input = review(draft.id)
  const before = snapshot()
  const blocked = { name: 'AppError', code: 'precondition_failed' }
  await expect(ledger.confirmFact(input)).rejects.toMatchObject(blocked)
  for (const flag of ['certNumberMatched', 'holderMatched', 'modelMatched', 'expiryMatched'] as const) {
    await expect(ledger.confirmFact({ ...input, evidence: { ...file, [flag]: false } })).rejects.toMatchObject(blocked)
  }
  const evidence = { ...file, holderMatched: true }
  await expect(ledger.confirmFact({ ...input, evidence, actor: { type: 'SYSTEM', id: null } })).rejects.toMatchObject({ name: 'AppError', code: 'forbidden' })
  expect(snapshot()).toStrictEqual(before)
  const { confirmed } = await ledger.confirmFact({ ...input, evidence })
  expect(confirmed).toMatchObject({ id: draft.id, status: 'CONFIRMED', confirmedByUserId: actor.id })
  expect(confirmed.evidence).toStrictEqual(evidence)
})
