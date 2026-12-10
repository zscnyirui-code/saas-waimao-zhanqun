import { describe, expect, it } from 'vitest'
import { productFactLedgerProjection } from '../src/server/products.ts'

// Permission-matrix inputs and artificial display DTOs only: no session, database or network.
const spec = (id: string, status: string, validUntil: string | null) => ({
  id, attributeKey: 'fixture_wattage', value: { t: 'number', n: 12, unit: 'W' }, unit: 'W', status, validUntil,
})
const rows = [
  spec('draft', 'DRAFT', null),
  spec('confirmed-without-expiry', 'CONFIRMED', null),
  spec('confirmed-until-later', 'CONFIRMED', '2099-01-01'),
  spec('expired', 'EXPIRED', '2000-01-01'),
]

describe('product detail fact projection', () => {
  it('product read without ledger access offers no ledger link and does not load rows, even effective confirmed specs', async () => {
    const projection = productFactLedgerProjection({ role: 'SALES' })
    let loads = 0
    const facts = await projection.factsForProduct(async () => { loads++; return rows })
    expect({ canReadFactLedger: projection.canReadFactLedger, loads, facts }).toEqual({ canReadFactLedger: false, loads: 0, facts: [] })
  })

  it.each(['VIEWER', 'EDITOR'] as const)('%s ledger access preserves the existing fact projection and order', async (role) => {
    const projection = productFactLedgerProjection({ role })
    let loads = 0
    const expected = structuredClone(rows)
    const facts = await projection.factsForProduct(async () => { loads++; return structuredClone(rows) })
    expect({ canReadFactLedger: projection.canReadFactLedger, loads, facts }).toEqual({ canReadFactLedger: true, loads: 1, facts: expected })
  })
})
