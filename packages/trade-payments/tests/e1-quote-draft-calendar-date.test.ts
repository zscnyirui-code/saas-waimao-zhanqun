// Dot3 S2 · E1-01. Only local draft creation: valid calendar date in the submitted
// offset, then an instant strictly in the future. No approval, buyer path or external action.
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { createAdapterSuite } from '@platform/adapters'
import { AppError, type AuditEntry, type TenantContext } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createPayoutAndQuotesHandlers } from '../src/payout-and-quotes.ts'
import { createTradePaymentsStore } from '../src/store.ts'

const owner: TenantContext = {
  tenantId: 'e1010000-0000-4000-8000-000000000041',
  userId: 'synthetic-owner',
  membershipId: 'synthetic-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'Asia/Shanghai',
  requestId: 'calendar-draft',
  ip: '192.0.2.22',
  country: 'CN',
}
async function setup() {
  const signingSecret = randomBytes(32).toString('hex')
  const suite = createAdapterSuite({ profile: 'local', signingSecret })
  expect(suite.payment.sandbox).toBe(true)
  const audit: AuditEntry[] = []
  const store = createTradePaymentsStore({
    paymentAdapter: suite.payment,
    signingSecret,
    now: () => new Date('2031-01-31T23:30:00.500Z'),
    audit: {
      async record(entry) {
        audit.push(entry)
      },
    },
  })
  const service = createPayoutAndQuotesHandlers(store)
  const account = await service.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Synthetic vendor',
    maskedAccountDisplay: 'Local fixture',
    stepUpVerified: true,
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')
  const draft = (validUntilIso: string) =>
    service.createQuoteDraft(owner, {
      inquiryId: 'fixture-inquiry',
      currency: 'USD',
      incoterm: 'FOB',
      payoutAccountId: account.id,
      validUntilIso,
      lines: [{ sku: 'LAMP', description: 'Sample lamp', quantity: 2, unitPriceMinor: 175 }],
    })
  // Compare every stored draft, audit and counter, without printing generated links.
  const snapshot = () => structuredClone({ quotes: store.quotesById, sequence: store.quoteSequenceByTenantYear, audit })
  async function attempt(date: string) {
    const before = snapshot()
    const result = await draft(date).then(
      () => 'created',
      (cause: unknown) => {
        if (cause instanceof AppError) return cause.code
        throw cause
      },
    )
    return { result, unchanged: isDeepStrictEqual(snapshot(), before) }
  }
  return { draft, attempt, store, audit }
}

describe('E1: ordinary quote draft validity dates', () => {
  it.each([
    ['2031-02-29T12:00:00.000Z', '2031-02-28T12:00:00.000Z'],
    ['2031-02-29T00:30:00+08:00', '2031-02-28T00:30:00+08:00'],
    ['2031-04-31T23:30:00-07:00', '2031-04-30T23:30:00-07:00'],
  ])('rejects nonexistent %s without consuming a number or recording draft success; corrected date works', async (invalid, corrected) => {
    const { draft, attempt, store, audit } = await setup()
    const first = await draft('2031-02-15T12:00:00Z')
    expect(first.quoteNumber).toBe('QT-2031-0001')
    const observed = await attempt(invalid)
    const retry = await draft(corrected)
    expect({
      ...observed,
      nextNumber: retry.quoteNumber,
      rows: store.quotesById.size,
      created: audit.filter((e) => e.action === 'quote.created').length,
    }).toStrictEqual({
      result: 'validation_failed',
      unchanged: true,
      nextNumber: 'QT-2031-0002',
      rows: 2,
      created: 2,
    })
    expect(retry.validUntilIso).toBe(corrected)
    expect(retry.status).toBe('DRAFT')
  })

  it.each(['2032-02-29T00:30:00.123+08:00', '2032-02-29T23:30:00.007-07:00'])(
    'preserves the valid local leap day %s even though UTC falls on another day',
    async (date) => {
      const { draft, store } = await setup()
      const created = await draft(date)
      expect(created.validUntilIso).toBe(date)
      expect(store.quotesById.get(created.id)?.validUntilIso).toBe(date)
      expect(created.status).toBe('DRAFT')
      expect(created.approvedByUserId).toBeNull()
      expect(created.version).toBe(1)
      expect(created.totalAmountMinor).toBe(350)
    },
  )

  it('still compares actual instants across offset boundaries: past and equal fail, a millisecond ahead passes', async () => {
    const { attempt, draft } = await setup()
    for (const date of ['2031-01-30T11:00:00Z', '2031-02-01T07:30:00.499+08:00', '2031-02-01T07:30:00.500+08:00']) {
      expect(await attempt(date)).toStrictEqual({ result: 'validation_failed', unchanged: true })
    }
    const valid = '2031-02-01T07:30:00.501+08:00'
    const created = await draft(valid)
    expect(created.quoteNumber).toBe('QT-2031-0001')
    expect(created.validUntilIso).toBe(valid)
  })
})
