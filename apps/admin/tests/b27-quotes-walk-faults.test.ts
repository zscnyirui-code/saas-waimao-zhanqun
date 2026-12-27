// Batch 27, quotes and payments: faults found in the browser walk. Real routes, real migrations; only the session is injected.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({ sessionRef: { current: null as AdminSession | null }, getDbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/quotes' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('@/app/quotes/dispute-evidence', () => ({ DisputeEvidence: () => null }))

import { GET as readQuote } from '../src/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendQuote } from '../src/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote, GET as listQuotes } from '../src/app/api/merchant/quotes/route'
import { POST as submitSlip } from '../src/app/api/payment-requests/[requestId]/bank-slips/route'
import { POST as markOffline } from '../src/app/api/payment-requests/[requestId]/mark-offline/route'
import { GET as readRequest } from '../src/app/api/payment-requests/[requestId]/route'
import { POST as createRequest, GET as listRequests } from '../src/app/api/payment-requests/route'
import QuotesPage from '../src/app/quotes/page'

const uid = (n: number) => `27c00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(2) }
const VIEWER = { tenantId: uid(1), userId: uid(5) }
const B = { tenantId: uid(3), userId: uid(4) }
const ORIGIN = 'https://admin.example.test'
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const get = (path: string) => new Request(`${ORIGIN}${path}`)

type Summary = { id: string; totalMinor: string; paidMinor?: string; payoutAccountId?: string | null }
type Request_ = { id: string; status: string; slipWaiting?: boolean }
type Snapshot = {
  quotes: Summary[]
  paymentRequests: Request_[]
  paymentStatusCounts: Record<string, number>
  pendingPaymentTotal: number
}

describe('batch 27 quotes and payments', () => {
  let fx: TestDb
  let oldQuote = ''
  let newQuote = ''
  let requestId = ''
  const account = uid(11)

  const as = <T>(who: AdminSession, run: () => Promise<T>) => {
    sessionRef.current = who
    return run()
  }
  const snapshot = async (who: AdminSession) => (await (await as(who, () => listQuotes(get('/api/merchant/quotes')))).json()) as Snapshot
  const requests = async (who: AdminSession, status: string) =>
    ((await (await as(who, () => listRequests(get(`/api/payment-requests?status=${status}`)))).json()) as Snapshot).paymentRequests
  const rows = async (sql: string, params: unknown[]) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<Record<string, unknown>>(sql, params)).rows
    })

  async function sendNewQuote() {
    const created = await createQuote(
      post('/api/merchant/quotes', {
        kind: 'QUOTE',
        currency: 'USD',
        lines: [{ kind: 'ITEM', description: 'Linear 60W', quantity: '500', unit: 'pcs', unitPriceMinor: '1850' }],
      }),
    )
    const quoteId = ((await created.json()) as { quote: { id: string } }).quote.id
    const res = await sendQuote(post(`/api/merchant/quotes/${quoteId}/send`, {}), { params: Promise.resolve({ quoteId }) })
    expect(res.status).toBe(200)
    return quoteId
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = 'postgres://test'
    fx = await createTestDb({ files: loadMigrations() })
    getDbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'admin'))
    for (const [who, slug] of [
      [A, 'walk-co'],
      [B, 'other-co'],
    ] as const) {
      await fx.admin.exec(`
        SET ROLE app_platform;
        INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
          VALUES ('${who.tenantId}', '${slug}', 'Walk Co Ltd.', '走查公司', 'MY', 'lighting', '1.0', 'ACTIVE');
        INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${who.userId}', 'owner@${slug}.invalid', 'Owner', now());
        INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${who.tenantId}', '${who.userId}', 'OWNER', 'ACTIVE');
        RESET ROLE;`)
    }
    await fx.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${VIEWER.userId}', 'viewer@walk-co.invalid', 'Viewer', now());
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenantId}', '${VIEWER.userId}', 'VIEWER', 'ACTIVE');
      RESET ROLE;`)

    sessionRef.current = A
    oldQuote = await sendNewQuote() // sent while no bank account was active
    // An account past its 24 h cooling-off (aged with the guard off; a test cannot wait).
    await fx.admin.exec(`
      SET ROLE app_user; SET app.tenant_id = '${A.tenantId}'; SET app.user_id = '${A.userId}';
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${account}', '${A.tenantId}', 'Walk Co Ltd.', 'Walk Bank', 'MY', 'USD', '4567', decode(repeat('b2', 40), 'hex'), sha256('${account}'::bytea), '${A.userId}', now(), now());
      RESET ROLE; RESET app.tenant_id; RESET app.user_id;
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
        activated_at = now() - interval '1 hour', activated_by = '${A.userId}' WHERE id = '${account}';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;`)
    newQuote = await sendNewQuote()

    const res = await createRequest(
      post('/api/payment-requests', {
        quoteId: newQuote,
        method: 'BANK_TRANSFER',
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        idempotencyKey: 'b27-deposit-request',
        planMilestones: [
          { seq: 1, kind: 'DEPOSIT', label: '30% deposit', amountMinor: '277500' },
          { seq: 2, kind: 'BALANCE', label: '70% balance', amountMinor: '647500' },
        ],
      }),
    )
    const body = (await res.json()) as { paymentRequest: { id: string } }
    expect(res.status).toBeLessThan(300)
    requestId = body.paymentRequest.id
  }, 180_000)

  afterAll(async () => {
    delete process.env.DATABASE_URL
    await fx?.close()
  })

  it('1: a VIEWER is told access is restricted on /quotes, not that there are no quotes', async () => {
    const html = async (who: AdminSession) => {
      sessionRef.current = who
      return renderToStaticMarkup((await QuotesPage({})) as never)
    }
    expect((await as(VIEWER, () => listQuotes(get('/api/merchant/quotes')))).status).toBe(403)
    const refused = await html(VIEWER)
    expect(refused).toContain('Access restricted')
    expect(refused).not.toContain('desktop-section')
    expect(await html(A)).not.toContain('Access restricted')
    const one = (who: AdminSession) => as(who, () => readQuote(get(`/api/merchant/quotes/${newQuote}`), { params: Promise.resolve({ quoteId: newQuote }) }))
    expect((await one(VIEWER)).status).toBe(403)
    expect((await one(B)).status).toBe(404)
    sessionRef.current = A
  })

  it('2: the list says which bank account each quote carries', async () => {
    const byId = new Map((await snapshot(A)).quotes.map((q) => [q.id, q]))
    expect(byId.get(oldQuote)?.payoutAccountId).toBeNull()
    expect(byId.get(newQuote)?.payoutAccountId).toBe(account)
  })

  it('3: a transfer proof waiting for review moves the request out of Pending', async () => {
    const res = await submitSlip(post(`/api/payment-requests/${requestId}/bank-slips`, { amountMinor: '277500', currency: 'USD', payerReference: 'WIRE-1' }), {
      params: Promise.resolve({ requestId }),
    })
    expect(res.status).toBeLessThan(300)
    expect(await rows('SELECT status FROM bank_transfer_claim WHERE payment_request_id = $1', [requestId])).toEqual([{ status: 'SUBMITTED' }])
    // The stored payment status does not change; only the list shows the waiting proof
    expect(await rows('SELECT status FROM payment_request WHERE id = $1', [requestId])).toEqual([{ status: 'PENDING' }])

    const shown = await snapshot(A)
    expect(shown.paymentRequests[0]).toMatchObject({ id: requestId, status: 'PENDING', slipWaiting: true })
    expect(shown.paymentStatusCounts).toEqual({ PROCESSING: 1 })
    expect(shown.pendingPaymentTotal).toBe(0)
    expect((await requests(A, 'PROCESSING')).map((r) => r.id)).toEqual([requestId])
    expect(await requests(A, 'PENDING')).toEqual([])

    // What the payment's own page reads; second workspace and VIEWER as controls
    const detail = (who: AdminSession) => as(who, () => readRequest(get(`/api/payment-requests/${requestId}`), { params: Promise.resolve({ requestId }) }))
    expect(await (await detail(A)).json()).toMatchObject({ paymentRequest: { status: 'PENDING' }, reconciliation: { submittedSlipCount: 1 } })
    expect((await detail(B)).status).toBe(404)
    expect((await detail(VIEWER)).status).toBe(403)

    const other = await snapshot(B)
    expect([other.quotes, other.paymentRequests, other.paymentStatusCounts]).toEqual([[], [], {}])
    expect((await as(VIEWER, () => listRequests(get('/api/payment-requests')))).status).toBe(403)
    sessionRef.current = A
  })

  it('4: the list carries how much of the quote has arrived', async () => {
    const res = await markOffline(
      post(`/api/payment-requests/${requestId}/mark-offline`, {
        receivedAmountMinor: '277500',
        currency: 'USD',
        bankReference: 'BANK-0001',
        note: 'Deposit seen on the statement',
        confirmDuplicate: true,
      }),
      { params: Promise.resolve({ requestId }) },
    )
    expect(res.status).toBe(200)
    expect(await rows('SELECT status, amount_minor::text AS amount FROM payment_request WHERE id = $1', [requestId])).toEqual([
      { status: 'SUCCEEDED', amount: '277500' },
    ])
    const byId = new Map((await snapshot(A)).quotes.map((q) => [q.id, q]))
    expect(byId.get(newQuote)).toMatchObject({ totalMinor: '925000', paidMinor: '277500' })
    expect(byId.get(oldQuote)?.paidMinor).toBeUndefined()
  })
})
