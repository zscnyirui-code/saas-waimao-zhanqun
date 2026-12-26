// 00-共用规范.md "钱包、充值与预算" for all six roles, on the real routes and migrations: owner and finance read and change,
// admin only reads, editor, sales and viewer get nothing. A second workspace never sees the first one's figures.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { GET as aiBudgets } from '@/app/api/merchant/ai/budgets/route'
import { PUT as aiRoutesSave } from '@/app/api/merchant/ai/routes/route'
import { POST as billingDisputePost } from '@/app/api/merchant/billing/disputes/route'
import { GET as merchantWallet } from '@/app/api/merchant/wallet/route'
import { GET as merchantUsage } from '@/app/api/merchant/wallet/usage/route'
import { GET as autoTopupGet, PUT as autoTopupPut } from '@/app/api/wallet/auto-topup/route'
import { GET as budgetGet, PUT as budgetPut } from '@/app/api/wallet/budget/route'
import { GET as budgetInvoiceGet } from '@/app/api/wallet/budget-invoice/route'
import { GET as budgetsGet, PUT as budgetsPut } from '@/app/api/wallet/budgets/route'
import { POST as disputePost } from '@/app/api/wallet/disputes/route'
import { GET as firstFundGet, POST as firstFundPost } from '@/app/api/wallet/first-fund/route'
import { POST as holdDecide } from '@/app/api/wallet/holds/[holdId]/decision/route'
import { GET as holdsGet } from '@/app/api/wallet/holds/route'
import { GET as invoiceGet } from '@/app/api/wallet/invoices/[invoiceId]/route'
import { PUT as profilePut } from '@/app/api/wallet/invoices/profile/route'
import { GET as invoicesGet, POST as invoicesPost } from '@/app/api/wallet/invoices/route'
import { GET as overrunGet, POST as overrunPost } from '@/app/api/wallet/overrun-grants/route'
import { GET as ratesGet } from '@/app/api/wallet/rates/route'
import { GET as refundDisputeGet } from '@/app/api/wallet/refund-dispute/route'
import { GET as refundsGet, POST as refundsPost } from '@/app/api/wallet/refunds/route'
import { POST as sandboxCharge } from '@/app/api/wallet/sandbox-charges/route'
import { POST as sandboxConfirm } from '@/app/api/wallet/sandbox-payments/[paymentId]/confirm/route'
import { GET as summaryGet } from '@/app/api/wallet/summary/route'
import { GET as topupGet } from '@/app/api/wallet/topups/[topupId]/route'
import { GET as topupsGet, POST as topupsPost } from '@/app/api/wallet/topups/route'
import { POST as slipPost } from '@/app/api/wallet/transfer-slips/route'
import { POST as transferPost } from '@/app/api/wallet/transfers/route'
import { POST as usageRowDispute } from '@/app/api/wallet/usage/[usageId]/disputes/route'
import { POST as usageCharge, GET as usageOverview } from '@/app/api/wallet/usage/charge/route'
import { isWalletHidden } from '@/server/wallet-access'

const ORIGIN = 'https://admin.neutral-host.test'
const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const
const READERS = ['OWNER', 'ADMIN', 'FINANCE']
type Session = { tenantId: string; userId: string }

describe('wallet access by role', () => {
  let tdb: TestDb
  const people = new Map<string, Session>()

  async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }
  const who = (key: string): Session => {
    const session = people.get(key)
    if (!session) throw new Error(key)
    return session
  }
  const as = (key: string) => mocks.session.mockResolvedValue(who(key))
  const get = (handler: (r: Request) => Promise<Response>, path: string) => handler(new Request(`${ORIGIN}${path}`))
  const send = (handler: (r: Request) => Promise<Response>, method: string, path: string, body: unknown) =>
    handler(new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  const reads = [
    ['/api/wallet/summary', summaryGet],
    ['/api/wallet/topups', topupsGet],
    ['/api/wallet/invoices', invoicesGet],
    ['/api/wallet/budget', budgetGet],
    ['/api/wallet/budgets', budgetsGet],
    ['/api/wallet/budget-invoice', budgetInvoiceGet],
    ['/api/wallet/refunds', refundsGet],
    ['/api/merchant/wallet', merchantWallet],
    ['/api/merchant/wallet/usage', merchantUsage],
    ['/api/wallet/usage/charge', usageOverview],
    ['/api/merchant/ai/budgets', aiBudgets],
  ] as const
  const writes = [
    ['top up', () => send(topupsPost, 'POST', '/api/wallet/topups', { method: 'online_qr', currency: 'USD', amountMinor: '1000' })],
    ['budget', () => send(budgetPut, 'PUT', '/api/wallet/budget', { monthlyCapMinor: '5000' })],
    [
      'tax profile',
      () => send(profilePut, 'PUT', '/api/wallet/invoices/profile', { legalName: 'X', taxId: 'T1', registeredAddress: 'A', billingEmail: 'a@b.test' }),
    ],
    ['refund', () => send(refundsPost, 'POST', '/api/wallet/refunds', { note: 'close' })],
    [
      'dispute',
      () =>
        send(disputePost, 'POST', '/api/wallet/disputes', {
          chargeRef: 'USG-00000000',
          amountMinor: 1,
          currency: 'USD',
          category: 'OTHER',
          detail: 'charged twice',
        }),
    ],
    [
      'usage row dispute',
      () =>
        send((r) => billingDisputePost(r), 'POST', '/api/merchant/billing/disputes', {
          usageRef: 'USG-00000000',
          reasonCode: 'DUPLICATE_DEDUCTION',
          detail: 'charged twice',
        }),
    ],
    [
      'invoice application',
      () => send(invoicesPost, 'POST', '/api/wallet/invoices', { invoiceTitle: 'Acme', taxId: 'T123456', amountRangeNote: 'all of May' }),
    ],
    ['AI budget cap', () => send(aiRoutesSave, 'PUT', '/api/merchant/ai/routes', { routes: [{ taskKey: 'weekly_report', monthlyCapFen: '700' }] })],
  ] as const
  const stored = () =>
    sql(`SELECT (SELECT count(*) FROM topup) AS topups, (SELECT count(*) FROM budget) AS budgets,
                (SELECT count(*) FROM invoice_profile) AS profiles, (SELECT count(*) FROM refund_request) AS refunds, (SELECT count(*) FROM ticket) AS tickets`)

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    vi.stubEnv('DATABASE_URL', 'postgres://unused')
    for (const slug of ['acme', 'other']) {
      const [t] = await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      for (const role of ROLES) {
        const [u] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role}@${slug}.test`])
        await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [t?.id, u?.id, role])
        people.set(`${slug}:${role}`, { tenantId: t?.id ?? '', userId: u?.id ?? '' })
      }
    }
    await sql("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [who('acme:OWNER').tenantId, who('acme:OWNER').userId])
    await sql(
      "INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, updated_by) VALUES ($1, 'USD', 'WEEKLY_REPORT', 'MONTHLY', 777770000, $2)",
      [who('acme:OWNER').tenantId, who('acme:OWNER').userId],
    )
  }, 90_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  it('reads: owner, admin and finance only; the navigation hides the wallet from the rest', async () => {
    for (const role of ROLES) {
      as(`acme:${role}`)
      for (const [path, handler] of reads) {
        expect((await get(handler, path)).status, `${role} ${path}`).toBe(READERS.includes(role) ? 200 : 403)
      }
      expect(await isWalletHidden(who(`acme:${role}`)), role).toBe(!READERS.includes(role))
    }
  })

  it('writes: admin, editor, sales and viewer are refused and nothing is stored', async () => {
    const before = await stored()
    for (const role of ['ADMIN', 'EDITOR', 'SALES', 'VIEWER']) {
      as(`acme:${role}`)
      for (const [name, write] of writes) expect((await write()).status, `${role} ${name}`).toBe(403)
    }
    expect(await stored()).toEqual(before)
    for (const role of ['OWNER', 'FINANCE']) {
      as(`acme:${role}`)
      for (const [name, write] of writes) {
        // AI caps are saved on the model preferences page, which only owners and admins write
        if (role === 'FINANCE' && name === 'AI budget cap') continue
        // A refund of an empty wallet may be refused for its amount, never for the role
        expect((await write()).status, `${role} ${name}`).not.toBe(403)
      }
    }
  })

  it('the remaining wallet routes are closed the same way', async () => {
    const id = '00000000-0000-4000-8000-000000000000'
    const params = <K extends string>(key: K) => ({ params: Promise.resolve({ [key]: id } as Record<K, string>) })
    const otherReads = [
      ['auto-topup', () => get(autoTopupGet, '/api/wallet/auto-topup')],
      ['first-fund', () => firstFundGet()],
      ['holds', () => get(holdsGet, '/api/wallet/holds')],
      ['overrun-grants', () => get(overrunGet, '/api/wallet/overrun-grants')],
      ['rates', () => get(ratesGet, '/api/wallet/rates')],
      ['refund-dispute', () => refundDisputeGet()],
      ['one top-up', () => get((r) => topupGet(r, params('topupId')), `/api/wallet/topups/${id}`)],
      ['one invoice', () => get((r) => invoiceGet(r, params('invoiceId')), `/api/wallet/invoices/${id}`)],
    ] as const
    const post = (handler: (r: Request) => Promise<Response>, path: string, body: unknown) => () => send(handler, 'POST', path, body)
    const otherWrites = [
      [
        'auto-topup',
        () => send(autoTopupPut, 'PUT', '/api/wallet/auto-topup', { enabled: false, triggerBelowMinor: 0, rechargeAmountMinor: 0, monthlyAutoCapMinor: 0 }),
      ],
      ['category budgets', () => send(budgetsPut, 'PUT', '/api/wallet/budgets', { monthlyTotalCents: 100, categories: {} })],
      ['currency lock', post(firstFundPost, '/api/wallet/first-fund', { currency: 'USD' })],
      ['hold decision', post((r) => holdDecide(r, params('holdId')), `/api/wallet/holds/${id}/decision`, { decision: 'stop' })],
      ['overrun grant', post(overrunPost, '/api/wallet/overrun-grants', { overrunLimitMinor: 100, reason: 'launch week' })],
      ['test charge', post(sandboxCharge, '/api/wallet/sandbox-charges', { requestId: id })],
      [
        'test payment',
        post((r) => sandboxConfirm(r, { params: Promise.resolve({ paymentId: `sbx_${'0'.repeat(32)}` }) }), '/api/wallet/sandbox-payments/x/confirm', {}),
      ],
      ['bank transfer', post(transferPost, '/api/wallet/transfers', { currency: 'USD', amountMinor: 100, remittanceRef: 'REF-1' })],
      ['transfer slip', post(slipPost, '/api/wallet/transfer-slips', { currency: 'USD', amountMinor: 100, slipReferenceNo: 'REF-1' })],
      ['one usage dispute', post((r) => usageRowDispute(r, params('usageId')), `/api/wallet/usage/${id}/disputes`, { reason: 'charged twice for it' })],
    ] as const
    const before = await stored()
    for (const role of ['EDITOR', 'SALES', 'VIEWER']) {
      as(`acme:${role}`)
      for (const [name, read] of otherReads) expect((await read()).status, `${role} ${name}`).toBe(403)
    }
    for (const role of ['ADMIN', 'EDITOR', 'SALES', 'VIEWER']) {
      as(`acme:${role}`)
      for (const [name, write] of otherWrites) expect((await write()).status, `${role} ${name}`).toBe(403)
    }
    expect(await stored()).toEqual(before)
  })

  it('metered work: a salesperson or editor is still charged and served, and is told no figure', async () => {
    const [staff] = await sql<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff') RETURNING id")
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [staff?.id])
    const charge = () =>
      send(usageCharge, 'POST', '/api/wallet/usage/charge', {
        taskKey: 'social.aggregator_publish',
        idempotencyKey: `role-${Math.random().toString(36).slice(2)}`,
      })
    for (const role of ['SALES', 'EDITOR']) {
      as(`acme:${role}`)
      const body = await (await charge()).text()
      // No price is published in this database: a role refusal would be `forbidden`
      expect(body, role).toContain('price_list_unavailable')
      expect(body, role).not.toMatch(/Micros|currency/)
    }
    as('acme:VIEWER')
    expect((await charge()).status).toBe(403)
  })

  it('a second workspace reads none of the first one’s figures', async () => {
    for (const role of ['OWNER', 'ADMIN', 'FINANCE']) {
      as(`other:${role}`)
      for (const [path, handler] of reads) {
        expect(await (await get(handler, path)).text(), `${role} ${path}`).not.toMatch(/77777/)
      }
    }
  })
})
