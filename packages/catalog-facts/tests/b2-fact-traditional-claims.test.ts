// B2-04/05/06: use the same neutral attribute for explicit claims and ordinary catalog text.
// Only an isolated in-memory ledger, synthetic reviewer and synthetic evidence identifiers are used.
import type { FactValue } from '@platform/core'
import { expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

const tenantId = 'fixture-traditional'
const actor = { type: 'USER', id: 'fixture-editor' } as const
function fixture() {
  const ledger = createCatalogFactsService({ audit: { async record() {} } })
  const candidate = (value: FactValue) =>
    ledger.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: 'fixture-lamp',
      attributeKey: 'catalog_note',
      sourceKind: 'MERCHANT_INPUT',
      riskLevel: 'LOW',
      value,
    })
  return { ledger, candidate }
}

it.each(['馬來西亞製造', '原產地：臺灣', '泰國組裝', '全國第一', '業界第一', '行業第一'])(
  'requires HIGH for the explicit claim %s in text and in a list item',
  async (text) => {
    const { candidate } = fixture()
    const single = await candidate({ t: 'text', text })
    const list = await candidate({ t: 'list', items: ['霧面外殼', text] })
    expect([single.riskLevel, list.riskLevel]).toStrictEqual(['HIGH', 'HIGH'])
  },
)

it.each(['寄送至馬來西亞', '最大功率 20 W', '第一批次', '型號 AX#1', '全國第一季銷售報表'])(
  'does not promote the ordinary catalog note %s to a claim',
  async (text) => {
    const { candidate } = fixture()
    expect((await candidate({ t: 'text', text })).riskLevel).toBe('LOW')
    expect((await candidate({ t: 'list', items: ['霧面外殼', text] })).riskLevel).toBe('LOW')
  },
)

it.each(['馬來西亞製造', '業界第一', '马来西亚制造', 'Rated #1 for reliability'])('preserves evidence checks through synthetic review of %s', async (text) => {
  const { ledger, candidate } = fixture()
  const fact = await candidate({ t: 'text', text })
  expect(fact).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH' })
  const input = { tenantId, actor, factId: fact.id, confirmedAtIso: '2026-12-13T00:00:00Z' }
  const evidence = { evidenceFileId: 'fixture-document', certNumberMatched: true, holderMatched: true, modelMatched: true, expiryMatched: true }
  const blocked = { name: 'AppError', code: 'precondition_failed' }
  await expect(ledger.confirmFact(input)).rejects.toMatchObject(blocked)
  await expect(ledger.confirmFact({ ...input, evidence: { ...evidence, modelMatched: false } })).rejects.toMatchObject(blocked)
  const reader = ledger.readerForTenant(tenantId)
  expect((await reader.getMany([fact.id])).get(fact.id)).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH' })
  const { confirmed } = await ledger.confirmFact({ ...input, evidence })
  expect(confirmed).toMatchObject({ id: fact.id, status: 'CONFIRMED', riskLevel: 'HIGH', confirmedByUserId: actor.id, evidence })
})
