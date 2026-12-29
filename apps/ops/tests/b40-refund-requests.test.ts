// Staff see and decide merchants' wallet refund requests: roles, tenants, one booking, never more than the unused paid balance (real migrations).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as DECIDE } from '../src/app/api/ops/wallet-metering/refunds/[refundRef]/decide/route'
import { POST as PAID } from '../src/app/api/ops/wallet-metering/refunds/[refundRef]/paid/route'
import { GET } from '../src/app/api/ops/wallet-metering/refunds/route'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const FINANCE = '0f500000-0000-4000-8000-000000000001'
const OPERATIONS = '0f500000-0000-4000-8000-000000000002'
const OWNER_A = '0f500000-0000-4000-8000-0000000000a1'
const OWNER_B = '0f500000-0000-4000-8000-0000000000b1'
const TENANT_A = '0f500000-0000-4000-8000-0000000000aa'
const TENANT_B = '0f500000-0000-4000-8000-0000000000bb'
const ORIGIN = 'http://ops.test'

let tdb: TestDb
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role']) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}

interface Item {
  refundRef: string
  tenantId: string
  status: string
  requestedMicros: string
  refundableMicros: string | null
  reason: string | null
  requestedBy: string | null
  decisionNote: string | null
  payoutMinor: string | null
  reference: string | null
  topups: { topupRef: string; feeMinor: string }[]
}
const list = async () => (await (await GET()).json()) as { canWrite: boolean; requests: Item[] }

async function post(route: typeof DECIDE, refundRef: string, body: Record<string, unknown>) {
  const response = await route(
    new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ refundRef }) },
  )
  return { status: response.status, body: (await response.json()) as { deduplicated?: boolean; detailCode?: string } }
}

async function merchant<T>(tenantId: string, userId: string, sql: string) {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_user')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenantId, userId])
    return (await tx.query<T>(sql)).rows
  })
}
const ledger = () => merchant(TENANT_A, OWNER_A, `SELECT amount_micros::text AS amount FROM wallet_ledger WHERE kind = 'REFUND'`)
const request = (tenantId: string, userId: string, micros: number, reason: string) =>
  merchant(
    tenantId,
    userId,
    `INSERT INTO refund_request (tenant_id, currency, requested_micros, reason, requested_by) VALUES ('${tenantId}', 'USD', ${micros}, '${reason}', '${userId}') RETURNING id`,
  )

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'refund-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE'), ($2, 'refund-b', 'B Co', 'B Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1, '1@staff.test', 'fin'), ($2, '2@staff.test', 'ops'), ($3, 'a@shop.test', 'Aisha'), ($4, 'b@shop.test', 'b')`,
      [FINANCE, OPERATIONS, OWNER_A, OWNER_B],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'FINANCE_OPS'), ($2, 'OPERATIONS')`, [FINANCE, OPERATIONS])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($3, $4, 'OWNER', 'ACTIVE')`, [
      TENANT_A,
      OWNER_A,
      TENANT_B,
      OWNER_B,
    ])
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD'), ($2, 'USD')`, [TENANT_A, TENANT_B])
    await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [FINANCE])
    // 100.00 paid by bank transfer, 20.00 compensation
    await tx.query(`INSERT INTO topup (tenant_id, currency, method, amount_minor, fee_minor) VALUES ($1, 'USD', 'MANUAL', 10000, 150)`, [TENANT_A])
    await tx.query(`UPDATE topup SET status = 'CREDITED', bank_reference = 'IN-1', credited_by = $1`, [FINANCE])
    await tx.query(
      `INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1, 'USD', 20000000, 'goodwill', $2, 'b40-grant')`,
      [TENANT_A, FINANCE],
    )
  })
  await request(TENANT_A, OWNER_A, 100_000_000, 'closing the project')
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('ops wallet refund requests', () => {
  it('lists the request, lets only finance decide, books once, and records the transfer', async () => {
    await as(OPERATIONS, 'OPERATIONS')
    const seen = await list()
    expect(seen.canWrite).toBe(false)
    expect(seen.requests).toMatchObject([
      { tenantId: TENANT_A, status: 'REQUESTED', requestedMicros: '100000000', reason: 'closing the project', requestedBy: 'Aisha', topups: [] },
    ])
    const ref = seen.requests[0]?.refundRef ?? ''
    const approve = {
      tenantId: TENANT_A,
      decision: 'APPROVE',
      reason: 'checked the statement',
      amountMinor: '10000',
      feeMinor: '150',
      route: 'ORIGINAL_BANK_ACCOUNT',
    }
    expect((await post(DECIDE, ref, approve)).status).toBe(403)

    await as(FINANCE, 'FINANCE_OPS')
    const mine = await list()
    expect(mine.canWrite).toBe(true)
    // the 20.00 compensation is not part of what can be paid back
    expect(mine.requests[0]?.refundableMicros).toBe('100000000')
    const topupRef = mine.requests[0]?.topups[0]?.topupRef ?? ''
    const body = { ...approve, topupRef }
    expect((await post(DECIDE, ref, { ...body, tenantId: TENANT_B })).status).toBe(404)
    expect((await post(DECIDE, ref, { ...body, amountMinor: '10001' })).body.detailCode).toBe('OVER_REQUESTED')
    expect((await post(DECIDE, ref, { ...body, feeMinor: '151' })).body.detailCode).toBe('FEE_OVER_TOPUP_FEE')
    expect((await post(DECIDE, ref, { ...body, route: 'ORIGINAL_PAYMENT' })).body.detailCode).toBe('ROUTE_NEEDS_ONLINE_TOPUP')
    // not yet decided: nothing to record as sent
    expect((await post(PAID, ref, { tenantId: TENANT_A, reference: 'OUT-1', reason: 'sent today' })).status).toBe(409)
    expect(await ledger()).toEqual([])

    expect((await post(DECIDE, ref, body)).body).toEqual({ status: 'APPROVED', deduplicated: false })
    expect((await post(DECIDE, ref, body)).body.deduplicated).toBe(true)
    expect((await post(DECIDE, ref, { ...body, decision: 'REFUSE', merchantNote: 'changed our mind' })).status).toBe(409)
    expect(await ledger()).toEqual([{ amount: '-100000000' }])
    expect((await list()).requests[0]).toMatchObject({ status: 'APPROVED', payoutMinor: '9850' })

    expect((await post(PAID, ref, { tenantId: TENANT_A, reference: '', reason: 'sent today' })).status).toBe(400)
    await as(OPERATIONS, 'OPERATIONS')
    expect((await post(PAID, ref, { tenantId: TENANT_A, reference: 'OUT-1', reason: 'sent today' })).status).toBe(403)
    await as(FINANCE, 'FINANCE_OPS')
    expect((await post(PAID, ref, { tenantId: TENANT_A, reference: 'OUT-1', reason: 'sent today' })).status).toBe(200)
    expect((await post(PAID, ref, { tenantId: TENANT_A, reference: 'OUT-1', reason: 'sent today' })).body.deduplicated).toBe(true)
    expect((await post(PAID, ref, { tenantId: TENANT_A, reference: 'OUT-2', reason: 'sent today' })).status).toBe(409)
    expect((await list()).requests[0]).toMatchObject({ status: 'PAID', reference: 'OUT-1' })
    expect(await ledger()).toHaveLength(1)
    expect(await merchant(TENANT_A, OWNER_A, 'SELECT status, bank_reference FROM refund_request')).toEqual([{ status: 'PAID', bank_reference: 'OUT-1' }])

    const notices = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query(`SELECT user_id::text, payload->>'result' AS result FROM notification WHERE event_type = 'refund_request.decided'`)).rows
    })
    expect(notices).toEqual([{ user_id: OWNER_A, result: 'APPROVED' }])
  })

  it('refuses compensation money, and a refusal needs words for the merchant and books nothing', async () => {
    // 20.00 is left in the wallet, all of it compensation
    await request(TENANT_A, OWNER_A, 20_000_000, 'the rest too')
    await as(FINANCE, 'FINANCE_OPS')
    const item = (await list()).requests.find((r) => r.status === 'REQUESTED')
    expect(item?.refundableMicros).toBe('0')
    const ref = item?.refundRef ?? ''
    const approve = {
      tenantId: TENANT_A,
      decision: 'APPROVE',
      reason: 'checked the statement',
      amountMinor: '2000',
      feeMinor: '0',
      route: 'ORIGINAL_BANK_ACCOUNT',
    }
    expect((await post(DECIDE, ref, approve)).body.detailCode).toBe('OVER_REFUNDABLE')
    const refuse = { tenantId: TENANT_A, decision: 'REFUSE', reason: 'internal: compensation only' }
    expect((await post(DECIDE, ref, { ...refuse, merchantNote: '' })).status).toBe(400)
    expect((await post(DECIDE, ref, { ...refuse, merchantNote: 'What is left is compensation credit.' })).status).toBe(200)
    expect(await ledger()).toHaveLength(1)
    expect(await merchant(TENANT_A, OWNER_A, `SELECT decision_note FROM refund_request WHERE status = 'REJECTED'`)).toEqual([
      { decision_note: 'What is left is compensation credit.' },
    ])
    expect(await merchant(TENANT_B, OWNER_B, 'SELECT id FROM refund_request')).toEqual([])
  })
})
