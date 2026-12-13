import type { FactValue } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCatalogFactsService } from '../src/index.ts'

async function classify(value: FactValue) {
  const service = createCatalogFactsService({ audit: { async record() {} } })
  const fact = await service.createCandidateFact({
    tenantId: 'synthetic-tenant',
    actor: { type: 'USER', id: 'synthetic-editor' },
    subjectType: 'PRODUCT',
    subjectId: 'sample-light',
    attributeKey: 'catalog_note',
    value,
    riskLevel: 'LOW',
    sourceKind: 'MERCHANT_INPUT',
  })
  return fact.riskLevel
}

describe('B2-04 · standalone rank claims in candidate facts', () => {
  it.each(['#1 supplier', 'Rated #1 for reliability'])('classifies %j as high risk', async (text) => {
    expect(await classify({ t: 'text', text })).toBe('HIGH')
  })

  it('finds a standalone rank in a list item', async () => {
    expect(await classify({ t: 'list', items: ['finish: matte', 'Rated #1 for reliability'] })).toBe('HIGH')
  })

  it.each(['Batch #10', 'Finish #1a2b3c', 'Model AX#1'])('does not elevate %j as a rank claim', async (text) => {
    expect(await classify({ t: 'text', text })).toBe('LOW')
  })
})
