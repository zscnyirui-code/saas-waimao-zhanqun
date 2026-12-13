// Dot3 S2 · E1-01 / E1-04 / E1-09. In-memory merchant approval only.
// SENT below is a domain state, not evidence of delivery. No mail, buyer or payment flow.
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { createAdapterSuite } from '@platform/adapters'
import { AppError, type AuditEntry, type TenantContext } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createPayoutAndQuotesHandlers } from '../src/payout-and-quotes.ts'
import { createTradePaymentsStore } from '../src/store.ts'

const owner: TenantContext = {
  tenantId: 'e1040000-0000-4000-8000-000000000001',
  userId: 'fixture-owner',
  membershipId: 'fixture-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'Asia/Shanghai',
  requestId: 'local-draft',
  ip: '192.0.2.18',
  country: 'CN',
}
const approver: TenantContext = { ...owner, userId: 'fixture-admin', membershipId: 'fixture-approver', role: 'ADMIN', requestId: 'local-approval' }
const validUntilIso = '2031-03-01T08:00:00.500Z'
const deadline = Date.parse(validUntilIso)
async function pendingDraft() {
  let now = deadline - 60_000
  const signingSecret = randomBytes(32).toString('hex')
  const local = createAdapterSuite({ profile: 'local', signingSecret })
  expect(local.payment.sandbox).toBe(true)
  const audit: AuditEntry[] = []
  const store = createTradePaymentsStore({
    paymentAdapter: local.payment,
    signingSecret,
    now: () => new Date(now),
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
  const draft = await service.createQuoteDraft(owner, {
    inquiryId: 'fixture-inquiry',
    currency: 'USD',
    incoterm: 'FOB',
    payoutAccountId: account.id,
    validUntilIso,
    lines: [{ sku: 'SAMPLE', description: 'Sample lamp', quantity: 2, unitPriceMinor: 300 }],
  })
  const initial = structuredClone(store.quotesById.get(draft.id))
  expect(isDeepStrictEqual(store.quotesById.get(draft.id), initial)).toBe(true)
  expect(initial?.status).toBe('DRAFT')
  expect(initial?.approvedByUserId).toBeNull()
  expect(initial?.version).toBe(1)
  expect(initial?.validUntilIso).toBe(validUntilIso)
  const before = structuredClone(audit)
  const approveAt = (offsetMs: number) => {
    now = deadline + offsetMs
    return service.approveAndSendQuote(approver, draft.id)
  }
  const current = () => store.quotesById.get(draft.id)
  return { draft, initial, current, audit, before, approveAt, store }
}

describe('E1: deadline for manual approval of a tenant draft', () => {
  it('allows approval at T minus one millisecond with the approving member and exactly one quote.sent audit', async () => {
    const { draft, current, audit, before, approveAt } = await pendingDraft()
    const sent = await approveAt(-1)
    expect(sent.status).toBe('SENT')
    expect(sent.approvedByUserId).toBe(approver.userId)
    expect(sent.id).toBe(draft.id)
    expect(sent.version).toBe(draft.version)
    expect(current()?.status).toBe('SENT')
    expect(current()?.approvedByUserId).toBe(approver.userId)
    expect(audit.slice(before.length)).toMatchObject([
      {
        action: 'quote.sent',
        actor: { type: 'USER', id: approver.userId },
        tenantId: owner.tenantId,
        targetType: 'quote',
        targetId: draft.id,
        metadata: { quoteNumber: draft.quoteNumber, version: 1 },
      },
    ])
  })

  it.each([0, 1])('at T + %i ms both the first attempt and retry leave every draft field and audit untouched', async (offset) => {
    const { initial, current, audit, before, approveAt, store } = await pendingDraft()
    const check = async (time: number) => {
      const result = await approveAt(time).then(
        () => 'approved',
        (e: unknown) => {
          if (e instanceof AppError) return e.code
          throw e
        },
      )
      // Compare the complete stored record without printing generated link values in test reports.
      return {
        result,
        status: current()?.status,
        approvedBy: current()?.approvedByUserId,
        versions: store.quotesById.size,
        unchanged: isDeepStrictEqual(current(), initial),
        auditUnchanged: isDeepStrictEqual(audit, before),
      }
    }
    const rejected = { result: 'invalid_state', status: 'DRAFT', approvedBy: null, versions: 1, unchanged: true, auditUnchanged: true }
    expect([await check(offset), await check(offset + 1)]).toStrictEqual([rejected, rejected])
  })
})
