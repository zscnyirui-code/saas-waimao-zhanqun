// H1-12: a platform administrator chooses which registered models the merchant presets use.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST, PUT } from '../src/app/api/ops/platform-models/route'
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

const save = (body: unknown) =>
  PUT(
    new Request(`${ORIGIN}/api/ops/platform-models`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify(body),
    }),
  )
const rows = async <T>(sql: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows
  })

it('saves a preset category with one audit row, only for an administrator and only for registered models', async () => {
  await signIn(ADMIN_ID, 'admin@platform.example', 'PLATFORM_ADMIN')
  expect((await register()).status).toBe(200)
  const keys = (await rows<{ key: string }>("SELECT key FROM model_endpoint WHERE model IN ('model-a', 'model-b') ORDER BY model")).map((r) => r.key)
  const input = { preset: 'STANDARD', category: 'REPLY_DRAFT', primaryKey: keys[0], fallbackKey: keys[1] }
  expect((await save(input)).status).toBe(200)
  expect((await save({ ...input, primaryKey: 'no-such-model' })).status).toBe(404)
  expect((await save({ ...input, fallbackKey: keys[0] })).status).toBe(400)
  expect((await save({ ...input, category: 'OTHER' })).status).toBe(400)
  await signIn(REVIEWER_ID, 'reviewer@platform.example', 'REVIEWER')
  expect((await save(input)).status).toBe(403)
  expect(await rows('SELECT preset_key, task_category FROM model_preset')).toEqual([{ preset_key: 'STANDARD', task_category: 'REPLY_DRAFT' }])
  expect(await rows("SELECT actor_id::text AS actor_id FROM audit_log WHERE action = 'model_preset.save'")).toEqual([{ actor_id: ADMIN_ID }])
})

it('reads back both presets, the registered models and the audit entry, read only for a reviewer', async () => {
  const read = async () => (await GET()).json()
  await signIn(ADMIN_ID, 'admin@platform.example', 'PLATFORM_ADMIN')
  const admin = await read()
  expect(admin.canRegister).toBe(true)
  expect(admin.endpoints.map((e: { model: string }) => e.model).sort()).toEqual(['model-a', 'model-b'])
  expect(admin.presets).toEqual([expect.objectContaining({ preset: 'STANDARD', category: 'REPLY_DRAFT', primaryKey: expect.any(String) })])
  expect(admin.presetAudit).toEqual([expect.objectContaining({ actor: 'Platform Admin', preset: 'STANDARD', category: 'REPLY_DRAFT' })])
  // A text model cannot be saved for pictures
  expect((await save({ preset: 'STANDARD', category: 'IMAGE', primaryKey: admin.endpoints[0].key, fallbackKey: null })).status).toBe(404)
  await signIn(REVIEWER_ID, 'reviewer@platform.example', 'REVIEWER')
  const reviewer = await read()
  expect(reviewer.canRegister).toBe(false)
  expect(reviewer.presets).toEqual(admin.presets)
})
