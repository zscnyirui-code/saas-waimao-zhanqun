import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { mutateOpsTenantGovernanceInDb } from '../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { updateOpsStaffRoleInDb } from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { POST as exportAuditRoute, GET as getAuditRoute } from '../src/app/api/ops/audit/route'
import OpsStaffAuditPage from '../src/app/staff-audit/page'
import { toShortEntityRef } from '../src/app/staff-audit/staff-audit-model'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const TEST_SECRET = 'track3-staff-audit-actions-export-real-secret-2026'
const ORIGIN = 'https://ops.example.test'

const STAFF_ADMIN = 'e5000000-0000-4000-8000-000000000501'
const STAFF_REVIEWER = 'e5000000-0000-4000-8000-000000000502'
const STAFF_SUPPORT = 'e5000000-0000-4000-8000-000000000503'
const QA_SESSION_ID = 'f5000000-0000-4000-8000-000000000599'

const TENANT_ALPHA = 'a5000000-0000-4000-8000-000000000501'
const SITE_ALPHA = 'a5000000-3333-4000-8000-000000000501'
const TENANT_BETA = 'b5000000-0000-4000-8000-000000000502'

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const { getOpsDbMock, hasConfiguredOpsDatabaseMock, cookieJar, localeRef } = vi.hoisted(() => {
  const values = new Map<string, string>()
  return {
    getOpsDbMock: vi.fn(),
    hasConfiguredOpsDatabaseMock: vi.fn(() => true),
    localeRef: { value: 'en' as 'en' | 'zh-CN' },
    cookieJar: {
      values,
      store: {
        get(name: string) {
          const val = values.get(name)
          return val === undefined ? undefined : { name, value: val }
        },
      },
      clear() {
        values.clear()
      },
    },
  }
})

vi.mock('@/server/db', () => ({
  getOpsDb: getOpsDbMock,
  hasConfiguredOpsDatabase: hasConfiguredOpsDatabaseMock,
}))

vi.mock('next/headers', () => ({
  cookies: async () => cookieJar.store,
  headers: async () => new Headers(),
}))

vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`)
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => () => 'Skip to content',
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => null,
}))

function getReq(pathname: string): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: 'GET' })
}

function postJsonReq(pathname: string, body: unknown): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify(body),
  })
}

async function setCookieSession(input: {
  staffId: string
  email: string
  role: OpsStaffRole
  staffRole?: 'PLATFORM_ADMIN' | 'REVIEWER' | 'SUPPORT'
  sessionId?: string
  qaTenantIds?: readonly string[]
}): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  const token = await signOpsSession(
    {
      staffId: input.staffId,
      email: input.email,
      role: input.role,
      ...(input.staffRole ? { staffRole: input.staffRole } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.qaTenantIds ? { qaTenantIds: [...input.qaTenantIds] } : {}),
      mfaVerified: true,
      iat: now - 10,
      exp: now + 800,
    },
    TEST_SECRET,
  )
  cookieJar.values.set(OPS_SESSION_COOKIE, token)
}

describe('OPS-STAFF-AUDIT-ACTIONS-EXPORT-REAL · /staff-audit canonical governance action mapping, uncapped CSV export, and QA short-ref redaction', () => {
  let fixture: TestDb
  let opsDb: Db

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('OPS_SESSION_SECRET', TEST_SECRET)
    vi.stubEnv('ACCESS_GATE_PASSWORD', 'track3-staff-audit-qa-gate-2026')
    vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
    vi.stubEnv('OPS_QA_READONLY_EMAIL', 'reviewer.audit@platform.example')
    vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_ALPHA)

    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    opsDb = createEntryDb(fixture.appDriver, 'ops')
    getOpsDbMock.mockResolvedValue(opsDb)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'Seed staff audit real test', true)", [STAFF_ADMIN])

      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES
           ($1::uuid, 'admin.audit@platform.example', 'Admin Audit', now()),
           ($2::uuid, 'reviewer.audit@platform.example', 'Reviewer Audit', now()),
           ($3::uuid, 'support.audit@platform.example', 'Support Audit', now())`,
        [STAFF_ADMIN, STAFF_REVIEWER, STAFF_SUPPORT],
      )

      await tx.query(
        `INSERT INTO staff_account (user_id, role)
         VALUES
           ($1::uuid, 'PLATFORM_ADMIN'),
           ($2::uuid, 'REVIEWER'),
           ($3::uuid, 'SUPPORT')`,
        [STAFF_ADMIN, STAFF_REVIEWER, STAFF_SUPPORT],
      )

      await tx.query(
        `INSERT INTO session (
           id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at
         ) VALUES (
           $1::uuid, $2::uuid, 'OPS', decode(repeat('ef', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '4 hours', now() + interval '8 hours'
         )`,
        [QA_SESSION_ID, STAFF_REVIEWER],
      )

      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, trust_level)
         VALUES
           ($1::uuid, 'klang-machinery', 'Klang Precision Machinery Sdn Bhd', '巴生精密机械', 'MY', 'lighting', '1.0', 'ACTIVE', 'T0'),
           ($2::uuid, 'melaka-ceramics', 'Melaka Industrial Ceramics Sdn Bhd', '马六甲工业陶瓷', 'MY', 'small_appliance', '1.0', 'ACTIVE', 'T0')`,
        [TENANT_ALPHA, TENANT_BETA],
      )

      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales)
         VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en'])`,
        [SITE_ALPHA, TENANT_ALPHA],
      )

      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, site_status)
         VALUES ('klang-machinery.sites.example', $1::uuid, $2::uuid, 'SUBDOMAIN_ONLY')`,
        [TENANT_ALPHA, SITE_ALPHA],
      )
    })
  }, 180_000)

  beforeEach(() => {
    cookieJar.clear()
    localeRef.value = 'en'
    getOpsDbMock.mockResolvedValue(opsDb)
    hasConfiguredOpsDatabaseMock.mockReturnValue(true)
  })

  afterAll(async () => {
    await fixture?.close()
    vi.unstubAllEnvs()
  })

  it('maps real PostgreSQL tenant governance and staff role audit_log entries to canonical action types and HIGH risk levels on /staff-audit', async () => {
    await setCookieSession({
      staffId: STAFF_ADMIN,
      email: 'admin.audit@platform.example',
      role: 'OPS_SUPER_ADMIN',
    })

    // Execute real PostgreSQL tenant governance (EMERGENCY_OFFLINE -> EMERGENCY_RESTORE -> REQUEST_FREEZE -> APPROVE_FREEZE -> UNFREEZE)
    await mutateOpsTenantGovernanceInDb(opsDb, {
      staffId: STAFF_ADMIN,
      tenantId: TENANT_ALPHA,
      operation: 'EMERGENCY_OFFLINE',
      reason: 'Emergency phishing domain takedown verified by security desk',
      idempotencyKey: 'idem-audit-real-emg-off-0001',
    })

    await mutateOpsTenantGovernanceInDb(opsDb, {
      staffId: STAFF_ADMIN,
      tenantId: TENANT_ALPHA,
      operation: 'EMERGENCY_RESTORE',
      reason: 'Restoring storefront after phishing landing page removal',
      idempotencyKey: 'idem-audit-real-emg-on-0001',
    })

    const freezeReq = await mutateOpsTenantGovernanceInDb(opsDb, {
      staffId: STAFF_ADMIN,
      tenantId: TENANT_ALPHA,
      operation: 'REQUEST_FREEZE',
      freezeKind: 'TENANT_FREEZE',
      reason: 'Submitting high-risk tenant freeze for dual review',
      idempotencyKey: 'idem-audit-real-freeze-req-0001',
    })

    await mutateOpsTenantGovernanceInDb(opsDb, {
      staffId: STAFF_REVIEWER,
      tenantId: TENANT_ALPHA,
      operation: 'APPROVE_FREEZE',
      staffActionId: freezeReq.staffAction.id,
      reason: 'Independent reviewer approved tenant freeze request',
    })

    await mutateOpsTenantGovernanceInDb(opsDb, {
      staffId: STAFF_ADMIN,
      tenantId: TENANT_ALPHA,
      operation: 'UNFREEZE',
      reason: 'Merchant supplied compliance documents to lift freeze',
      idempotencyKey: 'idem-audit-real-unfreeze-0001',
    })

    // Execute real staff role change via repository
    await updateOpsStaffRoleInDb(opsDb, {
      actorStaffId: STAFF_ADMIN,
      targetStaffId: STAFF_SUPPORT,
      nextRole: 'OPERATIONS',
      reason: 'Promoted support specialist to operations on-call rotation',
    })

    for (const [filterAction, expectedRisk, expectedReasonSnippet] of [
      ['EMERGENCY_OFFLINE', 'HIGH', 'Emergency phishing domain takedown'],
      ['SITE_RESTORE', 'NORMAL', 'Restoring storefront after phishing'],
      ['TENANT_FREEZE', 'HIGH', 'Independent reviewer approved tenant freeze'],
      ['TENANT_UNFREEZE', 'NORMAL', 'Merchant supplied compliance documents'],
      ['STAFF_ROLE_CHANGE', 'HIGH', 'Promoted support specialist to operations'],
    ] as const) {
      const res = await getAuditRoute(getReq(`/api/ops/audit?view=staff&actionType=${filterAction}`))
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        items: Array<{ actionType: string; riskLevel: string; reason: string }>
      }
      expect(body.items.length, `expected matching audit rows for ${filterAction}`).toBeGreaterThanOrEqual(1)
      expect(body.items.every((item) => item.actionType === filterAction)).toBe(true)
      expect(body.items.some((item) => item.riskLevel === expectedRisk && item.reason.includes(expectedReasonSnippet))).toBe(true)
      expect(JSON.stringify(body)).not.toMatch(RAW_UUID_RE)
    }
  })

  it('exports all matching audit rows across cursor pages (>100 rows) without truncation and binds TNT-XXXXXX tenant filter to DATA_EXPORT', async () => {
    await setCookieSession({
      staffId: STAFF_ADMIN,
      email: 'admin.audit@platform.example',
      role: 'OPS_SUPER_ADMIN',
    })

    const alphaShortRef = toShortEntityRef(TENANT_ALPHA, 'TNT')

    // Insert 115 audit rows for TENANT_ALPHA so total matching rows exceed the old 100-row cap
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'Seed 115 bulk audit rows', true)", [STAFF_ADMIN])
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, request_id)
         SELECT $1::uuid, 'STAFF', $2::uuid, 'support.ticket.reply', 'ticket', $1::uuid, 'Ticket follow-up note #' || i, 'req-bulk-csv-' || i
           FROM generate_series(1, 115) AS i`,
        [TENANT_ALPHA, STAFF_ADMIN],
      )
    })

    const exportRes = await exportAuditRoute(
      postJsonReq('/api/ops/audit', {
        reason: 'Full external compliance archive export for Klang Machinery',
        idempotencyKey: 'idem-staff-audit-full-csv-0001',
        filters: {
          tenantId: alphaShortRef,
        },
      }),
    )
    expect(exportRes.status).toBe(200)
    const exported = (await exportRes.json()) as {
      csv: string
      filename: string
      rowCount: number
      exportAuditEntry: { tenantShortRef: string | null; actionType: string }
    }

    // 115 ticket notes + 5 governance rows + 1 newly recorded DATA_EXPORT row >= 121 rows (strictly > 100!)
    expect(exported.rowCount).toBeGreaterThanOrEqual(121)
    const csvLines = exported.csv.trim().split('\n')
    expect(csvLines.length).toBe(exported.rowCount + 1)
    expect(exported.exportAuditEntry.actionType).toBe('DATA_EXPORT')
    expect(exported.exportAuditEntry.tenantShortRef).toBe(alphaShortRef)
    expect(exported.csv).toContain('req-bulk-csv-1')
    expect(exported.csv).toContain('req-bulk-csv-115')
    expect(exported.csv).not.toMatch(RAW_UUID_RE)

    // Re-querying /api/ops/audit?view=staff&tenantId=TNT-XXXXXX&actionType=DATA_EXPORT finds the tenant-scoped export audit record
    const verifyExportRow = await getAuditRoute(getReq(`/api/ops/audit?view=staff&tenantId=${encodeURIComponent(alphaShortRef)}&actionType=DATA_EXPORT`))
    expect(verifyExportRow.status).toBe(200)
    const verifyJson = (await verifyExportRow.json()) as { items: Array<{ tenantShortRef: string | null; reason: string }> }
    expect(verifyJson.items).toHaveLength(1)
    expect(verifyJson.items[0]?.tenantShortRef).toBe(alphaShortRef)
    expect(verifyJson.items[0]?.reason).toContain('Full external compliance archive export')
  })

  it('redacts QA session tenant filter to TNT-XXXXXX on /staff-audit SSR, accepts TNT-XXXXXX on GET /api/ops/audit, and blocks out-of-scope tenants with 403', async () => {
    const alphaShortRef = toShortEntityRef(TENANT_ALPHA, 'TNT')
    const betaShortRef = toShortEntityRef(TENANT_BETA, 'TNT')

    await setCookieSession({
      staffId: STAFF_REVIEWER,
      email: 'reviewer.audit@platform.example',
      role: 'OPS_READONLY',
      staffRole: 'REVIEWER',
      sessionId: QA_SESSION_ID,
      qaTenantIds: [TENANT_ALPHA],
    })

    // SSR /staff-audit with no tenantId defaults to allowed QA tenant's short code (never leaking raw UUID in HTML!)
    const ssrHtml = renderToStaticMarkup(await OpsStaffAuditPage({ searchParams: Promise.resolve({}) }))
    expect(ssrHtml).toContain(`value="${alphaShortRef}"`)
    expect(ssrHtml).not.toMatch(RAW_UUID_RE)

    // API accepts both allowed tenant short code TNT-XXXXXX and UUID, and rejects out-of-scope short code / UUID with 403
    const allowedShortRes = await getAuditRoute(getReq(`/api/ops/audit?view=staff&tenantId=${encodeURIComponent(alphaShortRef)}&limit=5`))
    expect(allowedShortRes.status).toBe(200)
    const allowedShortBody = (await allowedShortRes.json()) as { items: Array<{ tenantShortRef: string | null }> }
    expect(allowedShortBody.items.length).toBeGreaterThan(0)
    expect(allowedShortBody.items.every((item) => item.tenantShortRef === alphaShortRef)).toBe(true)

    const deniedShortRes = await getAuditRoute(getReq(`/api/ops/audit?view=staff&tenantId=${encodeURIComponent(betaShortRef)}`))
    expect(deniedShortRes.status).toBe(403)

    // SSR /staff-audit with out-of-scope tenant renders 403 forbidden state
    const forbiddenHtml = renderToStaticMarkup(
      await OpsStaffAuditPage({
        searchParams: Promise.resolve({ tenantId: betaShortRef }),
      }),
    )
    expect(forbiddenHtml).toContain('data-staff-audit-state="forbidden"')
    expect(forbiddenHtml).not.toMatch(RAW_UUID_RE)
  })
})
