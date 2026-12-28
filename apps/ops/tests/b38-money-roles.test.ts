// R-046: publishing a price list belongs to PLATFORM_ADMIN; manual top-ups, refund decisions, reversals and adjustments to
// FINANCE_OPS or PLATFORM_ADMIN; compensation also to OPERATIONS. Real routes for every staff role, then the database.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as adjust } from '../src/app/api/ops/wallet-metering/adjustments/route'
import { POST as priceList, GET as priceLists } from '../src/app/api/ops/wallet-metering/price-lists/route'
import { GET as snapshot } from '../src/app/api/ops/wallet-metering/route'
import { POST as confirmTopup } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/confirm/route'
import { POST as refuseTopup } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/refuse/route'
import { GET as slip } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/slip/route'
import { GET as topups } from '../src/app/api/ops/wallet-metering/topups/route'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const ROLES = ['PLATFORM_ADMIN', 'FINANCE_OPS', 'OPERATIONS', 'SUPPORT', 'REVIEWER'] as const
type Role = (typeof ROLES)[number]
const id = (n: number) => `0f380000-0000-4000-8000-${String(n).padStart(12, '0')}`
const STAFF = Object.fromEntries(ROLES.map((role, n) => [role, id(n + 1)])) as Record<Role, string>
const TENANT = id(100)
const ORIGIN = 'http://ops.test'
const MONEY: Role[] = ['PLATFORM_ADMIN', 'FINANCE_OPS']
const WRITERS: Role[] = ['PLATFORM_ADMIN', 'OPERATIONS']

let tdb: TestDb
let key = 0
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(role: Role) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  const session = { staffId: STAFF[role], email: `${role.toLowerCase()}@staff.test`, role: role as OpsStaffSession['role'] }
  cookie.value = await signOpsSession({ ...session, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}
const request = (body: unknown) =>
  new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const params = { params: Promise.resolve({ topupRef: 'TUP-NONE00' }) }

/** The roles the call does not answer 403 to */
async function allowed(call: () => Promise<Response>): Promise<Role[]> {
  const out: Role[] = []
  for (const role of ROLES) {
    await as(role)
    if ((await call()).status !== 403) out.push(role)
  }
  return out
}
const submit = (actionType: string) =>
  adjust(request({ actionType, tenantId: TENANT, reason: 'role check only', idempotencyKey: `b38-role-check-${(key += 1)}0000000` }))

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'b38-roles', 'B38', 'B38', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    for (const role of ROLES) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [STAFF[role], `${role.toLowerCase()}@staff.test`, role])
      await tx.query('INSERT INTO staff_account (user_id, role) VALUES ($1, $2)', [STAFF[role], role])
    }
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [TENANT])
  })
}, 180_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('who may act on prices and money', () => {
  it('lets only a platform administrator publish a price list, and writer roles draft it and record rates', async () => {
    expect(await allowed(() => priceList(request({ action: 'publish', priceListId: id(9), reason: 'go live' })))).toEqual(['PLATFORM_ADMIN'])
    expect(await allowed(() => priceList(request({ action: 'create', markupBps: 3000, note: 'draft only' })))).toEqual(WRITERS)
    expect(await allowed(() => priceList(request({ action: 'remove_item', priceListId: id(9), itemId: id(9) })))).toEqual(WRITERS)
    expect(await allowed(() => priceList(request({ action: 'record_rate', currency: 'XXX' })))).toEqual(WRITERS)
    for (const role of ROLES) {
      await as(role)
      const body = (await (await priceLists()).json()) as { canWrite?: boolean; canPublish?: boolean }
      expect([role, body.canWrite, body.canPublish]).toEqual([role, WRITERS.includes(role), role === 'PLATFORM_ADMIN'])
    }
  })

  it('lets only finance and the administrator check, confirm or refuse a bank transfer', async () => {
    const confirmBody = { tenantId: TENANT, bankReference: 'R-1', amountMinor: '100', reason: 'role check only' }
    expect(await allowed(() => confirmTopup(request(confirmBody), params))).toEqual(MONEY)
    expect(await allowed(() => refuseTopup(request({ tenantId: TENANT }), params))).toEqual(MONEY)
    expect(await allowed(() => slip(new Request(`${ORIGIN}/x`), params))).toEqual(MONEY)
    for (const role of ROLES) {
      await as(role)
      const body = (await (await topups()).json()) as { canWrite: boolean }
      expect([role, body.canWrite]).toEqual([role, MONEY.includes(role)])
    }
  })

  it('splits wallet adjustments by kind, at submission, approval and in what the page offers', async () => {
    expect(await allowed(() => submit('MANUAL_CREDIT'))).toEqual(MONEY)
    expect(await allowed(() => submit('REVERSAL'))).toEqual(MONEY)
    expect(await allowed(() => submit('COMPENSATION_GRANT'))).toEqual(['PLATFORM_ADMIN', 'FINANCE_OPS', 'OPERATIONS'])
    expect(await allowed(() => submit('FREE_QUOTA_CAP_ADJUST'))).toEqual(WRITERS)

    await as('FINANCE_OPS')
    const made = await adjust(
      request({
        actionType: 'MANUAL_CREDIT',
        tenantId: TENANT,
        currency: 'USD',
        amountMinor: '100',
        externalReferenceId: 'B38-1',
        reason: 'money on the statement',
        idempotencyKey: 'b38-pending-request-0001',
      }),
    )
    expect(made.status).toBe(202)
    const reviewId = ((await made.json()) as { reviewId: string }).reviewId
    const approve = { reviewId, reviewReason: 'checked statement', totpCode: '000000' }
    for (const role of ['OPERATIONS', 'SUPPORT'] as const) {
      await as(role)
      const refused = await adjust(request(approve))
      expect([role, refused.status, ((await refused.json()) as { detailCode?: string }).detailCode]).toEqual([role, 403, undefined])
      expect((await adjust(request({ reviewId, reviewReason: 'not mine to close', decision: 'CLOSE' }))).status).toBe(403)
    }

    const offered: Record<string, readonly string[]> = {}
    for (const role of ROLES) {
      await as(role)
      offered[role] = ((await (await snapshot(new Request(`${ORIGIN}/api/ops/wallet-metering`))).json()) as { adjustActions?: string[] }).adjustActions ?? []
    }
    expect(offered).toEqual({
      PLATFORM_ADMIN: ['MANUAL_CREDIT', 'REVERSAL', 'COMPENSATION_GRANT', 'FREE_QUOTA_CAP_ADJUST'],
      FINANCE_OPS: ['MANUAL_CREDIT', 'REVERSAL', 'COMPENSATION_GRANT'],
      OPERATIONS: ['COMPENSATION_GRANT', 'FREE_QUOTA_CAP_ADJUST'],
      SUPPORT: [],
      REVIEWER: [],
    })
  })

  it('tells the page which roles some other staff member has, so it can say who is missing', async () => {
    await as('PLATFORM_ADMIN')
    const body = (await (await snapshot(new Request(`${ORIGIN}/api/ops/wallet-metering`))).json()) as { peerStaffRoles?: string[] }
    // the administrator asking is not their own second person, and the system account is nobody
    expect(body.peerStaffRoles?.sort()).toEqual(['FINANCE_OPS', 'OPERATIONS', 'REVIEWER', 'SUPPORT'])
  })

  it('holds the same line in the database', async () => {
    const may = async (what: string) => {
      const out: Role[] = []
      for (const role of ROLES) {
        const ok = await tdb.admin
          .transaction(async (tx) => {
            await tx.query('SET LOCAL ROLE app_platform')
            await tx.query('SELECT a5_require_staff($1, $2)', [STAFF[role], what])
          })
          .then(
            () => true,
            () => false,
          )
        if (ok) out.push(role)
      }
      return out
    }
    expect(await may('发布价目表')).toEqual(['PLATFORM_ADMIN'])
    for (const what of ['人工入账', '处理退款申请', '冲正或调整钱包流水']) expect([what, await may(what)]).toEqual([what, MONEY])
    expect(await may('发放补偿额度')).toEqual(['PLATFORM_ADMIN', 'FINANCE_OPS', 'OPERATIONS'])
    // the platform's own system account is stored as an administrator, and still decides nothing about money
    for (const what of ['人工入账', '处理退款申请', '冲正或调整钱包流水', '发放补偿额度']) {
      await expect(
        tdb.admin.transaction(async (tx) => {
          await tx.query('SET LOCAL ROLE app_platform')
          await tx.query('SELECT a5_require_staff($1, $2)', ['00000000-0000-4000-8000-000000000000', what])
        }),
        what,
      ).rejects.toThrow(/R-046/)
    }
    // duties R-046 does not name keep any staff member, as before
    expect(await may('登记数据处理活动')).toEqual(ROLES)
  })
})
