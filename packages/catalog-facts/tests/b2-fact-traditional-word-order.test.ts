// B2-04/06: verb-first origin statements are not dates; reporting periods are not rankings.
import type { FactValue } from '@platform/core'
import { expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

it.each([
  { text: '製造於馬來西亞', risk: 'HIGH' },
  { text: '組裝於泰國', risk: 'HIGH' },
  { text: '生產於臺灣', risk: 'HIGH' },
  { text: '製造於 2026 年', risk: 'LOW' },
  { text: '全國第一 季銷售報表', risk: 'LOW' },
])('classifies $text as $risk in both text and list notes', async ({ text, risk }) => {
  const ledger = createCatalogFactsService({ audit: { async record() {} } })
  const draft = (value: FactValue) =>
    ledger.createCandidateFact({
      tenantId: 'fixture-word-order',
      actor: { type: 'USER', id: 'fixture-editor' },
      subjectType: 'PRODUCT',
      subjectId: 'fixture-lamp',
      attributeKey: 'catalog_note',
      sourceKind: 'MERCHANT_INPUT',
      riskLevel: 'LOW',
      value,
    })
  const note = await draft({ t: 'text', text })
  const list = await draft({ t: 'list', items: ['霧面外殼', text] })
  expect([note.riskLevel, list.riskLevel]).toStrictEqual([risk, risk])
})
