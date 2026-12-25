// OPS:/dsar-workflow：GET /api/ops/dsar/cases 严格按 DSAR_WRITE_ROLES 区分 OPERATIONS 可写与 REVIEWER 只读，并拒绝受限 QA 会话跨租户读取。
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET } from '../src/app/api/ops/dsar/cases/route'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-dsar-rbac-isolation-test-secret-01'
const ORIGIN = 'https://ops.example.test'
const OPS_ID = 'e7a00000-0000-4000-8000-000000000001'
const REVIEWER_ID = 'e7a00000-0000-4000-8000-000000000002'
const TENANT_A = 'a7a00000-0000-4000-8000-000000000011'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

let tdb: TestDb

async function signIn(staffId: string, email: string, role: OpsStaffRole, qaTenantIds?: readonly string[]) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      {
        staffId,
        email,
        role,
        mfaVerified: true,
        iat: now,
        exp: now + (qaTenantIds ? 600 : 3600),
        ...(qaTenantIds ? { sessionId: 'f9900000-0000-4000-8000-000000000099', staffRole: 'REVIEWER' as const, qaTenantIds } : {}),
      },
      SECRET,
    ),
  )
}

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'rev@dsar-rbac.example')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-gate-pw-test')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', 'a7a00000-0000-4000-8000-000000000011')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'ops@dsar-rbac.example', 'Operations Handler', now()),
         ($2, 'rev@dsar-rbac.example', 'Readonly Reviewer', now())`,
      [OPS_ID, REVIEWER_ID],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS'), ($2, 'REVIEWER')`, [OPS_ID, REVIEWER_ID])
    await tx.query(
      `INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at) VALUES ('f9900000-0000-4000-8000-000000000099', $1, 'OPS', decode(repeat('cd', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes')`,
      [REVIEWER_ID],
    )
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'dsar-penang', 'DSAR Penang Co', 'DSAR Penang', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A],
    )
  })
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/dsar-workflow GET /api/ops/dsar/cases RBAC and QA isolation', () => {
  it('returns canWrite:true for OPERATIONS, canWrite:false for REVIEWER, and 403 for QA-scoped sessions', async () => {
    await signIn(OPS_ID, 'ops@dsar-rbac.example', 'OPS_RISK')
    const opsRes = await GET(new Request(`${ORIGIN}/api/ops/dsar/cases`))
    expect(opsRes.status).toBe(200)
    expect(((await opsRes.json()) as { canWrite: boolean }).canWrite).toBe(true)

    await signIn(REVIEWER_ID, 'rev@dsar-rbac.example', 'OPS_READONLY')
    const revRes = await GET(new Request(`${ORIGIN}/api/ops/dsar/cases`))
    expect(revRes.status).toBe(200)
    expect(((await revRes.json()) as { canWrite: boolean }).canWrite).toBe(false)

    await signIn(REVIEWER_ID, 'rev@dsar-rbac.example', 'OPS_READONLY', [TENANT_A])
    const qaRes = await GET(new Request(`${ORIGIN}/api/ops/dsar/cases`))
    expect(qaRes.status).toBe(403)
  })
})
