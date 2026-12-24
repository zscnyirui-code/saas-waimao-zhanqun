// OPS:/[section] & OPS-ALL-PAGES-LIVE-PG：连接真库时全部 11 个核心 /[section] 与 5 个扩展 /[section] 模块在中英双语下零「待接入 / Pending connection / Pending API connection / 接口待接入」占位，且真实查询 platform_knowledge / kyb_case / enforcement_action / data_subject_request / tenant+deletion_record / announcement / dispute 并执行 QA 会话租户隔离。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import OpsSectionPage from '../src/app/[section]/page'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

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

const CORE_SECTIONS = [
  'tenants',
  'trust-safety',
  'kyb',
  'audit',
  'metering',
  'model-gateway',
  'compliance',
  'knowledge',
  'observability',
  'feature-flags',
  'staff',
] as const

const EXTENDED_SECTIONS = ['appeals', 'chargebacks', 'dsar', 'offboarding', 'notices'] as const

const PENDING_PLACEHOLDER_RE = /pending connection|pending api connection|待接入|接口待接入/i
const CJK_RE = /[\u4e00-\u9fff]/
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const ADMIN_ID = 'e8800000-0000-4000-8000-000000000001'
const REVIEWER_ID = 'e8800000-0000-4000-8000-000000000002'
const MERCHANT_ALPHA_ID = 'u8800000-0000-4000-8000-000000000011'.replace('u', 'a')
const TENANT_ALPHA = 'a8800000-0000-4000-8000-000000000101'
const TENANT_BETA = 'b8800000-0000-4000-8000-000000000202'
const TENANT_CLOSED = 'c8800000-0000-4000-8000-000000000303'
const KYB_ALPHA_ID = 'd8800000-0000-4000-8000-000000000401'
const KYB_BETA_ID = 'd8800000-0000-4000-8000-000000000402'
const STAFF_ACTION_ALPHA = 'f8800000-0000-4000-8000-000000000501'
const ENFORCEMENT_ALPHA = 'f8800000-0000-4000-8000-000000000601'
const DSAR_ALPHA = 'f8800000-0000-4000-8000-000000000701'
const DSAR_BETA = 'f8800000-0000-4000-8000-000000000702'
const NOTICE_ID = 'f8800000-0000-4000-8000-000000000801'
const QUOTE_ALPHA = 'f8800000-0000-4000-8000-000000000901'
const PLAN_ALPHA = 'f8800000-0000-4000-8000-000000000902'
const PSP_ALPHA = 'f8800000-0000-4000-8000-000000000903'
const PAYREQ_ALPHA = 'f8800000-0000-4000-8000-000000000904'
const DISPUTE_ALPHA = 'f8800000-0000-4000-8000-000000000905'
const QA_SESSION_ID = 'f8800000-0000-4000-8000-000000000999'
const TEST_SECRET = 'ops-all-section-live-pg-signing-secret-2026'

let fx: TestDb

async function signStaffCookie(opts?: { staffId?: string; email?: string; qaTenantIds?: readonly string[] }) {
  const now = Math.floor(Date.now() / 1000)
  const isQa = Boolean(opts?.qaTenantIds)
  const secret = resolveOpsSessionSecret() as string
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      {
        staffId: opts?.staffId ?? ADMIN_ID,
        email: opts?.email ?? 'admin@allsection.example',
        role: isQa ? 'REVIEWER' : 'OPS_SUPER_ADMIN',
        ...(isQa ? { sessionId: QA_SESSION_ID, qaTenantIds: opts?.qaTenantIds } : {}),
        mfaVerified: true,
        iat: now - 5,
        exp: isQa ? now + 600 : now + 3600,
      },
      secret,
    ),
  )
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_SESSION_SECRET', TEST_SECRET)
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))

  await createEntryDb(fx.appDriver, 'ops').asPlatform(
    { staffId: '00000000-0000-4000-8000-000000000000', reason: 'seed staff for all-sections live pg test' },
    async (tx) => {
      await tx.query(
        `INSERT INTO user_account (id, email, display_name) VALUES
          ($1, 'admin@allsection.example', 'All Section Admin'),
          ($2, 'reviewer@allsection.example', 'Independent Reviewer'),
          ($3, 'owner@alpha-merchant.example', 'Alpha Owner')`,
        [ADMIN_ID, REVIEWER_ID, MERCHANT_ALPHA_ID],
      )
      await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'REVIEWER')`, [ADMIN_ID, REVIEWER_ID])
    },
  )

  await signStaffCookie()
}, 180_000)

afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/[section] & OPS-ALL-PAGES-LIVE-PG · complete live PostgreSQL coverage', () => {
  it('renders zero pending connection placeholders across all 11 core and 5 extended /[section] pages on an empty connected database in both en and zh-CN', async () => {
    await signStaffCookie()

    for (const locale of ['en', 'zh-CN'] as const) {
      localeRef.value = locale
      for (const section of [...CORE_SECTIONS, ...EXTENDED_SECTIONS]) {
        const html = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section }) }))
        expect(html, `${locale} /${section} leaked pending placeholder`).not.toMatch(PENDING_PLACEHOLDER_RE)
        expect(html, `${locale} /${section} missing signed-in staff header`).toContain('admin@allsection.example')
        if (locale === 'en') {
          expect(html, `en /${section} leaked CJK characters`).not.toMatch(CJK_RE)
        }
      }
    }
  })

  it('loads real PostgreSQL records across /knowledge, /kyb, /appeals, /dsar, /offboarding, /notices, and /chargebacks and enforces QA tenant session isolation', async () => {
    await fx.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${ADMIN_ID}';
      SET app.access_reason = 'seed live section records';

      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_ALPHA}', 'alpha-lighting', 'Alpha Lighting Sdn Bhd', 'Alpha Lighting', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_BETA}', 'beta-machinery', 'Beta Machinery Pte Ltd', 'Beta Machinery', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_CLOSED}', 'closed-export', 'Closed Export Co Ltd', 'Closed Export', 'MY', 'lighting', '1.0', 'CLOSED');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_ALPHA}', '${MERCHANT_ALPHA_ID}', 'OWNER', 'ACTIVE');

      INSERT INTO platform_knowledge (kind, entry_key, locale, title, content, source_ref, source_updated_on, review_due_on)
      VALUES ('CERT_RULE', 'eu.ce.lvd.2026', 'en', 'EU Low Voltage Directive CE Marking', 'Technical file required.', 'OJ-L-96-357', '2026-06-01', '2027-06-01');

      INSERT INTO kyb_case (
        id, tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
        submitted_by, submitted_at, registry_check, risk_level, decided_by, decided_at, decision_reason
      ) VALUES (
        '${KYB_ALPHA_ID}', '${TENANT_ALPHA}', 'NEEDS_INFO', 'MY', 'SSM-202601001', 'Alpha Lighting Sdn Bhd', 'Tan Wei', 'Kuala Lumpur',
        '${MERCHANT_ALPHA_ID}', now() - interval '2 hours', 'MATCH', 'MEDIUM', '${ADMIN_ID}', now() - interval '1 hour', 'Upload customs invoice'
      );

      INSERT INTO kyb_case (
        id, tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
        submitted_by, submitted_at, registry_check, risk_level
      ) VALUES (
        '${KYB_BETA_ID}', '${TENANT_BETA}', 'IN_REVIEW', 'SG', 'UEN-20269988', 'Beta Machinery Pte Ltd', 'Lim Jun', 'Singapore',
        '${MERCHANT_ALPHA_ID}', now() - interval '3 hours', 'MISMATCH', 'HIGH'
      );

      INSERT INTO sanction_screening (
        tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key, status, completed_at
      ) VALUES (
        '${TENANT_ALPHA}', '${KYB_ALPHA_ID}', 1, 'COMPANY', 'Alpha Lighting Sdn Bhd', 'opensanctions', 'v1', 'idem-kyb-sanc-alpha-01', 'POTENTIAL_MATCH', now()
      );

      INSERT INTO staff_action (
        id, staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key
      ) VALUES (
        '${STAFF_ACTION_ALPHA}', '${ADMIN_ID}', '${TENANT_ALPHA}', 'ENFORCEMENT_WARNING', 'site', 'alpha-lighting.residential-agent.com',
        'Verified trademark policy warning', 'NORMAL', 'NONE', 'idem-enf-warn-alpha-0001'
      );

      INSERT INTO enforcement_action (
        id, tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by
      ) VALUES (
        '${ENFORCEMENT_ALPHA}', '${TENANT_ALPHA}', 'WARNING', 'TRADEMARK', '${STAFF_ACTION_ALPHA}',
        'Remove unauthorized brand mark within 48 hours.', '${ADMIN_ID}'
      );

      SET ROLE app_user;
      SET app.tenant_id = '${TENANT_ALPHA}';
      SET app.user_id = '${MERCHANT_ALPHA_ID}';

      UPDATE enforcement_action
         SET appeal_text = 'Authorized distributor certificate has been uploaded for independent review.',
             appeal_submitted_by = '${MERCHANT_ALPHA_ID}'
       WHERE id = '${ENFORCEMENT_ALPHA}';

      INSERT INTO quote (id, tenant_id, kind, currency) VALUES ('${QUOTE_ALPHA}', '${TENANT_ALPHA}', 'QUOTE', 'USD');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
      VALUES ('${TENANT_ALPHA}', '${QUOTE_ALPHA}', 'Industrial LED Driver', 10, 4000, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${MERCHANT_ALPHA_ID}', valid_until = now() + interval '3 days',
        public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = '${QUOTE_ALPHA}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${TENANT_ALPHA}', '${QUOTE_ALPHA}', '{}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones)
      VALUES ('${PLAN_ALPHA}', '${TENANT_ALPHA}', '${QUOTE_ALPHA}', 'USD', 40000, '[{"seq":1,"kind":"CUSTOM","label":"Deposit","amount_minor":40000}]');
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, connector_ref, connected_by)
      VALUES ('${PSP_ALPHA}', '${TENANT_ALPHA}', 'PAYPAL', 'HYPERSWITCH', 'alpha-pp-conn', '${MERCHANT_ALPHA_ID}');

      SET ROLE app_platform;
      SET app.staff_id = '${ADMIN_ID}';
      SET app.access_reason = 'seed platform compliance and dispute records';

      INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES ('${TENANT_ALPHA}', '${PSP_ALPHA}', 'PAYMENTS', 'ACTIVE');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, currency, expires_at, idempotency_key)
      VALUES ('${PAYREQ_ALPHA}', '${TENANT_ALPHA}', '${PLAN_ALPHA}', '${QUOTE_ALPHA}', 1, 'PSP', '${PSP_ALPHA}', 'PAYPAL', 'USD', now() + interval '2 days', 'idem-payreq-alpha-0001');
      UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${PAYREQ_ALPHA}';
      INSERT INTO dispute (id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at)
      VALUES ('${DISPUTE_ALPHA}', '${TENANT_ALPHA}', '${PAYREQ_ALPHA}', 'PAYPAL', 'PP-DISP-ALPHA-01', 'USD', 18000, 'ITEM_NOT_RECEIVED', now() + interval '7 days', now());

      INSERT INTO data_subject_request (id, tenant_id, request_type, subject_kind, jurisdiction, requester_name, requester_email, details, idempotency_key)
      VALUES
        ('${DSAR_ALPHA}', '${TENANT_ALPHA}', 'ERASURE', 'BUYER', 'DE', 'ukas Buyer', 'lukas.buyer@example.de', 'Erase buyer inquiry history', 'idem-dsar-alpha-0001'),
        ('${DSAR_BETA}', '${TENANT_BETA}', 'ACCESS', 'BUYER', 'US', 'Mia Buyer', 'mia.buyer@example.us', 'Export inquiry copy', 'idem-dsar-beta-0002');

      INSERT INTO official_request (tenant_id, authority, jurisdiction, request_type, reference_no, received_via, summary, status)
      VALUES ('${TENANT_CLOSED}', 'MCMC Cyber Compliance', 'MY', 'DATA_PRESERVATION', 'MCMC-HOLD-2026-88', 'PORTAL', 'Statutory preservation order active', 'RECEIVED');

      INSERT INTO announcement (id, title, body, audience, created_by)
      VALUES (
        '${NOTICE_ID}',
        '{"zh-CN":"网关升级维护公告","en":"Gateway Maintenance Window"}',
        '{"zh-CN":"平台将于吉隆坡时间凌晨进行无感网关切换。","en":"Zero-downtime gateway failover maintenance window in UTC+8."}',
        'ALL',
        '${ADMIN_ID}'
      );
      UPDATE announcement SET status = 'PUBLISHED', published_by = '${ADMIN_ID}' WHERE id = '${NOTICE_ID}';

      SET ROLE app_auth;
      SET app.user_id = '${REVIEWER_ID}';
      INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
      VALUES ('${QA_SESSION_ID}', '${REVIEWER_ID}', 'OPS', sha256(convert_to('qa-sec-token', 'UTF8')), 'EMAIL_CODE', now(), now() + interval '1 hour', now() + interval '2 hours');

      RESET app.tenant_id;
      RESET app.user_id;
      RESET app.staff_id;
      RESET app.access_reason;
      RESET ROLE;
    `)

    localeRef.value = 'en'
    await signStaffCookie({ staffId: REVIEWER_ID, email: 'reviewer@allsection.example' })

    const knowledgeHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'knowledge' }) }))
    expect(knowledgeHtml).toContain('EU Low Voltage Directive CE Marking')
    expect(knowledgeHtml).toContain('eu.ce.lvd.2026')
    expect(knowledgeHtml).toContain('OJ-L-96-357')
    expect(knowledgeHtml).not.toMatch(PENDING_PLACEHOLDER_RE)
    expect(knowledgeHtml).not.toMatch(RAW_UUID_RE)

    const kybHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'kyb' }) }))
    expect(kybHtml).toContain('Alpha Lighting Sdn Bhd')
    expect(kybHtml).toContain('Beta Machinery Pte Ltd')
    expect(kybHtml).toContain('MATCH / POTENTIAL_MATCH')
    expect(kybHtml).toContain('PAYPAL · USD 180.00')
    expect(kybHtml).not.toMatch(PENDING_PLACEHOLDER_RE)
    expect(kybHtml).not.toMatch(RAW_UUID_RE)

    const appealsHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'appeals' }) }))
    expect(appealsHtml).toContain('data-ops-extended-section="appeals"')
    expect(appealsHtml).toContain('Alpha Lighting Sdn Bhd')
    expect(appealsHtml).toContain('Authorized distributor certificate has been uploaded for independent review.')
    expect(appealsHtml).not.toMatch(PENDING_PLACEHOLDER_RE)
    expect(appealsHtml).not.toMatch(RAW_UUID_RE)

    const dsarHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'dsar' }) }))
    expect(dsarHtml).toContain('data-ops-extended-section="dsar"')
    expect(dsarHtml).toContain('Alpha Lighting Sdn Bhd')
    expect(dsarHtml).toContain('Beta Machinery Pte Ltd')
    expect(dsarHtml).toContain('luk***@example.de')
    expect(dsarHtml).not.toContain('lukas.buyer@example.de')
    expect(dsarHtml).not.toMatch(PENDING_PLACEHOLDER_RE)
    expect(dsarHtml).not.toMatch(RAW_UUID_RE)

    const offboardingHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'offboarding' }) }))
    expect(offboardingHtml).toContain('data-ops-extended-section="offboarding"')
    expect(offboardingHtml).toContain('Closed Export Co Ltd')
    expect(offboardingHtml).toContain('MCMC-HOLD-2026-88')
    expect(offboardingHtml).not.toMatch(PENDING_PLACEHOLDER_RE)
    expect(offboardingHtml).not.toMatch(RAW_UUID_RE)

    const noticesHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'notices' }) }))
    expect(noticesHtml).toContain('data-ops-extended-section="notices"')
    expect(noticesHtml).toContain('Gateway Maintenance Window')
    expect(noticesHtml).not.toMatch(PENDING_PLACEHOLDER_RE)
    expect(noticesHtml).not.toMatch(RAW_UUID_RE)

    const chargebacksHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'chargebacks' }) }))
    expect(chargebacksHtml).toContain('1 open payment disputes (1 total stored in PostgreSQL)')
    expect(chargebacksHtml).not.toMatch(PENDING_PLACEHOLDER_RE)
    expect(chargebacksHtml).not.toMatch(RAW_UUID_RE)

    // QA tenant-scoped session: sees TENANT_ALPHA only, zero TENANT_BETA or TENANT_CLOSED cross-tenant leakage
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
    vi.stubEnv('OPS_QA_READONLY_EMAIL', 'reviewer@allsection.example')
    vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-gate-secret-2026')
    vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_ALPHA)
    await signStaffCookie({
      staffId: REVIEWER_ID,
      email: 'reviewer@allsection.example',
      qaTenantIds: [TENANT_ALPHA],
    })

    const scopedTenantsHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'tenants' }) }))
    expect(scopedTenantsHtml).toContain('Alpha Lighting Sdn Bhd')
    expect(scopedTenantsHtml).not.toContain('Beta Machinery Pte Ltd')
    expect(scopedTenantsHtml).not.toContain('Closed Export Co Ltd')

    const scopedKybHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'kyb' }) }))
    expect(scopedKybHtml).toContain('Alpha Lighting Sdn Bhd')
    expect(scopedKybHtml).not.toContain('Beta Machinery Pte Ltd')

    const scopedDsarHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'dsar' }) }))
    expect(scopedDsarHtml).toContain('Alpha Lighting Sdn Bhd')
    expect(scopedDsarHtml).not.toContain('Beta Machinery Pte Ltd')
    expect(scopedDsarHtml).not.toContain('mia***@example.us')

    const scopedOffboardingHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'offboarding' }) }))
    expect(scopedOffboardingHtml).not.toContain('Closed Export Co Ltd')
    expect(scopedOffboardingHtml).not.toMatch(PENDING_PLACEHOLDER_RE)
  })
})
