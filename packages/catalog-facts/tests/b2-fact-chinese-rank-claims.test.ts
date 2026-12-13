// B2-04/05: explicit marketing ranks on an ordinary catalog attribute are not technical maxima.
// Isolated draft data only. No confirmation attempt before the classification assertion.
import type { FactValue } from '@platform/core'
import { expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

const tenantId = 'rank-fixture'
const actor = { type: 'USER', id: 'fixture-editor' } as const
function setup() {
  const ledger = createCatalogFactsService({ audit: { async record() {} } })
  const propose = (value: FactValue) =>
    ledger.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: 'sample-lamp',
      sourceKind: 'MERCHANT_INPUT',
      attributeKey: 'catalog_note',
      riskLevel: 'LOW',
      value,
    })
  return { ledger, propose }
}

it.each(['全球第一', '世界第一品牌', '全国最大供应商', '行業最大製造商', '世界最大', '全國最大供應商', '全球最大', '行業第一'])(
  'keeps an explicit rank %s in text or a list as a HIGH draft despite a LOW request',
  async (text) => {
    const { propose } = setup()
    const single = await propose({ t: 'text', text })
    const list = await propose({ t: 'list', items: ['霧面外殼', text] })
    for (const fact of [single, list]) expect(fact).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH', confirmedByUserId: null, confirmedAtIso: null })
  },
)

it.each(['全球第一季', '世界第一 批次', '全国最大功率', '行業最大 電流', '型號 AX#1', '第一批次', '最大功率'])(
  'leaves ordinary reporting periods, batches, identifiers or technical values unchanged: %s',
  async (text) => {
    const { propose } = setup()
    const single = await propose({ t: 'text', text })
    const list = await propose({ t: 'list', items: ['霧面外殼', text] })
    for (const fact of [single, list]) expect(fact).toMatchObject({ status: 'DRAFT', riskLevel: 'LOW' })
  },
)

it.each(['全球第一', '行業最大製造商', '全國第一'])('requires matching evidence and a human review for %s', async (text) => {
  const { ledger, propose } = setup()
  const fact = await propose({ t: 'list', items: ['霧面外殼', text] })
  expect(fact).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH' })
  const input = { tenantId, actor, factId: fact.id, confirmedAtIso: '2026-12-13T08:00:00Z' }
  const evidence = { evidenceFileId: 'fixture-evidence', certNumberMatched: true, holderMatched: true, modelMatched: true, expiryMatched: true }
  const blocked = { name: 'AppError', code: 'precondition_failed' }
  await expect(ledger.confirmFact(input)).rejects.toMatchObject(blocked)
  await expect(ledger.confirmFact({ ...input, evidence: { ...evidence, holderMatched: false } })).rejects.toMatchObject(blocked)
  const reader = ledger.readerForTenant(tenantId)
  expect((await reader.getMany([fact.id])).get(fact.id)).toMatchObject({ status: 'DRAFT', riskLevel: 'HIGH' })
  const { confirmed } = await ledger.confirmFact({ ...input, evidence })
  expect(confirmed).toMatchObject({ id: fact.id, status: 'CONFIRMED', riskLevel: 'HIGH', confirmedByUserId: actor.id, evidence })
})
