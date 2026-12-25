// OPS:/tenants/[tenantId]：两个商户短码相同时，状态变更接口不得按短码挑其中一个。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/tenants/[tenantId]/status/route'
import { toShortEntityRef } from '../src/app/tenant-directory/tenant-directory-model'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-tenant-shortref-collision-secret-01'
const ORIGIN = 'https://ops.example.test'
const STAFF_ID = 'e7900000-0000-4000-8000-000000000001'
// 这两个固定 UUID 的 FNV 短码相同
const TENANT_A = 'c7800000-0000-4000-8000-000000559290'
const TENANT_B = 'c7800000-0000-4000-8000-000001017360'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

let tdb: TestDb

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, 'admin@collide.example', 'Ops', now())`, [STAFF_ID])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'collide-a', 'Collide A', 'Collide A', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, 'collide-b', 'Collide B', 'Collide B', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
  })
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: STAFF_ID, email: 'admin@collide.example', role: 'PLATFORM_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 }, SECRET),
  )
}, 180_000)

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS tenant status change by short code', () => {
  it('refuses a short code shared by two tenants and leaves both unchanged', async () => {
    const shared = toShortEntityRef(TENANT_A, 'TNT')
    expect(toShortEntityRef(TENANT_B, 'TNT')).toBe(shared)

    const res = await POST(
      new Request(`${ORIGIN}/api/ops/tenants/${shared}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({ operation: 'EMERGENCY_OFFLINE', reason: 'collision guard check', idempotencyKey: 'collision-check-0001' }),
      }),
      { params: Promise.resolve({ tenantId: shared }) },
    )
    expect(res.status).toBe(404)

    const actions = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query(`SELECT 1 FROM staff_action`)).rows
    })
    expect(actions).toHaveLength(0)
  })
})
