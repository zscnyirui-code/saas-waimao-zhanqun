// A failed outside transfer puts the money back through the second-person reversal, once; a refund to the original payment
// stays within that top-up; one bank reference closes one refund (real migrations).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { POST as ADJUST } from '../src/app/api/ops/wallet-metering/adjustments/route'
import { POST as DECIDE } from '../src/app/api/ops/wallet-metering/refunds/[refundRef]/decide/route'
import { POST as PAID } from '../src/app/api/ops/wallet-metering/refunds/[refundRef]/paid/route'
import { GET } from '../src/app/api/ops/wallet-metering/refunds/route'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const FIN = '0f500000-0000-4000-8000-000000000001'
const FIN2 = '0f500000-0000-4000-8000-000000000002'
const OPERATIONS = '0f500000-0000-4000-8000-000000000003'
const OWNER = '0f500000-0000-4000-8000-0000000000a1'
const TENANT = '0f500000-0000-4000-8000-0000000000aa'
const ORIGIN = 'http://ops.test'

let tdb: TestDb
let totpKey = ''
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role'] = 'FINANCE_OPS') {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}
const sql = <R = Record<string, unknown>>(role: string, text: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${role}`)
    if (role === 'app_user') await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [TENANT, OWNER])
    return (await tx.query<R>(text)).rows
  })
async function code(): Promise<string> {
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_auth')
    await tx.query("SELECT set_config('app.user_id', $1, true)", [FIN2])
    await tx.query("UPDATE auth_factor SET sign_count = 0, last_used_at = NULL WHERE user_id = $1 AND kind = 'TOTP'", [FIN2])
  })
  return computeOpsStaffTotpCodeAt(totpKey)
}

interface Item {
  refundRef: string
  status: string
  reason: string | null
  refundableMicros: string | null
  reversalPending?: boolean
}
const list = async () => ((await (await GET()).json()) as { requests: Item[] }).requests

async function post(route: typeof DECIDE, refundRef: string, body: Record<string, unknown>) {
  const response = await route(
    new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ refundRef }) },
  )
  return { status: response.status, body: (await response.json()) as { detailCode?: string; reviewId?: string } }
}
async function failed(refundRef: string, key: string) {
  const { POST } = await import('../src/app/api/ops/wallet-metering/refunds/[refundRef]/failed/route')
  return post(POST, refundRef, { tenantId: TENANT, reason: 'bank returned the transfer', idempotencyKey: key })
}
async function secondPerson(reviewId: string | undefined) {
  const response = await ADJUST(
    new Request(`${ORIGIN}/x`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ reviewId, reviewReason: 'seen on the statement', totpCode: await code() }),
    }),
  )
  return response.status
}

/** A new request of the merchant, approved by finance. Returns its reference. */
async function approved(reason: string, amountMinor: string, extra: Record<string, unknown> = {}) {
  await sql(
    'app_user',
    `INSERT INTO refund_request (tenant_id, currency, requested_micros, reason, requested_by) VALUES ('${TENANT}', 'USD', ${amountMinor}0000, '${reason}', '${OWNER}')`,
  )
  await as(FIN)
  const ref = (await list()).find((r) => r.reason === reason)?.refundRef ?? ''
  const result = await post(DECIDE, ref, {
    tenantId: TENANT,
    decision: 'APPROVE',
    reason: 'checked the statement',
    amountMinor,
    feeMinor: '0',
    route: 'ORIGINAL_BANK_ACCOUNT',
    ...extra,
  })
  return { ref, ...result }
}
const paid = (ref: string, reference: string) => post(PAID, ref, { tenantId: TENANT, reference, reason: 'sent today' })
const balance = async () => (await sql<{ v: string }>('app_platform', `SELECT balance_micros::text AS v FROM balance_gate WHERE tenant_id = '${TENANT}'`))[0]?.v
const failedNotices = () =>
  sql<{ n: number }>(
    'app_platform',
    `SELECT count(*)::int AS n FROM notification WHERE event_type = 'refund_request.decided' AND payload->>'result' = 'FAILED'`,
  )

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'refund-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1, '1@staff.test', 'f1'), ($2, '2@staff.test', 'f2'), ($3, '3@staff.test', 'o'), ($4, 'a@shop.test', 'a')`,
      [FIN, FIN2, OPERATIONS, OWNER],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'FINANCE_OPS'), ($2, 'FINANCE_OPS'), ($3, 'OPERATIONS')`, [FIN, FIN2, OPERATIONS])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT, OWNER])
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [TENANT])
    await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [FIN])
    await tx.query(`INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1, 'USD', 'MANUAL', 10000)`, [TENANT])
    await tx.query(`UPDATE topup SET status = 'CREDITED', bank_reference = 'IN-1', credited_by = $1`, [FIN])
    await tx.query(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id) VALUES ($1, 'USD', 'ONLINE', 3000, 'airwallex', 'pay-1')`,
      [TENANT],
    )
    await tx.query(`UPDATE topup SET status = 'CREDITED' WHERE method = 'ONLINE'`)
  })
  totpKey = generateOpsStaffTotpProvisioningBundle('2@staff.test').base32Key
  await enrollOpsStaffTotpFactorInDb(createEntryDb(tdb.appDriver, 'ops'), { staffId: FIN2, base32Key: totpKey })
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('refund faults', () => {
  it('puts the money back after a failed transfer, by two people, once, also when it was recorded as paid', async () => {
    const first = await approved('first', '1000')
    const afterApproval = await balance()
    await as(OPERATIONS, 'OPERATIONS')
    expect((await failed(first.ref, 'b40-failed-0000000001')).status).toBe(403)
    await as(FIN)
    const asked = await failed(first.ref, 'b40-failed-0000000002')
    expect(asked.status).toBe(202)
    expect((await failed(first.ref, 'b40-failed-0000000003')).status).toBe(409)
    expect((await list())[0]).toMatchObject({ status: 'APPROVED', reversalPending: true })
    expect(await balance()).toBe(afterApproval)
    // not the person who asked
    expect(await secondPerson(asked.body.reviewId)).toBe(403)
    await as(FIN2)
    expect(await secondPerson(asked.body.reviewId)).toBe(200)
    expect(await balance()).toBe('130000000')
    expect((await list())[0]).toMatchObject({ status: 'FAILED' })
    expect(await secondPerson(asked.body.reviewId)).toBe(409)
    await as(FIN)
    expect((await failed(first.ref, 'b40-failed-0000000004')).status).toBe(409)
    expect(await balance()).toBe('130000000')
    expect(await failedNotices()).toEqual([{ n: 1 }])

    const second = await approved('second', '1000')
    expect((await paid(second.ref, 'OUT-2')).status).toBe(200)
    const back = await failed(second.ref, 'b40-failed-0000000005')
    expect(back.status).toBe(202)
    await as(FIN2)
    expect(await secondPerson(back.body.reviewId)).toBe(200)
    expect((await list()).find((r) => r.reason === 'second')).toMatchObject({ status: 'FAILED' })
    expect(await balance()).toBe('130000000')
    expect(await failedNotices()).toEqual([{ n: 2 }])
  })

  it('refunds to the original payment no more than that top-up still holds', async () => {
    const topupRef = ((await sql<{ id: string }>('app_platform', "SELECT id::text FROM topup WHERE method = 'ONLINE'"))[0]?.id ?? '').replaceAll('-', '')
    const online = { route: 'ORIGINAL_PAYMENT', topupRef }
    const over = await approved('over', '3100', online)
    expect([over.status, over.body.detailCode]).toEqual([409, 'OVER_TOPUP'])
    expect((await approved('part', '2000', online)).status).toBe(200)
    const rest = await approved('rest', '1100', online)
    expect([rest.status, rest.body.detailCode]).toEqual([409, 'OVER_TOPUP'])
    expect((await approved('rest fits', '1000', online)).status).toBe(200)
  })

  it('does not record a transfer while putting the money back waits for a second person', async () => {
    const c = await approved('stale page', '100')
    expect((await failed(c.ref, 'b40-failed-0000000006')).status).toBe(202)
    const late = await paid(c.ref, 'OUT-LATE')
    expect([late.status, late.body.detailCode]).toEqual([409, 'REVERSAL_PENDING'])
  })

  it('lets one bank reference close one refund, the identical retry aside', async () => {
    const a = await approved('ref a', '500')
    const b = await approved('ref b', '500')
    expect((await paid(a.ref, 'OUT-9')).status).toBe(200)
    expect((await paid(a.ref, 'OUT-9')).status).toBe(200)
    const again = await paid(b.ref, ' out-9 ')
    expect([again.status, again.body.detailCode]).toEqual([409, 'DUPLICATE_EXTERNAL_REFERENCE'])
  })
})
