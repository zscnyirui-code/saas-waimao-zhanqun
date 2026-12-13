// Dot3 S2 · E1-01 / E1-07. Match the description and integer capacity of 0610 quote_line.
// Use real draft operations only; never approve, send, open a buyer link or start a payment.
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { createAdapterSuite } from '@platform/adapters'
import { AppError, type AuditEntry, type TenantContext } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTradePaymentsService, type QuoteLineItem, type TradePaymentsDeps } from '../src/index.ts'
import { createPayoutAndQuotesHandlers } from '../src/payout-and-quotes.ts'
import { createTradePaymentsStore } from '../src/store.ts'

const owner: TenantContext = {
  tenantId: 'e1010000-0000-4000-8000-000000000001',
  userId: 'synthetic-owner',
  membershipId: 'synthetic-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'Asia/Shanghai',
  requestId: 'e1-local-draft',
  ip: '192.0.2.18',
  country: 'CN',
}
const baseLine: QuoteLineItem = { sku: 'A', description: 'Sample lamp', quantity: 3, unitPriceMinor: 125 }
const maxQuantity = 99_999_999_999
const maxText = '灯'.repeat(1999) + '💡'
const sample: QuoteLineItem = { sku: 'B', description: 'Sample shade', quantity: 1, unitPriceMinor: 0 }
const boundary = { ...sample, description: '  ' + maxText + '  ', quantity: maxQuantity }
const invalid = [
  { reason: '2001 trimmed Unicode code points', line: { ...sample, description: '  ' + maxText + '灯  ' } },
  { reason: 'a twelfth integer digit at zero unit price', line: { ...sample, quantity: 100_000_000_000 } },
]

async function fixture(observeRevision = false) {
  const signingSecret = randomBytes(32).toString('hex')
  const suite = createAdapterSuite({ profile: 'local', signingSecret })
  expect(suite.payment.sandbox).toBe(true)
  const audit: AuditEntry[] = []
  const deps: TradePaymentsDeps = {
    paymentAdapter: suite.payment,
    signingSecret,
    now: () => new Date('2031-01-15T10:00:00Z'),
    audit: {
      async record(entry) {
        audit.push(entry)
      },
    },
  }
  // The public service does not expose drafts for inspection. Use its own handler and store
  // for the revision rollback assertions, observing the original state without mutating it.
  const store = observeRevision ? createTradePaymentsStore(deps) : undefined
  const service = store ? createPayoutAndQuotesHandlers(store) : createTradePaymentsService(deps)
  const account = await service.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Synthetic vendor',
    maskedAccountDisplay: 'Local fixture',
    stepUpVerified: true,
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')
  const draft = (lines: readonly QuoteLineItem[], ctx = owner) =>
    service.createQuoteDraft(ctx, {
      inquiryId: 'fixture-inquiry',
      currency: 'USD',
      incoterm: 'FOB',
      lines,
      payoutAccountId: account.id,
      validUntilIso: '2031-01-22T10:00:00Z',
    })
  const quoteActions = () => audit.filter((entry) => entry.targetType === 'quote').map((entry) => entry.action)
  return { draft, service, store, quoteActions }
}

// Keep generated draft links out of a first-red assertion report.
async function outcome(result: Promise<unknown>) {
  try {
    await result
    return 'accepted'
  } catch (error) {
    if (error instanceof AppError) return error.code
    throw error
  }
}

describe('E1: quote draft and revision line bounds', () => {
  it('accepts 2000 trimmed code points (not UTF-16 units) and all 11 quantity digits in both operations', async () => {
    const { draft, service, quoteActions } = await fixture()
    const initial = await draft([baseLine, boundary])
    const line = { ...boundary, description: maxText }
    expect(initial.lines).toStrictEqual([baseLine, line])
    expect(initial.totalAmountMinor).toBe(375)
    const next = await service.reviseQuote(owner, initial.id, [boundary, { ...baseLine, quantity: 2 }])
    expect(next.lines).toStrictEqual([line, { ...baseLine, quantity: 2 }])
    expect(next.totalAmountMinor).toBe(250)
    expect(next.version).toBe(2)
    expect(next.quoteNumber).toBe(initial.quoteNumber)
    expect(quoteActions()).toStrictEqual(['quote.created', 'quote.revised'])
  })

  it('preserves ordinary role checks, integer quantities, integer minor units and safe totals', async () => {
    const { draft, quoteActions } = await fixture()
    expect(await outcome(draft([baseLine], { ...owner, role: 'VIEWER' }))).toBe('forbidden')
    for (const change of [{ quantity: 0 }, { quantity: 1.5 }, { unitPriceMinor: -1 }, { unitPriceMinor: 1.5 }]) {
      expect(await outcome(draft([{ ...baseLine, ...change }]))).toBe('validation_failed')
    }
    const price = Math.floor(Number.MAX_SAFE_INTEGER / maxQuantity)
    const item = { ...sample, quantity: maxQuantity, unitPriceMinor: price }
    expect(await outcome(draft([{ ...item, unitPriceMinor: price + 1 }]))).toBe('invalid_input')
    expect(quoteActions()).toStrictEqual([])
    const valid = await draft([item])
    expect(valid.totalAmountMinor).toBe(Number(BigInt(maxQuantity) * BigInt(price)))
    expect(valid.quoteNumber).toBe('QT-2031-0001')
  })

  it.each(invalid)('late invalid line: $reason cannot consume a quote number or create success audit', async ({ line }) => {
    const { draft, quoteActions } = await fixture()
    const code = await outcome(draft([baseLine, line]))
    const actions = quoteActions()
    const retry = await draft([baseLine, boundary])
    expect({ code, actions, nextNumber: retry.quoteNumber }).toStrictEqual({ code: 'validation_failed', actions: [], nextNumber: 'QT-2031-0001' })
    expect(quoteActions()).toStrictEqual(['quote.created'])
  })

  it.each(invalid)('rejects $reason before superseding the draft; valid retry is revision two', async ({ line }) => {
    const { draft, service, store, quoteActions } = await fixture(true)
    const original = await draft([baseLine])
    const code = await outcome(service.reviseQuote(owner, original.id, [baseLine, line]))
    const current = store?.quotesById.get(original.id)
    expect({ code, actions: quoteActions(), unchanged: isDeepStrictEqual(current, original), versions: store?.quotesById.size }).toStrictEqual({
      code: 'validation_failed',
      actions: ['quote.created'],
      unchanged: true,
      versions: 1,
    })
    const retry = await service.reviseQuote(owner, original.id, [baseLine, boundary])
    expect(retry.quoteNumber).toBe(original.quoteNumber)
    expect(retry.version).toBe(2)
    expect(retry.status).toBe('DRAFT')
    expect(retry.totalAmountMinor).toBe(375)
    expect(store?.quotesById.get(original.id)?.status).toBe('SUPERSEDED')
    expect(store?.quotesById.size).toBe(2)
    expect(quoteActions()).toStrictEqual(['quote.created', 'quote.revised'])
  })
})
