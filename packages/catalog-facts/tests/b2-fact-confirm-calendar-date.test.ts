// B2-03/05/12/14: validate the original calendar date before replacing a confirmed fact.
// Use only a private merchant ledger, synthetic content, audit entries and evidence IDs.
import type { AuditEntry } from '@platform/core'
import { expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

const actor = { type: 'USER', id: 'fixture-reviewer' } as const
const tenantId = 'fixture-calendar'
const source = { tenantId, actor, subjectType: 'PRODUCT', subjectId: 'fixture-item', attributeKey: 'housing_color', sourceKind: 'MERCHANT_INPUT' } as const
function fixture() {
  const audit: AuditEntry[] = []
  const ledger = createCatalogFactsService({
    audit: {
      async record(entry) {
        audit.push(entry)
      },
    },
  })
  const propose = (text: string) => ledger.createCandidateFact({ ...source, value: { t: 'text', text } })
  const confirm = (factId: string, confirmedAtIso: string) => ledger.confirmFact({ tenantId, actor, factId, confirmedAtIso })
  return { audit, ledger, reader: ledger.readerForTenant(tenantId), propose, confirm }
}

it.each(['2100-02-29T12:00:00Z', '2026-04-31T00:01:02.123+13:00', '2028-02-30T23:45:00-08:00'])(
  'rejects %s without superseding, confirming or auditing',
  async (stamp) => {
    const { audit, reader, propose, confirm } = fixture()
    const old = await propose('Silver')
    await confirm(old.id, '2026-01-01T00:00:00Z')
    const draft = await propose('White')
    const ids = [old.id, draft.id]
    const before = await reader.getMany(ids)
    const count = audit.length
    await expect.soft(confirm(draft.id, stamp)).rejects.toMatchObject({ name: 'AppError', code: 'invalid_input' })
    expect.soft(audit.slice(count)).toEqual([])
    expect.soft(await reader.getMany(ids)).toStrictEqual(before)
    expect((await reader.confirmedFor(source.subjectType, source.subjectId)).map((f) => f.id)).toEqual([old.id])
    const retried = await confirm(draft.id, '2028-02-29T10:00:00Z')
    expect(retried.supersededFactId).toBe(old.id)
    expect(audit.slice(count)).toMatchObject([{ action: 'fact.confirm', targetId: draft.id }])
  },
)

it.each(['2000-02-29T12:00:00Z', '2028-02-29T00:01:02.000123+13:00', '2032-02-29T23:59:59.987-08:00'])(
  'keeps the legal leap-day timestamp %s unchanged',
  async (confirmedAtIso) => {
    const { audit, propose, confirm } = fixture()
    const draft = await propose('Silver')
    const { confirmed } = await confirm(draft.id, confirmedAtIso)
    expect(confirmed).toMatchObject({ id: draft.id, status: 'CONFIRMED', confirmedAtIso, confirmedByUserId: actor.id })
    expect(audit.filter((event) => event.action === 'fact.confirm')).toMatchObject([{ targetId: draft.id, actor }])
  },
)

it('retains the original expiry day and evidence requirements on a local leap day', async () => {
  const { ledger, reader, audit } = fixture()
  const draft = await ledger.createCandidateFact({ ...source, riskLevel: 'HIGH', value: { t: 'text', text: 'Fixture' }, validUntil: '2028-03-01' })
  const input = { tenantId, actor, factId: draft.id, confirmedAtIso: '2028-02-29T23:59:00-08:00' }
  const evidence = { evidenceFileId: 'fixture-document', certNumberMatched: true, holderMatched: true, modelMatched: true, expiryMatched: true }
  const blocked = { name: 'AppError', code: 'precondition_failed' }
  const count = audit.length
  await expect(ledger.confirmFact({ ...input, evidence, confirmedAtIso: '2028-03-01T00:01:00+13:00' })).rejects.toMatchObject(blocked)
  await expect(ledger.confirmFact(input)).rejects.toMatchObject(blocked)
  await expect(ledger.confirmFact({ ...input, evidence, actor: { type: 'SYSTEM', id: null } })).rejects.toMatchObject({ code: 'forbidden' })
  expect(audit).toHaveLength(count)
  expect((await reader.getMany([draft.id])).get(draft.id)?.status).toBe('DRAFT')
  const { confirmed } = await ledger.confirmFact({ ...input, evidence })
  expect(confirmed).toMatchObject({ confirmedAtIso: input.confirmedAtIso, confirmedByUserId: actor.id, status: 'CONFIRMED', evidence })
})
