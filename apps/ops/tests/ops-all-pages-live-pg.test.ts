// OPS-ALL-PAGES-LIVE-PG：连接真库时运营台静态路由页面与其读接口都读真实数据（零 SQL 错误），首页的数字等于数据库。
// /appeals、/notices、/offboarding、/tenant-offboard、/kyb、/dsar-workflow 不在本测试范围；/[section] 见 track3-ops-section-all-live-pg。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const { jar, dbMock, localeRef } = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  dbMock: vi.fn(),
  localeRef: { value: 'en' as 'en' | 'zh-CN' },
}))

vi.mock('next/navigation', async (orig) => ({
  ...(await orig<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }) }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => () => (localeRef.value === 'en' ? 'Skip to content' : '跳到正文'),
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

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
const TICKET_ALPHA = 'f8800000-0000-4000-8000-000000000a01'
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
  const real = fx.appDriver
  const spyDriver = new Proxy(real, {
    get(target, prop) {
      const value = Reflect.get(target, prop)
      if (prop !== 'transaction') return typeof value === 'function' ? value.bind(target) : value
      return (fn: (q: unknown) => Promise<unknown>, ...rest: unknown[]) =>
        (value as (...a: unknown[]) => Promise<unknown>).call(
          target,
          (q: { query: (t: string, p?: unknown[]) => Promise<unknown> }) =>
            fn({
              ...q,
              query: (text: string, params?: unknown[]) =>
                q.query(text, params).catch((err: Error) => {
                  sqlErrors.push(`${err.message} :: ${text.replace(/\s+/g, ' ').slice(0, 200)}`)
                  throw err
                }),
            }),
          ...rest,
        )
    },
  })
  dbMock.mockResolvedValue(createEntryDb(spyDriver, 'ops'))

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

const sqlErrors: string[] = []

// [路由, 模块, 路由参数, 页面上必须出现的真库内容]
const PAGES = [
  ['/', '../src/app/page', {}, 'Beta Machinery Pte Ltd'],
  ['/automation-control', '../src/app/automation-control/page', {}, 'admin@allsection.example'],
  ['/chargeback-cases', '../src/app/chargeback-cases/page', {}, 'PP-DISP-ALPHA-01'],
  ['/commissions', '../src/app/commissions/page', {}, 'VERIFIED · DISABLED'],
  ['/compliance-map', '../src/app/compliance-map/page', {}, 'a.example/photo'],
  ['/compliance-registry', '../src/app/compliance-registry/page', {}, 'OPS_SUPER_ADMIN'],
  ['/dev-status', '../src/app/dev-status/page', {}, 'Connected'],
  ['/enforcement', '../src/app/enforcement/page', {}, 'Remove unauthorized brand mark'],
  ['/notice-authority', '../src/app/notice-authority/page', {}, 'OPS_SUPER_ADMIN'],
  ['/referrals', '../src/app/referrals/page', {}, 'Initial value'],
  ['/staff-audit', '../src/app/staff-audit/page', {}, 'Verified trademark policy warning'],
  ['/tenant-directory', '../src/app/tenant-directory/page', {}, 'OPS_SUPER_ADMIN'],
  ['/wallet-metering', '../src/app/wallet-metering/page', {}, 'admin@allsection.example'],
  ['/tenants/:id', '../src/app/tenants/[tenantId]/page', { tenantId: TENANT_ALPHA }, 'Alpha Lighting Sdn Bhd'],
  ['/tickets/:id', '../src/app/tickets/[ticketId]/page', { ticketId: TICKET_ALPHA }, 'Custom domain does not verify'],
] as const

// 客户端工作台挂载后读的接口：[接口, 模块, 返回里必须出现的真库内容]
const APIS = [
  ['automation', () => import('../src/app/api/ops/automation/route'), 'Beta Machinery'],
  ['audit?view=staff', () => import('../src/app/api/ops/audit/route'), 'Verified trademark policy warning'],
  ['chargeback-cases', () => import('../src/app/api/ops/chargeback-cases/route'), 'PP-DISP-ALPHA-01'],
  ['compliance-registry', () => import('../src/app/api/ops/compliance-registry/route'), 'ABUSE_REPORT_PII'],
  ['enforcement', () => import('../src/app/api/ops/enforcement/route'), 'Beta Machinery'],
  ['notice-authority/snapshot', () => import('../src/app/api/ops/notice-authority/snapshot/route'), 'MCMC-HOLD-2026-88'],
  ['queues?queue=billing-dispute', () => import('../src/app/api/ops/queues/route'), 'Custom domain does not verify'],
  ['reports', () => import('../src/app/api/ops/reports/route'), 'a.example/brand'],
  ['staff', () => import('../src/app/api/ops/staff/route'), 'reviewer@allsection.example'],
  ['tenants', () => import('../src/app/api/ops/tenants/route'), 'Closed Export'],
  ['wallet-metering', () => import('../src/app/api/ops/wallet-metering/route'), 'BANK-2'],
  ['wallet-metering/price-lists', () => import('../src/app/api/ops/wallet-metering/price-lists/route'), 'kyb_verify_unit'],
  ['wallet-metering/topups', () => import('../src/app/api/ops/wallet-metering/topups/route'), 'REF-1'],
] as const

const get = async (load: (typeof APIS)[number][1] | (() => Promise<{ GET: (req: Request) => Promise<Response> }>), api: string) => {
  const mod = (await load()) as unknown as { GET: (req: Request) => Promise<Response> }
  const res = await mod.GET(new Request(`http://localhost/api/ops/${api}`, { headers: { cookie: `${OPS_SESSION_COOKIE}=${jar.get(OPS_SESSION_COOKIE)}` } }))
  return { status: res.status, body: await res.text() }
}

describe('OPS-ALL-PAGES-LIVE-PG · Ops pages on real PostgreSQL', () => {
  beforeAll(async () => {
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

      SET ROLE app_platform;
      SET app.staff_id = '${ADMIN_ID}';
      INSERT INTO ticket (id, tenant_id, category, priority, subject, source, opened_by)
        VALUES ('${TICKET_ALPHA}', '${TENANT_ALPHA}', 'DOMAIN', 'HIGH', 'Custom domain does not verify', 'ADMIN', '${MERCHANT_ALPHA_ID}');

      INSERT INTO wallet (tenant_id, currency) VALUES ('${TENANT_ALPHA}', 'USD'), ('${TENANT_BETA}', 'MYR');
      INSERT INTO topup (tenant_id, currency, method, amount_minor, note) VALUES ('${TENANT_ALPHA}', 'USD', 'MANUAL', 50000, 'REF-1');
      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, note) VALUES ('f8800000-0000-4000-8000-000000000b01', '${TENANT_BETA}', 'MYR', 'MANUAL', 70000, 'REF-2');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'BANK-2', credited_by = '${ADMIN_ID}' WHERE id = 'f8800000-0000-4000-8000-000000000b01';
      INSERT INTO price_list (id, version, markup_bps, effective_from) VALUES ('f8800000-0000-4000-8000-000000000b02', 9101, 2500, now());
      INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros) VALUES ('f8800000-0000-4000-8000-000000000b02', 2500, 'THIRD_PARTY', 'kyb_verify_unit', 'COUNT', 'KYB_CHECK', 10000000, 12500000);
      UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = '${ADMIN_ID}' WHERE id = 'f8800000-0000-4000-8000-000000000b02';
      INSERT INTO abuse_report(source, category, target_url, description) VALUES ('STAFF','TRADEMARK','https://a.example/brand','Brand copied');
      INSERT INTO abuse_report(tenant_id, source, category, target_url, description) VALUES ('${TENANT_ALPHA}','STAFF','COPYRIGHT','https://a.example/photo','Copied product photographs');

      INSERT INTO inquiry (tenant_id, channel, message, created_at) VALUES
        ('${TENANT_ALPHA}', 'WEB_FORM', 'today', (date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') + interval '1 hour') AT TIME ZONE 'Asia/Kuala_Lumpur'),
        ('${TENANT_ALPHA}', 'WEB_FORM', 'yesterday', (date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '1 hour') AT TIME ZONE 'Asia/Kuala_Lumpur');
      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, note) VALUES ('f8800000-0000-4000-8000-000000000b03', '${TENANT_ALPHA}', 'USD', 'MANUAL', 100000, 'REF-3');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'BANK-3', credited_by = '${ADMIN_ID}' WHERE id = 'f8800000-0000-4000-8000-000000000b03';
      INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros, created_at)
        SELECT '${TENANT_ALPHA}', 'USD', 'walk-' || d.k, 'THIRD_PARTY', 'kyb.verify', i.price_list_id, i.id, 4, d.cost, 2500, 50000000, 50000000,
               (date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') + d.off) AT TIME ZONE 'Asia/Kuala_Lumpur'
          FROM price_item i, (VALUES ('today', 40000000::bigint, interval '1 hour')) AS d(k, cost, off)
         WHERE i.code = 'kyb_verify_unit';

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

    await signStaffCookie()
  })

  it('opens every page on the stored records in en and zh-CN with no failing SQL', async () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      localeRef.value = locale
      for (const [route, path, params, expected] of PAGES) {
        const mod = await import(path)
        const html = renderToStaticMarkup(await mod.default({ params: Promise.resolve(params), searchParams: Promise.resolve({}) }))
        if (locale === 'en') expect(html, route).toContain(expected)
        expect(html, `${locale} ${route}`).toContain('<main')
        expect(sqlErrors, `${locale} ${route}`).toEqual([])
      }
    }
  }, 120_000)

  it('answers every read API with the stored records', async () => {
    for (const [api, load, expected] of APIS) {
      const res = await get(load, api)
      expect(res.status, api).toBe(200)
      expect(res.body, api).toContain(expected)
      expect(sqlErrors, api).toEqual([])
    }
  }, 120_000)

  it('shows home figures that equal the database', async () => {
    const data = await loadOpsLiveSectionData('overview')
    expect(data.overviewMetrics?.activeTenantsCount).toBe(2)
    expect(data.overviewMetrics?.inquiriesTodayCount).toBe(1)
    const counts = data.overviewMetrics?.queueCounts
    expect(counts).toEqual({ kyb: 2, 'trust-safety': 2, 'billing-dispute': 1, 'high-risk-payout': 1, 'compliance-dsar': 2 })
    expect(data.overviewMetrics?.modelCostTodayUsd).toBe('$40.00')
  })
})
