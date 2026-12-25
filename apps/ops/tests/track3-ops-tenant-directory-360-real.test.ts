// OPS:/tenant-directory：支持 TNT- 短码与 slug 直查 360 及目录过滤，返回真实 modelEligibilityCard 与验证状态（无伪造 NOT_CONNECTED）。
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as getTenant360 } from '../src/app/api/ops/tenants/[tenantId]/360/route'
import { GET as getTenants } from '../src/app/api/ops/tenants/route'
import { parseTenant360Payload, toShortEntityRef } from '../src/app/tenant-directory/tenant-directory-model'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-tdir-360-test-signing-secret-01'
const ORIGIN = 'https://ops.example.test'
const STAFF_ID = 'e7200000-0000-4000-8000-000000000001'
const TENANT_A = 'a7200000-0000-4000-8000-000000000011'
const TENANT_B = 'b7200000-0000-4000-8000-000000000022'
const ENDPOINT_ID = 'c7200000-0000-4000-8000-000000000031'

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
    await tx.query(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, 'ops@tdir.example', 'Ops Inspector', now())`, [STAFF_ID])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS')`, [STAFF_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'selangor-pump', 'Selangor Pump Works Sdn Bhd', 'Selangor Pump', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, ' suspended-valve', 'Suspended Valve Pte Ltd', 'Suspended Valve', 'SG', 'lighting', '1.0', 'SUSPENDED')`.replace(
        ' suspended-valve',
        'suspended-valve',
      ),
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ($1, 'deepseek-sg', 'deepseek', 'deepseek-chat', 'https://model.example.test/v1', 'SELF_HOSTED', 'SG', false, true)`,
      [ENDPOINT_ID],
    )
    await tx.query(
      `INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, input_tokens, output_tokens, cost_micros, status)
       VALUES ($1, $2, 'site.patch', 'PUBLIC', 'v1', 120, 80, 450, 'OK')`,
      [TENANT_A, ENDPOINT_ID],
    )
  })
}, 180_000)

beforeEach(async () => {
  jar.clear()
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: STAFF_ID, email: 'ops@tdir.example', role: 'OPS_SUPPORT', mfaVerified: true, iat: now, exp: now + 3600 }, SECRET),
  )
})

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/tenant-directory short-ref lookup and live modelEligibilityCard', () => {
  it('resolves TNT- short code in both directory search and 360 inspection and returns stored model eligibility without NOT_CONNECTED', async () => {
    const shortA = toShortEntityRef(TENANT_A, 'TNT')

    const dirRes = await getTenants(new Request(`${ORIGIN}/api/ops/tenants?q=${encodeURIComponent(shortA)}`))
    expect(dirRes.status).toBe(200)
    const dirBody = (await dirRes.json()) as { tenants: { tenantId: string }[] }
    expect(dirBody.tenants.map((t) => t.tenantId)).toEqual([TENANT_A])

    const inspectRes = await getTenant360(new Request(`${ORIGIN}/api/ops/tenants/${encodeURIComponent(shortA)}/360?reason=Routine%20tenant%20inspection`), {
      params: Promise.resolve({ tenantId: shortA }),
    })
    expect(inspectRes.status).toBe(200)
    const raw360 = await inspectRes.json()
    const parsed = parseTenant360Payload(raw360, { reason: 'Routine tenant inspection' })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.summary.tenantShortRef).toBe(shortA)
    expect(parsed.summary.modelEligibilityCard.eligibilityStatus).toBe('ELIGIBLE')
    expect(parsed.summary.modelEligibilityCard.profileCode).toBe('B2B_MULTILINGUAL_STANDARD')
    expect(parsed.summary.modelEligibilityCard.dailyQuotaUsedUnits).toBe(1n)
    expect(parsed.summary.trustTierCard.verificationStatus).toBe('PENDING')

    const shortB = toShortEntityRef(TENANT_B, 'TNT')
    const suspendedRes = await getTenant360(new Request(`${ORIGIN}/api/ops/tenants/${encodeURIComponent(shortB)}/360?reason=Suspended%20status%20review`), {
      params: Promise.resolve({ tenantId: shortB }),
    })
    expect(suspendedRes.status).toBe(200)
    const parsedB = parseTenant360Payload(await suspendedRes.json(), { reason: 'Suspended status review' })
    expect(parsedB.ok).toBe(true)
    if (parsedB.ok) {
      expect(parsedB.summary.modelEligibilityCard.eligibilityStatus).toBe('SUSPENDED')
    }

    const unknownRes = await getTenant360(new Request(`${ORIGIN}/api/ops/tenants/TNT-ZZZZZZ/360?reason=Routine%20tenant%20inspection`), {
      params: Promise.resolve({ tenantId: 'TNT-ZZZZZZ' }),
    })
    expect(unknownRes.status).toBe(404)
  })
})
