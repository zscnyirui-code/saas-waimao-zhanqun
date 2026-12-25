// /tenant-directory against a real database: the 360 view the page asks for exists, and balances come from the wallet
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as inspect } from '../src/app/api/ops/tenants/[tenantId]/360/route'
import { GET as list } from '../src/app/api/ops/tenants/route'
import { buildTenant360Url, parseTenant360Payload, parseTenantDirectoryPayload } from '../src/app/tenant-directory/tenant-directory-model'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-tenant-directory-test-secret-2026'
const STAFF = 'e1000000-0000-4000-8000-000000000001'
const TENANT = 'a1000000-0000-4000-8000-000000000001'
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
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'alpha-lamp', 'Alpha Lamp Sdn Bhd', 'Alpha', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [TENANT],
  )
  await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'MYR')", [TENANT])
  const nowSec = Math.floor(Date.now() / 1000)
  cookie.value = await signOpsSession(
    { staffId: STAFF, email: 'ops@platform.example', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: nowSec, exp: nowSec + 3600 },
    SECRET,
  )
  expect(OPS_SESSION_COOKIE).toBeTruthy()
}, 180_000)
afterAll(async () => fixture.close())

it('lists wallet balances and opens Tenant 360 at the URL the page requests, writing the reason to the audit log', async () => {
  const listed = parseTenantDirectoryPayload(await (await list(new Request('https://ops.example.test/api/ops/tenants'))).json())
  expect(listed.ok && listed.tenants[0]?.wallets[0]?.formatted).toBe('MYR 0.00')

  const url = `https://ops.example.test${buildTenant360Url(TENANT, 'support case 42')}`
  const res = await inspect(new Request(url), { params: Promise.resolve({ tenantId: TENANT }) })
  expect(res.status).toBe(200)
  const parsed = parseTenant360Payload(await res.json(), { reason: 'support case 42' })
  expect(parsed.ok && parsed.summary.merchantName).toBe('Alpha Lamp Sdn Bhd')
  expect(parsed.ok && parsed.summary.walletBalanceCard.wallets[0]?.formatted).toBe('MYR 0.00')
  const audit = await sql<{ access_reason: string }>("SELECT access_reason FROM audit_log WHERE tenant_id = $1 AND action = 'tenant.ops_detail_view'", [TENANT])
  expect(audit.map((r) => r.access_reason)).toEqual(['support case 42'])

  const frozen = await list(new Request('https://ops.example.test/api/ops/tenants?status=FROZEN'))
  expect([frozen.status, (await frozen.json()).tenants]).toEqual([200, []])
})
