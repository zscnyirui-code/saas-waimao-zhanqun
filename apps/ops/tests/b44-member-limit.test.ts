// Batch 44 (A5-15, I1-03): Ops shows a tenant's limits and changes the member limit with a reason and an audit entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/tenants/[tenantId]/member-limit/route'
import { readOpsTenantLimits } from '../src/server/ops-tenant-limits'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const ADMIN = '0f440000-0000-4000-8000-000000000001'
const SUPPORT = '0f440000-0000-4000-8000-000000000003'
const OWNER = '0f440000-0000-4000-8000-0000000000a1'
const TENANT = '0f440000-0000-4000-8000-0000000000aa'
const ORIGIN = 'http://ops.test'

let tdb: TestDb
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role']) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}

async function change(body: Record<string, unknown>) {
  const response = await POST(
    new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ tenantId: TENANT }) },
  )
  return response.status
}

async function asRole<T>(role: 'app_user' | 'app_platform', sql: string) {
  return tdb.admin.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${role}`)
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [TENANT, OWNER])
    return (await tx.query<T>(sql)).rows
  })
}
const stored = async () => (await asRole<{ n: number | null }>('app_platform', `SELECT free_limit_members AS n FROM tenant WHERE id = '${TENANT}'`))[0]?.n
const limits = async () => readOpsTenantLimits(await (globalForOpsDb.__platformOpsDb as Promise<Db>), ADMIN, TENANT)

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'limit-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1, '1@staff.test', 'admin'), ($2, '3@staff.test', 'support'), ($3, 'a@shop.test', 'a')`,
      [ADMIN, SUPPORT, OWNER],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS'), ($2, 'SUPPORT')`, [ADMIN, SUPPORT])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT, OWNER])
  })
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('b44 member limit', () => {
  it('shows the defaults in force', async () => {
    expect(await limits()).toEqual({
      members: { limit: 10, own: false, used: 1 },
      sites: { limit: 1, own: false },
      customDomains: { limit: 2, own: false },
      storageBytes: { limit: String(10 * 1024 ** 3), own: false },
      monthlyPageviews: { limit: null, own: false },
    })
  })

  it('refuses another staff role, a missing reason and a bad number', async () => {
    await as(SUPPORT, 'SUPPORT')
    expect(await change({ memberLimit: 25, reason: 'asked in ticket TK-1' })).toBe(403)
    await as(ADMIN, 'OPERATIONS')
    expect(await change({ memberLimit: 25, reason: ' ' })).toBe(400)
    for (const memberLimit of [0, -1, 2.5, 1001, '25']) expect(await change({ memberLimit, reason: 'asked in ticket TK-1' })).toBe(400)
    expect(await stored()).toBeNull()
  })

  it('changes it with an action and an audit entry that keeps the staff words from the merchant', async () => {
    await as(ADMIN, 'OPERATIONS')
    expect(await change({ memberLimit: 25, reason: 'asked in ticket TK-1' })).toBe(200)
    expect(await stored()).toBe(25)
    expect((await limits())?.members).toEqual({ limit: 25, own: true, used: 1 })
    expect(
      await asRole('app_platform', `SELECT action_type, status, staff_id::text AS staff_id, params FROM staff_action WHERE tenant_id = '${TENANT}'`),
    ).toEqual([
      {
        action_type: 'FREE_LIMIT_ADJUST',
        status: 'EFFECTIVE',
        staff_id: ADMIN,
        params: { limit: 'members', from: null, to: 25, reason: 'asked in ticket TK-1' },
      },
    ])
    const seen = await asRole<{ row: string }>('app_user', 'SELECT row_to_json(a)::text AS row FROM audit_log a')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.map((r) => r.row).join()).not.toContain('TK-1')
    // back to the default
    expect(await change({ memberLimit: null, reason: 'trial period over' })).toBe(200)
    expect(await stored()).toBeNull()
  })

  it('is out of reach for the merchant', async () => {
    await expect(asRole('app_user', `UPDATE tenant SET free_limit_members = 99 WHERE id = '${TENANT}'`)).rejects.toThrow()
  })
})
