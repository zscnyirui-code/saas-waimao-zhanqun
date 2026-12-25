// #101：运营台把部署配置的模型登记成商户可选的端点（仅平台管理员，落审计，可重复点）。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST } from '../src/app/api/ops/platform-models/route'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-platform-models-test-signing-secret'
const ORIGIN = 'https://ops.example.test'
const ADMIN_ID = 'e1000000-0000-4000-8000-000000000001'
const REVIEWER_ID = 'e1000000-0000-4000-8000-000000000002'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

let tdb: TestDb

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const register = () =>
  POST(
    new Request(`${ORIGIN}/api/ops/platform-models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: '{}',
    }),
  )

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://api.deepseek.com/v1')
  vi.stubEnv('AI_GATEWAY_MODEL', 'model-a,model-b')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'admin@platform.example', 'Platform Admin', now()),
         ($2, 'reviewer@platform.example', 'Reviewer', now())`,
      [ADMIN_ID, REVIEWER_ID],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'REVIEWER')`, [ADMIN_ID, REVIEWER_ID])
  })
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('/api/ops/platform-models', () => {
  it('lets a platform administrator register the configured models, twice without error', async () => {
    await signIn(ADMIN_ID, 'admin@platform.example', 'PLATFORM_ADMIN')
    for (let i = 0; i < 2; i++) {
      const res = await register()
      expect(res.status).toBe(200)
      expect((await res.json()).models).toEqual([
        { key: 'model-a', model: 'model-a', registered: true },
        { key: 'model-b', model: 'model-b', registered: true },
      ])
    }
  })

  it('refuses any other staff role', async () => {
    await signIn(REVIEWER_ID, 'reviewer@platform.example', 'REVIEWER')
    expect((await register()).status).toBe(403)
    expect((await (await GET()).json()).canRegister).toBe(false)
  })
})
