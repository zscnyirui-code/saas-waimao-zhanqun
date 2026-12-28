// Ops refusing a waiting bank transfer: no money moves, it can never be confirmed, the merchant reads only the note (real migrations).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/confirm/route'
import { POST as REFUSE } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/refuse/route'
import { GET } from '../src/app/api/ops/wallet-metering/topups/route'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const OPS = '0f500000-0000-4000-8000-000000000001'
const SUPPORT = '0f500000-0000-4000-8000-000000000003'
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

async function confirm(topupRef: string, body: Record<string, unknown>) {
  const response = await POST(
    new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ topupRef }) },
  )
  return { status: response.status, body: (await response.json()) as { deduplicated?: boolean; detailCode?: string } }
}

const list = async () => (await (await GET()).json()) as { canWrite: boolean; topups: { topupRef: string; tenantId: string }[] }

/** 商户自己看到的流水（app_user + 行级安全） */
async function merchant<T>(tenantId: string, userId: string, sql: string) {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_user')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenantId, userId])
    return (await tx.query<T>(sql)).rows
  })
}
const ledger = (tenantId: string, userId: string) => merchant(tenantId, userId, 'SELECT kind, amount_micros::text AS amount FROM wallet_ledger ORDER BY seq')

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'topup-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE'), ($2, 'topup-b', 'B Co', 'B Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1, '1@staff.test', 'ops'), ($2, '3@staff.test', 'support'), ($3, 'a@shop.test', 'a'), ($4, 'b@shop.test', 'b')`,
      [OPS, SUPPORT, OWNER_A, OWNER_B],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'FINANCE_OPS'), ($2, 'SUPPORT')`, [OPS, SUPPORT])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($3, $4, 'OWNER', 'ACTIVE')`, [
      TENANT_A,
      OWNER_A,
      TENANT_B,
      OWNER_B,
    ])
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD'), ($2, 'USD')`, [TENANT_A, TENANT_B])
    await tx.query(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, note) VALUES ($1, 'USD', 'MANUAL', 50000, 'REF-1'), ($2, 'USD', 'MANUAL', 70000, 'REF-2')`,
      [TENANT_A, TENANT_B],
    )
  })
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

async function refuse(topupRef: string, body: Record<string, unknown>) {
  const response = await REFUSE(
    new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ topupRef }) },
  )
  return { status: response.status, body: (await response.json()) as { deduplicated?: boolean; status?: string } }
}

const rowOf = (tenantId: string, userId: string) =>
  merchant<{ status: string; refusal_note: string | null }>(tenantId, userId, 'SELECT status, refusal_note FROM topup')

describe('ops bank transfer refusal', () => {
  it('refuses once with a note for the merchant, and only for the finance roles', async () => {
    await as(SUPPORT, 'SUPPORT')
    const seen = await list()
    const ref = seen.topups.find((t) => t.tenantId === TENANT_A)?.topupRef ?? ''
    const body = { tenantId: TENANT_A, reason: 'slip shows another payee, checked with bank', merchantNote: 'No money arrived for this slip.' }
    expect((await refuse(ref, body)).status).toBe(403)

    await as(OPS, 'FINANCE_OPS')
    expect((await refuse(ref, { ...body, tenantId: TENANT_B })).status).toBe(404)
    expect((await refuse(ref, { ...body, merchantNote: '' })).status).toBe(400)
    expect((await refuse(ref, { ...body, reason: '' })).status).toBe(400)
    // a merchant cannot write the note: not on a new transfer, not on a waiting one
    await expect(
      merchant(
        TENANT_A,
        OWNER_A,
        `INSERT INTO topup (tenant_id, currency, method, amount_minor, refusal_note) VALUES ('${TENANT_A}', 'USD', 'MANUAL', 1, 'x')`,
      ),
    ).rejects.toThrow()
    await expect(merchant(TENANT_A, OWNER_A, `UPDATE topup SET refusal_note = 'x'`)).rejects.toThrow()

    expect((await refuse(ref, body)).body).toEqual({ status: 'FAILED', deduplicated: false })
    expect((await refuse(ref, body)).body.deduplicated).toBe(true)
    expect((await refuse(ref, { ...body, merchantNote: 'another note entirely' })).status).toBe(409)
    const late = await confirm(ref, { tenantId: TENANT_A, bankReference: 'MBB-0002', amountMinor: '50000', reason: 'matched bank statement' })
    expect(late.status).toBe(409)
    expect(await rowOf(TENANT_A, OWNER_A)).toEqual([{ status: 'FAILED', refusal_note: body.merchantNote }])
    expect(await ledger(TENANT_A, OWNER_A)).toEqual([])
    expect((await list()).topups.map((t) => t.tenantId)).toEqual([TENANT_B])
    // the other merchant sees neither the row nor the audit entry, and the internal reason reaches no merchant
    expect(await rowOf(TENANT_B, OWNER_B)).toEqual([{ status: 'PENDING', refusal_note: null }])
    expect(await merchant(TENANT_B, OWNER_B, `SELECT 1 FROM audit_log WHERE action = 'wallet.bank_topup_refuse'`)).toEqual([])
    const audits = await merchant<{ row: string }>(TENANT_A, OWNER_A, `SELECT row_to_json(a)::text AS row FROM audit_log a`)
    expect(audits.filter((a) => a.row.includes('wallet.bank_topup_refuse'))).toHaveLength(1)
    expect(audits.some((a) => a.row.includes(body.reason))).toBe(false)
    // and they can start a new transfer
    await merchant(TENANT_A, OWNER_A, `INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ('${TENANT_A}', 'USD', 'MANUAL', 50000)`)
    expect((await list()).topups.map((t) => t.tenantId).sort()).toEqual([TENANT_A, TENANT_B])
  })

  it('confirm and refuse pressed together: one wins', async () => {
    await as(OPS, 'FINANCE_OPS')
    const ref = (await list()).topups.find((t) => t.tenantId === TENANT_B)?.topupRef ?? ''
    const [a, b] = await Promise.all([
      confirm(ref, { tenantId: TENANT_B, bankReference: 'MBB-0003', amountMinor: '70000', reason: 'matched bank statement' }),
      refuse(ref, { tenantId: TENANT_B, reason: 'money never arrived', merchantNote: 'No money arrived.' }),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const [row] = await rowOf(TENANT_B, OWNER_B)
    expect(await ledger(TENANT_B, OWNER_B)).toHaveLength(row?.status === 'CREDITED' ? 1 : 0)
    expect(row?.status).toBe(a.status === 200 ? 'CREDITED' : 'FAILED')
  })
})
