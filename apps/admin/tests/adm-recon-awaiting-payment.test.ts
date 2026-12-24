// /quotes/reconciliation: a request the buyer has not paid is not settled money and cannot be refunded (#85).
import { describe, expect, it } from 'vitest'
import { normalizeLedgerTransaction } from '../src/app/quotes/reconciliation/reconciliation-model'

const row = {
  id: 'f1000000-0000-4000-8000-000000000001',
  paymentRequestId: 'f1000000-0000-4000-8000-000000000001',
  quoteNumber: 'PI-2026-0001',
  occurredAtIso: '2026-12-24T00:00:00.000Z',
  currency: 'USD',
  amountMinor: '123456',
  refundedMinor: '0',
  payerName: '-',
  channelSource: 'OFFLINE_WIRE' as const,
  matchStatus: 'UNMATCHED' as const,
}

describe('open payment requests in the ledger', () => {
  it('keeps the amount due but offers nothing to refund', () => {
    const open = normalizeLedgerTransaction({ ...row, awaitingPayment: true })
    expect([open.amountMinor, open.refundableMinor, open.awaitingPayment, open.manualMatchAllowed]).toEqual([123456n, 0n, true, true])
  })

  it('leaves received money refundable', () => {
    const paid = normalizeLedgerTransaction({ ...row, matchStatus: 'MATCHED' })
    expect([paid.refundableMinor, paid.awaitingPayment]).toEqual([123456n, undefined])
  })
})
