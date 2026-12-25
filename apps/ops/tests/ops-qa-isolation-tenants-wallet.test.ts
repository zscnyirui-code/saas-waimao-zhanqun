import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import OpsSectionPage from '../src/app/[section]/page'
import { GET as getAutomation } from '../src/app/api/ops/automation/route'
import { POST as postEnforcement } from '../src/app/api/ops/enforcement/route'
import { GET as getKybCases } from '../src/app/api/ops/kyb/cases/route'
import { GET as getReports } from '../src/app/api/ops/reports/route'
import { GET as getTenantsOverview } from '../src/app/api/ops/tenants/overview/route'
import { toShortEntityRef } from '../src/app/automation-control/automation-control-model'
import { toShortKybRef } from '../src/app/kyb/kyb-review-model'
import { commitOpsTrustSafetyEnforcement } from '../src/components/workbench/moderation-audit'
import { loadComplianceMap } from '../src/server/compliance-map'
import { OPS_SESSION_COOKIE, type OpsStaffRole, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const { jar, dbMock, localeRef } = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  dbMock: vi.fn(),
  localeRef: { value: 'en' as 'en' | 'zh-CN' },
}))

vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }) }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => () => (localeRef.value === 'en' ? 'Skip to content' : '跳到正文'),
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const ADMIN_ID = 'e9100000-0000-4000-8000-000000000001'
const QA_REVIEWER_ID = 'e9100000-0000-4000-8000-000000000002'
const OWNER_ALLOWED_ID = 'a9100000-0000-4000-8000-000000000011'
const OWNER_SECRET_ID = 'a9100000-0000-4000-8000-000000000012'

const TENANT_ALLOWED = 'a9100000-0000-4000-8000-000000000101'
const TENANT_SECRET = 'b9100000-0000-4000-8000-000000000202'

const KYB_ALLOWED_ID = 'd9100000-0000-4000-8000-000000000401'
const KYB_SECRET_ID = 'd9100000-0000-4000-8000-000000000402'
const REPORT_ALLOWED_ID = 'd9100000-0000-4000-8000-000000000501'
const REPORT_SECRET_ID = 'd9100000-0000-4000-8000-000000000502'
const TOPUP_ALLOWED_ID = 'd9100000-0000-4000-8000-000000000601'
const TOPUP_SECRET_ID = 'd9100000-0000-4000-8000-000000000602'
const PRICE_LIST_ID = 'd9100000-0000-4000-8000-000000000701'
const PRICE_ITEM_ID = 'd9100000-0000-4000-8000-000000000702'
const QA_SESSION_ID = 'f9100000-0000-4000-8000-000000000999'

const ORIGIN = 'https://ops.residential-agent.com'
const TEST_SECRET = 'ops-qa-isolation-tenants-wallet-secret-2026'

describe('OPS-QA-ISOLATION-TENANTS-WALLET-V2 · QA tenant isolation, live /tenants wallet & short codes, and live /trust-safety + /kyb wiring', () => {
  let fx: TestDb

  async function signCookie(opts?: { staffId?: string; email?: string; role?: OpsStaffRole; qaTenantIds?: readonly string[] }) {
    const now = Math.floor(Date.now() / 1000)
    const isQa = Boolean(opts?.qaTenantIds)
    const secret = resolveOpsSessionSecret() as string
    jar.set(
      OPS_SESSION_COOKIE,
      await signOpsSession(
        {
          staffId: opts?.staffId ?? ADMIN_ID,
          email: opts?.email ?? 'admin@opsqa.example',
          role: opts?.role ?? (isQa ? 'REVIEWER' : 'OPS_SUPER_ADMIN'),
          ...(isQa ? { staffRole: 'REVIEWER' as const, sessionId: QA_SESSION_ID, qaTenantIds: opts?.qaTenantIds } : {}),
          mfaVerified: true,
          iat: now - 5,
          exp: isQa ? now + 600 : now + 3600,
        },
        secret,
      ),
    )
  }

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('OPS_SESSION_SECRET', TEST_SECRET)
    vi.stubEnv('ACCESS_GATE_PASSWORD', 'ops-qa-gate-secret-password-2026')
    vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
    vi.stubEnv('OPS_QA_READONLY_EMAIL', 'qa.reviewer@opsqa.example')
    vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_ALLOWED)
    fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    const opsDb = createEntryDb(fx.appDriver, 'ops')
    const adminDb = createEntryDb(fx.appDriver, 'admin')
    dbMock.mockResolvedValue(opsDb)

    const allowedShort = toShortEntityRef(TENANT_ALLOWED, 'TNT')
    const secretShort = toShortEntityRef(TENANT_SECRET, 'TNT')

    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      SET LOCAL app.staff_id = '${ADMIN_ID}';
      SET LOCAL app.access_reason = 'seed ops qa isolation fixture';

      INSERT INTO user_account (id, email, display_name) VALUES
        ('${ADMIN_ID}', 'admin@opsqa.example', 'Platform Ops Admin'),
        ('${QA_REVIEWER_ID}', 'qa.reviewer@opsqa.example', 'QA Scoped Reviewer'),
        ('${OWNER_ALLOWED_ID}', 'owner@allowed.example', 'Allowed Owner'),
        ('${OWNER_SECRET_ID}', 'owner@secret.example', 'Secret Owner');

      INSERT INTO staff_account (user_id, role) VALUES
        ('${ADMIN_ID}', 'PLATFORM_ADMIN'),
        ('${QA_REVIEWER_ID}', 'REVIEWER');

      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_ALLOWED}', 'qa-allowed-export', 'QA Allowed Export Sdn Bhd', 'QA Allowed Export Sdn Bhd', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_SECRET}', 'secret-other-corp', 'Secret Other Corp Pte Ltd', 'Secret Other Corp Pte Ltd', 'VN', 'lighting', '1.0', 'ACTIVE');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_ALLOWED}', '${OWNER_ALLOWED_ID}', 'OWNER', 'ACTIVE'),
        ('${TENANT_SECRET}', '${OWNER_SECRET_ID}', 'OWNER', 'ACTIVE');

      INSERT INTO wallet (tenant_id, currency, created_by) VALUES
        ('${TENANT_ALLOWED}', 'USD', '${OWNER_ALLOWED_ID}'),
        ('${TENANT_SECRET}', 'VND', '${OWNER_SECRET_ID}');

      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, slip_storage_key, created_by) VALUES
        ('${TOPUP_ALLOWED_ID}', '${TENANT_ALLOWED}', 'USD', 'MANUAL', 42050, 'wallets/allowed/slip.pdf', '${OWNER_ALLOWED_ID}'),
        ('${TOPUP_SECRET_ID}', '${TENANT_SECRET}', 'VND', 'MANUAL', 750000, 'wallets/secret/slip.pdf', '${OWNER_SECRET_ID}');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'WIRE-ALLOWED-01', credited_by = '${ADMIN_ID}' WHERE id = '${TOPUP_ALLOWED_ID}';
      UPDATE topup SET status = 'CREDITED', bank_reference = 'WIRE-SECRET-01', credited_by = '${ADMIN_ID}' WHERE id = '${TOPUP_SECRET_ID}';

      INSERT INTO price_list (id, version, effective_from) VALUES ('${PRICE_LIST_ID}', 88, now());
      INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
        VALUES ('${PRICE_ITEM_ID}', '${PRICE_LIST_ID}', 3000, 'THIRD_PARTY', 'ops_qa_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5200);
      UPDATE price_list SET status = 'PUBLISHED', published_by = '${ADMIN_ID}' WHERE id = '${PRICE_LIST_ID}';

      INSERT INTO fx_rate (id, effective_date, quote_currency, rate, source)
        VALUES ('d9100000-0000-4000-8000-000000000703', CURRENT_DATE, 'VND', 25000, 'central-bank');

      INSERT INTO kyb_case (
        id, tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
        submitted_by, submitted_at, registry_check, risk_level, decided_by, decided_at, decision_reason
      ) VALUES
        ('${KYB_ALLOWED_ID}', '${TENANT_ALLOWED}', 'IN_REVIEW', 'MY', 'SSM-88001122', 'QA Allowed Export Sdn Bhd', 'Tan', 'KL', '${OWNER_ALLOWED_ID}', now() - interval '1 hour', 'MATCH', 'LOW', NULL, NULL, NULL),
        ('${KYB_SECRET_ID}', '${TENANT_SECRET}', 'NEEDS_INFO', 'VN', 'ERC-99887766', 'Secret Other Corp Pte Ltd', 'Nguyen', 'HCMC', '${OWNER_SECRET_ID}', now() - interval '2 hours', 'MISMATCH', 'HIGH', '${ADMIN_ID}', now() - interval '1 hour', 'Supplement customs certificate');

      INSERT INTO abuse_report (
        id, tenant_id, source, category, target_url, description, reporter_email, dedupe_key, status
      ) VALUES
        ('${REPORT_ALLOWED_ID}', '${TENANT_ALLOWED}', 'SITE_FOOTER', 'COPYRIGHT', 'https://qa-allowed-export.residential-agent.com/products/lamp', 'Allowed tenant copyright report', 'ip@brand.example', 'dedupe-allowed-001', 'NEW'),
        ('${REPORT_SECRET_ID}', '${TENANT_SECRET}', 'SITE_FOOTER', 'TRADEMARK', 'https://secret-other-corp.residential-agent.com/products/secret', 'Secret tenant trademark report', 'ip@other.example', 'dedupe-secret-002', 'NEW');

      INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, status, trigger_info, budget_micros, started_at) VALUES
        ('${TENANT_ALLOWED}', 'W4_INQUIRY', '1.0', 'FAILED', '{}'::jsonb, 1000000, now()),
        ('${TENANT_SECRET}', 'W4_INQUIRY', '1.0', 'FAILED', '{}'::jsonb, 1000000, now());

      INSERT INTO staff_action (
        staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key
      ) VALUES
        ('${ADMIN_ID}', '${TENANT_ALLOWED}', 'AUTOMATION_PAUSE', 'tenant', '${allowedShort}', '{"scope":"TENANT","targetIdentifier":"${allowedShort}"}'::jsonb, 'Allowed pause check', 'NORMAL', 'NONE', 'idem-pause-allowed-0001'),
        ('${ADMIN_ID}', '${TENANT_SECRET}', 'AUTOMATION_PAUSE', 'tenant', '${secretShort}', '{"scope":"TENANT","targetIdentifier":"${secretShort}"}'::jsonb, 'Secret pause check', 'NORMAL', 'NONE', 'idem-pause-secret-0002');

      INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, request_id, access_reason) VALUES
        ('${TENANT_ALLOWED}', 'STAFF', '${ADMIN_ID}', 'qa.allowed.audit_event', 'tenant', '${TENANT_ALLOWED}', 'req-allowed-1', 'Allowed audit check'),
        ('${TENANT_SECRET}', 'STAFF', '${ADMIN_ID}', 'qa.secret.audit_event', 'tenant', '${TENANT_SECRET}', 'req-secret-2', 'Secret audit check');
      COMMIT;
    `)

    await adminDb.asTenant({ tenantId: TENANT_ALLOWED, userId: OWNER_ALLOWED_ID, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO usage_charge (
           tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, user_id,
           price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros
         ) VALUES ($1::uuid, 'USD', 'usage-allowed-01', 'THIRD_PARTY', 'social.post', 'SOCIAL', $2::uuid, $3::uuid, $4::uuid, 1, 4000, 3000, 5200, 5200)`,
        [TENANT_ALLOWED, OWNER_ALLOWED_ID, PRICE_LIST_ID, PRICE_ITEM_ID],
      )
    })

    await adminDb.asTenant({ tenantId: TENANT_SECRET, userId: OWNER_SECRET_ID, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO usage_charge (
           tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, user_id,
           price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, fx_rate_id, fx_rate, amount_micros
         ) VALUES (
           $1::uuid, 'VND', 'usage-secret-01', 'THIRD_PARTY', 'social.post', 'SOCIAL', $2::uuid,
           $3::uuid, $4::uuid, 1, 4000, 3000, 5200, 'd9100000-0000-4000-8000-000000000703'::uuid, 25000, 130000000
         )`,
        [TENANT_SECRET, OWNER_SECRET_ID, PRICE_LIST_ID, PRICE_ITEM_ID],
      )
    })

    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_auth;
      SET LOCAL app.user_id = '${QA_REVIEWER_ID}';
      INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
      VALUES ('${QA_SESSION_ID}', '${QA_REVIEWER_ID}', 'OPS', sha256(convert_to('qa-ops-iso-token', 'UTF8')), 'EMAIL_CODE', now(), now() + interval '1 hour', now() + interval '2 hours');
      COMMIT;
    `)
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
    vi.unstubAllEnvs()
  })

  it('enforces qaTenantIds isolation across Ops APIs, repositories, compliance map, and /kyb + /metering pages', async () => {
    localeRef.value = 'en'
    await signCookie({ staffId: QA_REVIEWER_ID, email: 'qa.reviewer@opsqa.example', qaTenantIds: [TENANT_ALLOWED] })
    const opsDb = createEntryDb(fx.appDriver, 'ops')
    const { listOpsAbuseReportsFromDb, listOpsAuditLogsFromDb, listOpsTenantsFromDb, listRedactedOpsKybCasesFromDb, queryOpsTenantOverviewKpisFromDb } =
      await import('../../../packages/db-repositories/src/ops-platform-wiring.ts')

    // 0) Direct repository tenantIds isolation
    const scopedTenants = await listOpsTenantsFromDb(opsDb, { staffId: QA_REVIEWER_ID, tenantIds: [TENANT_ALLOWED] })
    expect(scopedTenants.map((t) => t.tenantId)).toEqual([TENANT_ALLOWED])
    const scopedReports = await listOpsAbuseReportsFromDb(opsDb, { staffId: QA_REVIEWER_ID, tenantIds: [TENANT_ALLOWED] })
    expect(scopedReports.map((r) => r.tenantId)).toEqual([TENANT_ALLOWED])
    const scopedAudits = await listOpsAuditLogsFromDb(opsDb, { staffId: QA_REVIEWER_ID, tenantIds: [TENANT_ALLOWED] })
    expect(scopedAudits.every((a) => a.tenantId === TENANT_ALLOWED)).toBe(true)
    expect(scopedAudits.some((a) => a.action === 'qa.allowed.audit_event')).toBe(true)
    expect(scopedAudits.some((a) => a.action === 'qa.secret.audit_event')).toBe(false)
    const scopedKyb = await listRedactedOpsKybCasesFromDb(opsDb, { staffId: QA_REVIEWER_ID, tenantIds: [TENANT_ALLOWED] })
    expect(scopedKyb.map((k) => k.tenantId)).toEqual([TENANT_ALLOWED])
    const scopedKpis = await queryOpsTenantOverviewKpisFromDb(opsDb, { staffId: QA_REVIEWER_ID, tenantIds: [TENANT_ALLOWED] })
    expect(scopedKpis).toMatchObject({ totalTenants: 1, pendingQueueCount: 2, failedWorkflowsToday: 1 })

    // 1) /api/ops/automation
    const autoRes = await getAutomation()
    expect(autoRes.status).toBe(200)
    const autoJson = await autoRes.json()
    expect(autoJson.canWrite).toBe(false)
    expect(autoJson.tenants.map((t: { tenantId: string }) => t.tenantId)).toEqual([TENANT_ALLOWED])
    expect(JSON.stringify(autoJson)).not.toContain(TENANT_SECRET)
    expect(JSON.stringify(autoJson)).not.toContain('secret-other-corp')
    expect(JSON.stringify(autoJson)).not.toContain(toShortEntityRef(TENANT_SECRET, 'TNT'))

    // 2) /api/ops/kyb/cases (list + cross-tenant caseId probe -> 404)
    const kybRes = await getKybCases(new Request(`${ORIGIN}/api/ops/kyb/cases`))
    expect(kybRes.status).toBe(200)
    const kybJson = await kybRes.json()
    expect(kybJson.canWrite).toBe(false)
    expect(kybJson.cases.map((c: { tenantId: string }) => c.tenantId)).toEqual([TENANT_ALLOWED])
    const crossKybRes = await getKybCases(new Request(`${ORIGIN}/api/ops/kyb/cases?caseId=${KYB_SECRET_ID}`))
    expect(crossKybRes.status).toBe(404)

    // 3) /api/ops/reports (list + cross-tenant tenantId filter -> empty)
    const repRes = await getReports(new Request(`${ORIGIN}/api/ops/reports`))
    expect(repRes.status).toBe(200)
    const repJson = await repRes.json()
    expect(repJson.reports.map((r: { tenantId: string }) => r.tenantId)).toEqual([TENANT_ALLOWED])
    const crossRepRes = await getReports(new Request(`${ORIGIN}/api/ops/reports?tenantId=${TENANT_SECRET}`))
    expect(crossRepRes.status).toBe(200)
    expect((await crossRepRes.json()).reports).toEqual([])

    // 4) /api/ops/tenants/overview
    const ovRes = await getTenantsOverview()
    expect(ovRes.status).toBe(200)
    const ovJson = await ovRes.json()
    expect(ovJson.overview).toMatchObject({
      totalTenants: 1,
      pendingQueueCount: 2,
      failedWorkflowsToday: 1,
    })

    // 5) /compliance-map loader
    const cmap = await loadComplianceMap()
    expect(cmap).not.toBeNull()
    expect(cmap?.complaints.map((c) => c.id)).toEqual([REPORT_ALLOWED_ID])
    expect(JSON.stringify(cmap?.complaints)).not.toContain('Secret Other Corp')

    // 6) SSR live /kyb and /metering pages via readOpsSectionFigures cookie-session qaTenantIds isolation
    for (const section of ['kyb', 'metering'] as const) {
      const html = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section }) }))
      expect(html, `/${section} leaked secret tenant name`).not.toContain('Secret Other Corp')
      expect(html, `/${section} leaked secret tenant slug`).not.toContain('secret-other-corp')
      expect(html).toContain('QA Allowed Export Sdn Bhd')
    }
  })

  it('renders real wallet balances, short tenant refs with zero raw UUIDs, and governance write controls for PLATFORM_ADMIN on live /tenants', async () => {
    localeRef.value = 'en'
    await signCookie({ staffId: ADMIN_ID, email: 'admin@opsqa.example', role: 'OPS_SUPER_ADMIN' })

    const tenantsHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'tenants' }) }))
    expect(tenantsHtml).toContain('QA Allowed Export Sdn Bhd')
    expect(tenantsHtml).toContain('Secret Other Corp Pte Ltd')
    expect(tenantsHtml).toContain('USD 420.49')
    expect(tenantsHtml).toContain('VND 749,870')
    expect(tenantsHtml).toContain('href="/tenants/qa-allowed-export"')
    expect(tenantsHtml).toContain('data-ops-emergency-tenant=')
    expect(tenantsHtml).not.toMatch(RAW_UUID_RE)

    // Non-writer REVIEWER (even without qaTenantIds) does not see Emergency offline button on live /tenants
    await signCookie({ staffId: QA_REVIEWER_ID, email: 'qa.reviewer@opsqa.example', role: 'OPS_RISK' })
    const reviewerTenantsHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'tenants' }) }))
    expect(reviewerTenantsHtml).toContain('USD 420.49')
    expect(reviewerTenantsHtml).not.toContain('data-ops-emergency-tenant')
  })

  it('persists live /trust-safety enforcement commits via POST /api/ops/enforcement and links live /kyb cases to /kyb/[shortCaseKey]', async () => {
    localeRef.value = 'en'
    await signCookie({ staffId: ADMIN_ID, email: 'admin@opsqa.example', role: 'OPS_SUPER_ADMIN' })

    const trustHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'trust-safety' }) }))
    expect(trustHtml).toContain('href="/enforcement"')
    expect(trustHtml).not.toMatch(RAW_UUID_RE)

    const inProcessFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const parsed = new URL(url, ORIGIN)
      const req = new Request(parsed.toString(), {
        method: init?.method ?? 'POST',
        headers: { origin: ORIGIN, ...(init?.headers as Record<string, string>) },
        body: init?.body,
      })
      return postEnforcement(req)
    }

    await commitOpsTrustSafetyEnforcement(
      {
        tenantUuid: TENANT_ALLOWED,
        reportId: REPORT_ALLOWED_ID,
        level: 'L1_WARNING',
        policyCode: 'COPYRIGHT',
        merchantNotice: 'Remove unauthorized copyrighted catalog imagery within 48 hours.',
        receiptRef: 'ENF-RCP-0001',
      },
      inProcessFetch,
    )

    const opsDb = createEntryDb(fx.appDriver, 'ops')
    const persisted = await opsDb.asPlatform({ staffId: ADMIN_ID, reason: 'verify persisted enforcement action' }, (tx) =>
      tx.query<{ kind: string; policy_code: string }>(
        'SELECT kind, policy_code FROM enforcement_action WHERE tenant_id = $1::uuid AND abuse_report_id = $2::uuid',
        [TENANT_ALLOWED, REPORT_ALLOWED_ID],
      ),
    )
    expect(persisted.rows).toEqual([{ kind: 'WARNING', policy_code: 'COPYRIGHT' }])

    const kybHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'kyb' }) }))
    const shortAllowedCase = toShortKybRef(KYB_ALLOWED_ID)
    expect(kybHtml).toContain(`href="/kyb/${shortAllowedCase}"`)
    expect(kybHtml).not.toContain('No active KYB case loaded')
  })
})
