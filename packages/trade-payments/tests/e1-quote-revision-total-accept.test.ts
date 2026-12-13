// E1-01/04/06/07: an invalid aggregate must not revoke a buyer's approved version.
// Local domain service only: approval records a status and audit, not an external send or payment.
import { randomBytes } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import { AppError, type AuditEntry, type TenantContext } from '@platform/core'
import { expect, it } from 'vitest'
import { createTradePaymentsService, type QuoteLineItem, type QuoteVersionRecord } from '../src/index.ts'

const owner: TenantContext = {
  tenantId: 'e1070000-0000-4000-8000-000000000001',
  userId: 'fixture-owner',
  membershipId: 'fixture-owner-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'Asia/Shanghai',
  requestId: 'local-quote-revision',
  ip: '192.0.2.19',
  country: 'CN',
}
const admin: TenantContext = { ...owner, userId: 'fixture-admin', membershipId: 'fixture-admin-member', role: 'ADMIN' }

// Exclude both signed links even in a failed assertion.
function snapshot(q: QuoteVersionRecord) {
  const { id, quoteNumber, version, status, approvedByUserId, currency, totalAmountMinor, payoutAccountId, lines } = q
  return { id, quoteNumber, version, status, approvedByUserId, currency, totalAmountMinor, payoutAccountId, lines: lines.map((line) => ({ ...line })) }
}

async function outcome(operation: () => unknown) {
  try {
    await operation()
    return 'accepted'
  } catch (error) {
    if (error instanceof AppError) return error.code
    throw error
  }
}

const subtotal = (line: QuoteLineItem) => BigInt(line.quantity) * BigInt(line.unitPriceMinor)

it.each(['SENT', 'VIEWED'])('keeps %s v1 on aggregate overflow, then requires fresh approval at the exact safe total', async (initialStatus) => {
  const signingSecret = randomBytes(32).toString('hex')
  const suite = createAdapterSuite({ profile: 'local', signingSecret })
  expect(suite.payment.sandbox).toBe(true)
  const events: AuditEntry[] = []
  const service = createTradePaymentsService({
    paymentAdapter: suite.payment,
    signingSecret,
    now: () => new Date('2031-02-01T12:00:00Z'),
    audit: {
      async record(entry) {
        if (entry.targetType === 'quote') events.push(entry)
      },
    },
  })
  const account = await service.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Fixture seller',
    maskedAccountDisplay: 'Local only',
    ownerConsented: true,
    stepUpVerified: true,
  })
  const original = { sku: 'A', description: 'Sample', quantity: 3, unitPriceMinor: 125, sourceFactId: 'fixture-fact' }
  const draft = await service.createQuoteDraft(owner, {
    inquiryId: 'fixture-inquiry',
    currency: 'USD',
    incoterm: 'FOB',
    lines: [original],
    payoutAccountId: account.id,
    validUntilIso: '2031-02-08T12:00:00Z',
  })
  const sent = await service.approveAndSendQuote(owner, draft.id)
  const readV1 = () => service.viewQuoteByBuyerToken(sent.buyerViewToken)
  const before = snapshot(initialStatus === 'VIEWED' ? readV1() : sent)
  expect(before).toMatchObject({ status: initialStatus, version: 1, approvedByUserId: owner.userId, totalAmountMinor: 375, lines: [original] })
  const actions = () => events.map((e) => e.action)
  const prior = actions()

  const bulk = { sku: 'B', description: 'Bulk', quantity: 90_071_992, unitPriceMinor: 100_000_000 }
  const extra = { sku: 'C', description: 'Shipping', quantity: 1, unitPriceMinor: 54_740_992 }
  const limit = BigInt(Number.MAX_SAFE_INTEGER)
  expect(subtotal(bulk)).toBeLessThan(limit)
  expect(subtotal(extra)).toBeLessThan(limit)
  expect(subtotal(bulk) + subtotal(extra)).toBe(limit + 1n)
  expect(await outcome(() => service.reviseQuote(owner, sent.id, [bulk, extra]))).toBe('invalid_input')
  expect(actions()).toStrictEqual(prior)
  expect(snapshot(readV1())).toStrictEqual({ ...before, status: 'VIEWED' })
  expect(actions()).toStrictEqual(['quote.created', 'quote.sent', 'quote.viewed'])

  const corrected = { ...extra, unitPriceMinor: extra.unitPriceMinor - 1 }
  const expectedLines = [{ ...bulk }, { ...corrected }]
  const next = await service.reviseQuote(owner, sent.id, [bulk, corrected])
  expect(next.id).not.toBe(sent.id)
  const expected = {
    ...before,
    id: next.id,
    version: 2,
    status: 'DRAFT',
    approvedByUserId: null,
    lines: expectedLines,
    totalAmountMinor: Number.MAX_SAFE_INTEGER,
  }
  expect(snapshot(next)).toStrictEqual(expected)
  expect(await outcome(readV1)).toBe('invalid_state')
  expect(await outcome(() => service.viewQuoteByBuyerToken(next.buyerViewToken))).toBe('invalid_state')

  // Later edits to the merchant's working copy cannot alter the version awaiting approval.
  corrected.unitPriceMinor = 0
  const approved = await service.approveAndSendQuote(admin, next.id)
  expect(snapshot(approved)).toStrictEqual({ ...expected, status: 'SENT', approvedByUserId: admin.userId })
  const buyer = service.viewQuoteByBuyerToken(approved.buyerViewToken)
  expect(snapshot(buyer)).toStrictEqual({ ...expected, status: 'VIEWED', approvedByUserId: admin.userId })
  expect(buyer.lines.map(subtotal)).toStrictEqual([9_007_199_200_000_000n, 54_740_991n])
  expect(buyer.lines.reduce((sum, line) => sum + subtotal(line), 0n)).toBe(BigInt(buyer.totalAmountMinor))
  expect(await outcome(readV1)).toBe('invalid_state')
  expect(actions()).toStrictEqual(['quote.created', 'quote.sent', 'quote.viewed', 'quote.revised', 'quote.sent', 'quote.viewed'])
  expect(events.filter((e) => e.action === 'quote.sent').map((e) => [e.targetId, e.actor.id])).toStrictEqual([
    [sent.id, owner.userId],
    [next.id, admin.userId],
  ])
})
