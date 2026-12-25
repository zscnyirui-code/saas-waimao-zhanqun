// OPS:/tenants/[tenantId]：支持 TNT-XXXXXX 短码与 slug 访问，强制 qaTenantIds 租户隔离，且渲染 HTML 零 36 位原始 UUID 泄漏。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as getTenantDetailApi } from '../src/app/api/ops/tenants/[tenantId]/route'
import { toShortEntityRef } from '../src/app/tenant-directory/tenant-directory-model'
import OpsTenantDetailPage from '../src/app/tenants/[tenantId]/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-tenant-detail-redact-test-secret-01'
const ORIGIN = 'https://ops.example.test'
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const STAFF_ID = 'e7800000-0000-4000-8000-000000000001'
const QA_REVIEWER = 'e7800000-0000-4000-8000-000000000002'
const TENANT_A = 'a7800000-0000-4000-8000-000000000011'
const TENANT_B = 'b7800000-0000-4000-8000-000000000022'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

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
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'qa@tdetail.example')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-gate-pw-test')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', 'a7800000-0000-4000-8000-000000000011')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'admin@tdetail.example', 'Platform Ops', now()),
         ($2, 'qa@tdetail.example', 'QA Scoped Reviewer', now())`,
      [STAFF_ID, QA_REVIEWER],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'REVIEWER')`, [STAFF_ID, QA_REVIEWER])
    await tx.query(
      `INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at) VALUES ('f9900000-0000-4000-8000-000000000099', $1, 'OPS', decode(repeat('cd', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes')`,
      [QA_REVIEWER],
    )
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'melaka-gear', 'Melaka Precision Gear Sdn Bhd', 'Melaka Gear', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, 'batam-motor', 'Batam Electric Motor Pte Ltd', 'Batam Motor', 'SG', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [TENANT_A])
  })
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/tenants/[tenantId] short-code resolution, zero UUID HTML, and QA tenant isolation', () => {
  it('renders /tenants/[tenantId] via both raw UUID and TNT-XXXXXX short code with wallet balance and zero raw 36-char UUIDs in HTML', async () => {
    await signIn(STAFF_ID, 'admin@tdetail.example', 'OPS_SUPER_ADMIN')
    const shortA = toShortEntityRef(TENANT_A, 'TNT')

    const htmlFromUuid = renderToStaticMarkup(await OpsTenantDetailPage({ params: Promise.resolve({ tenantId: TENANT_A }) }))
    expect(htmlFromUuid).toContain('Melaka Precision Gear Sdn Bhd')
    expect(htmlFromUuid).toContain(shortA)
    expect(htmlFromUuid).toContain('USD 0.00')
    expect(htmlFromUuid).not.toMatch(RAW_UUID_RE)

    const htmlFromShort = renderToStaticMarkup(await OpsTenantDetailPage({ params: Promise.resolve({ tenantId: shortA }) }))
    expect(htmlFromShort).toContain('Melaka Precision Gear Sdn Bhd')
    expect(htmlFromShort).toContain('USD 0.00')
    expect(htmlFromShort).not.toMatch(RAW_UUID_RE)
  })

  it('blocks a QA-scoped session from reading an out-of-scope tenant on GET /api/ops/tenants/[tenantId]', async () => {
    await signIn(QA_REVIEWER, 'qa@tdetail.example', 'OPS_READONLY', [TENANT_A])

    const allowed = await getTenantDetailApi(new Request(`${ORIGIN}/api/ops/tenants/${TENANT_A}`), {
      params: Promise.resolve({ tenantId: TENANT_A }),
    })
    expect(allowed.status).toBe(200)

    const blocked = await getTenantDetailApi(new Request(`${ORIGIN}/api/ops/tenants/${TENANT_B}`), {
      params: Promise.resolve({ tenantId: TENANT_B }),
    })
    expect(blocked.status).toBe(404)
  })
})
