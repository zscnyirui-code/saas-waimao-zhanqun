// /staff-audit export against a real database: the page's export button reaches a route that records the export and returns the CSV
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as exportCsv } from '../src/app/api/ops/audit/route'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-staff-audit-export-test-secret-2026'
const STAFF = 'e1000000-0000-4000-8000-000000000001'
const { getOpsDb, cookie } = vi.hoisted(() => ({ getOpsDb: vi.fn(), cookie: { value: '' } }))
vi.mock('@/server/db', () => ({ getOpsDb, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => ({ name, value: cookie.value }) }) }))

let fixture: TestDb
const sql = <T>(text: string, params: unknown[] = []) =>
  fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(text, params)).rows
  })

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  fixture = await createTestDb({ engine: 'pglite' })
  getOpsDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'ops'))
  await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'ops@platform.example', 'Ops')", [STAFF])
  await sql("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [STAFF])
  const nowSec = Math.floor(Date.now() / 1000)
  cookie.value = await signOpsSession(
    { staffId: STAFF, email: 'ops@platform.example', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: nowSec, exp: nowSec + 3600 },
    SECRET,
  )
  expect(OPS_SESSION_COOKIE).toBeTruthy()
}, 180_000)
afterAll(async () => fixture.close())

const post = (body: unknown) =>
  exportCsv(
    new Request('https://ops.example.test/api/ops/audit', {
      method: 'POST',
      headers: { origin: 'https://ops.example.test', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
const exports = () => sql<{ access_reason: string }>("SELECT access_reason FROM audit_log WHERE metadata ->> 'idempotencyKey' LIKE 'audit-export-test-%'")

it('returns a CSV only after recording the export with its reason', async () => {
  const refused = await post({ reason: 'no', idempotencyKey: 'audit-export-test-1', filters: {} })
  expect(refused.status).toBe(400)
  expect(await exports()).toEqual([])

  const res = await post({ reason: 'quarterly review export', idempotencyKey: 'audit-export-test-2', filters: {} })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { csv: string; filename: string; rowCount: number }
  expect(body.filename).toMatch(/^ops-staff-audit-\d{8}\.csv$/)
  expect(body.csv.split('\n')[0]).toContain('occurred_at_malaysia,operator_ref')
  expect(body.rowCount).toBeGreaterThan(0)
  expect(body.csv).toContain('quarterly review export')
  expect((await exports()).map((row) => row.access_reason)).toEqual(['quarterly review export'])
})
