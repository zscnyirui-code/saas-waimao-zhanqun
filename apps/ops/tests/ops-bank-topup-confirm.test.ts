// 运营台确认商户银行转账充值：只记一次、指错商户拒绝、角色限制、别家商户不受影响（真实迁移）。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/confirm/route'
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

describe('ops bank transfer confirmation', () => {
  it('credits once, refuses the wrong merchant and roles without the right', async () => {
    await as(SUPPORT, 'SUPPORT')
    const seen = await list()
    expect(seen.canWrite).toBe(false)
    const ref = seen.topups.find((t) => t.tenantId === TENANT_A)?.topupRef ?? ''
    const otherRef = seen.topups.find((t) => t.tenantId === TENANT_B)?.topupRef ?? ''
    const body = { tenantId: TENANT_A, bankReference: 'MBB-0001', amountMinor: '50000', reason: 'matched bank statement' }
    expect((await confirm(ref, body)).status).toBe(403)

    await as(OPS, 'FINANCE_OPS')
    expect((await confirm(ref, { ...body, tenantId: TENANT_B })).status).toBe(404)
    // 商户自己（哪一家都一样）改不动充值
    for (const [tenantId, userId] of [
      [TENANT_A, OWNER_A],
      [TENANT_B, OWNER_B],
    ] as const) {
      await expect(merchant(tenantId, userId, `UPDATE topup SET status = 'CREDITED' WHERE status = 'PENDING'`)).rejects.toThrow()
    }
    expect(await ledger(TENANT_A, OWNER_A)).toEqual([])

    expect((await confirm(ref, body)).body.deduplicated).toBe(false)
    expect((await confirm(ref, body)).body.deduplicated).toBe(true)
    expect(await ledger(TENANT_A, OWNER_A)).toEqual([{ kind: 'TOPUP', amount: '500000000' }])
    expect(await ledger(TENANT_B, OWNER_B)).toEqual([])
    expect((await list()).topups.map((t) => t.tenantId)).toEqual([TENANT_B])

    // 同一银行流水号不能再给另一家入账
    const reused = await confirm(otherRef, { ...body, tenantId: TENANT_B, bankReference: 'mbb-0001', amountMinor: '70000' })
    expect(reused.body.detailCode).toBe('DUPLICATE_EXTERNAL_REFERENCE')
    expect(await ledger(TENANT_B, OWNER_B)).toEqual([])

    // 商户能看到的审计行只有固定文字，员工写的说明另记
    const audits = await merchant<{ access_reason: string }>(TENANT_A, OWNER_A, 'SELECT access_reason FROM audit_log')
    expect(audits.length).toBeGreaterThan(0)
    expect(audits.some((a) => a.access_reason === body.reason)).toBe(false)
  })
})
