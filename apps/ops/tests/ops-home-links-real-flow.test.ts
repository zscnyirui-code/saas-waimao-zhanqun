// @vitest-environment happy-dom
// I1-02 / I1-03 / I7-05：员工从首页点得到每个队列条目对应的处理页，也点得到没有侧栏入口的处置与返利页面。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import OpsHome from '../src/app/page'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-home-links-test-signing-secret-01'
const STAFF = 'e3000000-0000-4000-8000-000000000001'
const OWNER = 'a3000000-0000-4000-8000-000000000011'
const TENANT_A = 'a3000000-0000-4000-8000-000000000001'
const TENANT_B = 'b3000000-0000-4000-8000-000000000002'
const KYB_A = 'c3000000-0000-4000-8000-000000000001'
// 与 KYB_A 只差尾部：短码分别为 KYB-c3000000 与 KYB-d3000000，链接不能串到另一家商户
const KYB_B = 'd3000000-0000-4000-8000-000000000001'
const TICKET = 'f3000000-0000-4000-8000-000000000001'
const uid = (n: number) => `93000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const { getOpsDbMock, jar, localeState } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>(), localeState: { value: 'en' } }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => localeState.value, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    SET app.staff_id = '${STAFF}';
    SET app.access_reason = 'Seed home link test';
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ('${TENANT_A}', 'alpha', 'Alpha Lamp Sdn Bhd', 'Alpha Lamp', 'MY', 'lighting', '1.0', 'ACTIVE'),
      ('${TENANT_B}', 'beta', 'Beta Kettle Pte Ltd', 'Beta Kettle', 'SG', 'small_appliance', '1.0', 'ACTIVE');
    INSERT INTO user_account(id, email, display_name, email_verified_at) VALUES
      ('${STAFF}', 'staff@platform.example', 'Staff', now()), ('${OWNER}', 'owner@alpha.example', 'Owner', now());
    INSERT INTO staff_account(user_id, role) VALUES ('${STAFF}', 'PLATFORM_ADMIN');
    INSERT INTO membership(tenant_id, user_id, role, status) VALUES ('${TENANT_A}', '${OWNER}', 'OWNER', 'ACTIVE');
    INSERT INTO kyb_case(id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at) VALUES
      ('${KYB_A}', '${TENANT_A}', 'Alpha Lamp Sdn Bhd', 'MY', 'SSM-1', 'Lim Wei', 'Kuala Lumpur', 'IN_REVIEW', now() - interval '2 hours'),
      ('${KYB_B}', '${TENANT_B}', 'Beta Kettle Pte Ltd', 'SG', 'UEN-1', 'Tan Li', 'Singapore', 'IN_REVIEW', now() - interval '1 hour');
    INSERT INTO ticket(id, tenant_id, category, subject, opened_by) VALUES ('${TICKET}', '${TENANT_A}', 'SITE', 'Product page is blank', '${OWNER}');
    INSERT INTO abuse_report(tenant_id, source, category, target_url, description, dedupe_key, status)
      VALUES ('${TENANT_B}', 'SITE_FOOTER', 'FRAUD', 'https://beta.example/item', 'Reported listing', 'home-links-1', 'NEW');
    INSERT INTO data_subject_request(tenant_id, request_type, subject_kind, jurisdiction, requester_email, status, received_at, due_at)
      VALUES ('${TENANT_A}', 'ACCESS', 'BUYER', 'MY', 'buyer@example.test', 'RECEIVED', now(), now() + interval '30 days');
    SET ROLE app_user;
    SET app.tenant_id = '${TENANT_A}';
    SET app.user_id = '${OWNER}';
    INSERT INTO quote(id, tenant_id, kind, currency) VALUES ('${uid(31)}', '${TENANT_A}', 'QUOTE', 'USD');
    INSERT INTO quote_line(tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
      VALUES ('${TENANT_A}', '${uid(31)}', 'LED Floodlight', 10, 5000, 'MANUAL');
    UPDATE quote SET status = 'SENT', approved_by = '${OWNER}', valid_until = now() + interval '1 day',
      public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = '${uid(31)}';
    INSERT INTO quote_version(tenant_id, quote_id, document) VALUES ('${TENANT_A}', '${uid(31)}', '{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan(id, tenant_id, quote_id, currency, total_minor, milestones)
      VALUES ('${uid(41)}', '${TENANT_A}', '${uid(31)}', 'USD', 50000, '[{"seq":1,"kind":"CUSTOM","label":"Deposit","amount_minor":50000}]');
    INSERT INTO psp_connection(id, tenant_id, provider, adapter, connector_ref, connected_by)
      VALUES ('${uid(51)}', '${TENANT_A}', 'PAYPAL', 'HYPERSWITCH', 'home-conn', '${OWNER}');
    SET ROLE app_platform;
    INSERT INTO psp_capability(tenant_id, psp_connection_id, capability, status) VALUES ('${TENANT_A}', '${uid(51)}', 'PAYMENTS', 'ACTIVE');
    INSERT INTO payment_request(id, tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, currency, expires_at, idempotency_key)
      VALUES ('${uid(61)}', '${TENANT_A}', '${uid(41)}', '${uid(31)}', 1, 'PSP', '${uid(51)}', 'PAYPAL', 'USD', now() + interval '1 day', 'home-links-pr-0001');
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${uid(61)}';
    INSERT INTO dispute(tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at)
      VALUES ('${TENANT_A}', '${uid(61)}', 'PAYPAL', 'PP-HOME-1', 'USD', 25000, 'UNAUTHORIZED', now() + interval '10 days', now());
    RESET app.staff_id;
    RESET app.access_reason;
    RESET app.tenant_id;
    RESET app.user_id;
    RESET ROLE;
  `)
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: STAFF, email: 'staff@platform.example', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 }, SECRET),
  )
}, 180_000)

beforeEach(() => {
  localeState.value = 'en'
})
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const uniqueHrefs = (scope: Element | null, selector = 'a') => [...new Set([...(scope?.querySelectorAll(selector) ?? [])].map((a) => a.getAttribute('href')))]

describe('ops home: every queue item opens the page that handles it', () => {
  // 直接打开首页（不带 ?queue=），即员工登录后看到的样子
  it.each([
    ['kyb_verification', [`/kyb/${KYB_A}`, `/kyb/${KYB_B}`]],
    ['abuse_risk', ['/enforcement']],
    ['merchant_support', [`/tickets/${TICKET}?tenantId=${TENANT_A}`]],
    ['chargeback_dispute', ['/chargeback-cases']],
    ['privacy_compliance', ['/dsar-workflow']],
  ])('%s items link to %j', async (queue, expected) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const page = await OpsHome({})
    const host = document.createElement('div')
    document.body.append(host)
    const root: Root = createRoot(host)
    try {
      await act(async () => root.render(h('div', null, page)))
      await act(async () => host.querySelector<HTMLButtonElement>(`[data-five-queue-tab="${queue}"]`)?.click())
      const panel = host.querySelector(`[data-five-queue-active="${queue}"]`)
      expect(uniqueHrefs(panel, 'td a')).toEqual(expected)
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })
})

describe('ops home: pages without a sidebar entry are reachable', () => {
  it.each(['en', 'zh-CN'])('links to them with a readable name (%s)', async (locale) => {
    localeState.value = locale
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(await OpsHome({}))
    const main = host.querySelector('#main')
    for (const href of ['/tickets', '/enforcement', '/automation-control', '/wallet-metering', '/commissions', '/referrals']) {
      const link = main?.querySelector(`a[href="${href}"]`)
      expect(link, `the home page has no link to ${href}`).toBeTruthy()
      const text = link?.textContent?.trim() ?? ''
      expect(text.length, `the link to ${href} has no text`).toBeGreaterThan(1)
      expect(/[\u4e00-\u9fff]/.test(text), `the link to ${href} is in the wrong language: ${text}`).toBe(locale === 'zh-CN')
    }
  })
})
