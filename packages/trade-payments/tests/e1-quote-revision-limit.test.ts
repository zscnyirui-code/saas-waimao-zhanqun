// E1-07 / E1-09: 0610 bounds the revision number (1..999), not the line quantity.
// Only synthetic, unsent local drafts. No buyer access, approval, delivery or payment.
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { createAdapterSuite } from '@platform/adapters'
import { AppError, type AuditEntry, type TenantContext } from '@platform/core'
import { expect, it } from 'vitest'
import type { QuoteLineItem, QuoteVersionRecord } from '../src/index.ts'
import { createPayoutAndQuotesHandlers } from '../src/payout-and-quotes.ts'
import { createTradePaymentsStore } from '../src/store.ts'

const owner: TenantContext = {
  tenantId: 'e1070901-0000-4000-8000-000000000001',
  userId: 'fixture-owner',
  membershipId: 'fixture-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'Asia/Shanghai',
  requestId: 'local-revision-limit',
  ip: '192.0.2.21',
  country: 'CN',
}
const line = (quantity: number): QuoteLineItem => ({ sku: 'A', description: 'Synthetic sample', quantity, unitPriceMinor: 125 })

// Never print draft tokens, even when an out-of-range revision is unexpectedly accepted.
async function outcome(request: Promise<QuoteVersionRecord>) {
  try {
    const result = await request
    return `accepted:v${result.version}`
  } catch (error) {
    if (error instanceof AppError) return error.code
    throw error
  }
}

async function fixture() {
  const signingSecret = randomBytes(32).toString('hex')
  const suite = createAdapterSuite({ profile: 'local', signingSecret })
  expect(suite.payment.sandbox).toBe(true)
  const audit: AuditEntry[] = []
  const store = createTradePaymentsStore({
    paymentAdapter: suite.payment,
    signingSecret,
    now: () => new Date('2031-01-01T09:00:00Z'),
    audit: {
      async record(entry) {
        audit.push(entry)
      },
    },
  })
  // The same command handlers used by the service. The store is inspected only, never seeded by hand.
  const service = createPayoutAndQuotesHandlers(store)
  const account = await service.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Synthetic vendor',
    maskedAccountDisplay: 'Local fixture',
    stepUpVerified: true,
    ownerConsented: true,
  })
  const first = await service.createQuoteDraft(owner, {
    inquiryId: 'synthetic-inquiry',
    currency: 'USD',
    incoterm: 'FOB',
    lines: [line(1)],
    payoutAccountId: account.id,
    validUntilIso: '2031-01-10T09:00:00Z',
  })
  let previous = first
  for (let n = 2; n <= 998; n++) previous = await service.reviseQuote(owner, previous.id, [line(n)])
  const latest = await service.reviseQuote(owner, previous.id, [line(999)])
  const quoteEvents = () => audit.filter((e) => e.targetType === 'quote')
  const snapshot = () => ({ quotes: store.quotesById, sequence: store.quoteSequenceByTenantYear, audit })
  return { service, store, first, previous, latest, quoteEvents, snapshot }
}

it('control: all 998 revisions through v999 succeed on one quote number, superseding only the older drafts', async () => {
  const { first, previous, latest, store, quoteEvents } = await fixture()
  expect([first.version, previous.version, latest.version]).toStrictEqual([1, 998, 999])
  expect(previous.quoteNumber).toBe(first.quoteNumber)
  expect(latest.quoteNumber).toBe(first.quoteNumber)
  expect(latest.id).not.toBe(previous.id)
  expect(latest.status).toBe('DRAFT')
  expect(latest.approvedByUserId).toBeNull()
  expect(latest.lines).toStrictEqual([line(999)])
  expect(latest.totalAmountMinor).toBe(124875)
  expect(store.quotesById.get(previous.id)?.totalAmountMinor).toBe(124750)
  expect(store.quotesById.get(previous.id)?.status).toBe('SUPERSEDED')
  const versions = Array.from(store.quotesById.values())
  expect(versions).toHaveLength(999)
  expect(versions.every((q) => q.quoteNumber === first.quoteNumber && q.status === (q.id === latest.id ? 'DRAFT' : 'SUPERSEDED'))).toBe(true)
  const events = quoteEvents()
  expect(events).toHaveLength(999)
  expect(events.filter((e) => e.action === 'quote.revised')).toHaveLength(998)
  expect(events.at(-1)).toMatchObject({
    action: 'quote.revised',
    targetId: latest.id,
    metadata: { previousQuoteId: previous.id, previousVersion: 998, version: 999, totalAmountMinor: 124875 },
  })
})

it('preserves permission, tenant, state and line validation precedence at the limit with no write', async () => {
  const { service, previous, latest, snapshot } = await fixture()
  const before = structuredClone(snapshot())
  const other = { ...owner, tenantId: 'e1070901-0000-4000-8000-000000000002' }
  expect(await outcome(service.reviseQuote({ ...owner, role: 'VIEWER' }, latest.id, [line(1000)]))).toBe('forbidden')
  expect(await outcome(service.reviseQuote(other, latest.id, [line(1000)]))).toBe('not_found')
  expect(await outcome(service.reviseQuote(owner, previous.id, []))).toBe('invalid_state')
  expect(await outcome(service.reviseQuote(owner, latest.id, []))).toBe('validation_failed')
  expect(await outcome(service.reviseQuote(owner, latest.id, [line(0)]))).toBe('validation_failed')
  expect(await outcome(service.reviseQuote(owner, latest.id, [{ ...line(2), unitPriceMinor: Number.MAX_SAFE_INTEGER }]))).toBe('invalid_input')
  expect(isDeepStrictEqual(snapshot(), before)).toBe(true)
})

it('rejects a valid revision beyond v999 and its retry before changing the last draft, count, sequence or audit', async () => {
  const { service, store, latest, quoteEvents, snapshot } = await fixture()
  const before = structuredClone(snapshot())
  const attempts = []
  for (let i = 0; i < 2; i++) {
    const result = await outcome(service.reviseQuote(owner, latest.id, [line(1000)]))
    const current = store.quotesById.get(latest.id)
    attempts.push({
      result,
      versions: store.quotesById.size,
      status: current?.status,
      total: current?.totalAmountMinor,
      events: quoteEvents().length,
      unchanged: isDeepStrictEqual(snapshot(), before),
    })
  }
  const rejected = { result: 'invalid_state', versions: 999, status: 'DRAFT', total: 124875, events: 999, unchanged: true }
  expect(attempts).toStrictEqual([rejected, rejected])
})
