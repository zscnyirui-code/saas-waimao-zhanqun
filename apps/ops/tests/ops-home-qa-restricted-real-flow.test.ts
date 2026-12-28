// @vitest-environment happy-dom
// I1-02 / 租户隔离：受限的 QA 只读会话打开运营台首页，只看得到名单内商户的队列条目、链接和数字；
// 普通员工照常看到全部；名单为空时什么都看不到。
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { makeShortCode } from '../../admin/src/app/settings/verification/verification-model'
import OpsHome from '../src/app/page'
import { OPS_SESSION_COOKIE, type OpsStaffSession, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-home-qa-restricted-signing-secret-01'
const ADMIN = 'e3000000-0000-4000-8000-000000000001'
const REVIEWER = 'e3000000-0000-4000-8000-000000000002'
const REVIEWER_EMAIL = 'qa@platform.example'

// 甲每种单据 1 条、乙每种 2 条，所以“只看甲 / 只看乙 / 全部”的数字各不相同（1 / 2 / 3）；
// KYB 每家商户只有一份，数字是 1 / 1 / 2，靠条目短码区分
const A = { key: 'a', tenant: 'a3000000-0000-4000-8000-000000000001', owner: 'a3000000-0000-4000-8000-000000000011', name: 'Alpha Lamp', rows: [1] }
const B = { key: 'b', tenant: 'b3000000-0000-4000-8000-000000000002', owner: 'b3000000-0000-4000-8000-000000000012', name: 'Beta Kettle', rows: [1, 2] }
type Merchant = typeof A

// 单据 ID 的前 8 位和后 6 位都带商户和种类，页面上的短码因此能认出属于谁；企业验证用商户页面上的同一个编号（KYB-XXXXXX）
const KIND = { kyb: 1, abuse: 2, ticket: 3, dispute: 4, dsar: 5, quote: 6, plan: 7, request: 8, psp: 9 } as const
const idOf = (m: Merchant, kind: keyof typeof KIND, n: number) => `${m.key}${KIND[kind]}00000${n}-0000-4000-8000-000000${m.key}${KIND[kind]}000${n}`
const short = (id: string) => id.slice(0, 8)
const ticketRef = (id: string) => `TKT-${id.slice(-6).toUpperCase()}`

const { getOpsDbMock, jar, sessionOverride } = vi.hoisted(() => ({
  getOpsDbMock: vi.fn(),
  jar: new Map<string, string>(),
  sessionOverride: { value: null as unknown },
}))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))
// 默认走真实的 Cookie 验签；只有“名单为空”那条用例直接给出会话
vi.mock('@/server/ops-api-http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/ops-api-http')>()
  return { ...actual, currentOpsCookieSession: async () => sessionOverride.value ?? actual.currentOpsCookieSession() }
})

let tdb: TestDb
let sessionId = ''

function merchantSql(m: Merchant): string {
  const each = (fn: (n: number) => string) => m.rows.map(fn).join('\n')
  const costMicros = m === A ? 1_600_000 : 2_000_000
  const priceMicros = (costMicros * 5) / 4
  return `
    SET ROLE app_platform;
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${m.tenant}', 'shop-${m.key}', '${m.name} Ltd', '${m.name}', 'MY', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account(id, email, display_name, email_verified_at) VALUES ('${m.owner}', 'owner@shop-${m.key}.example', 'Owner', now());
    INSERT INTO membership(tenant_id, user_id, role, status) VALUES ('${m.tenant}', '${m.owner}', 'OWNER', 'ACTIVE');
    INSERT INTO wallet(tenant_id, currency) VALUES ('${m.tenant}', 'USD');
    INSERT INTO topup(id, tenant_id, currency, method, amount_minor) VALUES ('${m.key}f000001-0000-4000-8000-000000000001', '${m.tenant}', 'USD', 'MANUAL', 5000);
    UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-${m.key}', credited_by = '${ADMIN}' WHERE tenant_id = '${m.tenant}';
    INSERT INTO kyb_case(id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at)
      VALUES ('${idOf(m, 'kyb', 1)}', '${m.tenant}', '${m.name} Ltd', 'MY', 'REG-${m.key}', 'Lim Wei', 'Kuala Lumpur', 'IN_REVIEW', now());
    ${each(
      (n) => `
    INSERT INTO ticket(id, tenant_id, category, subject, opened_by) VALUES ('${idOf(m, 'ticket', n)}', '${m.tenant}', 'SITE', '${m.name} ticket', '${m.owner}');
    INSERT INTO abuse_report(id, tenant_id, source, category, target_url, description, dedupe_key, status)
      VALUES ('${idOf(m, 'abuse', n)}', '${m.tenant}', 'SITE_FOOTER', 'FRAUD', 'https://shop-${m.key}.example/${n}', 'Reported', 'qa-home-${m.key}${n}', 'NEW');
    INSERT INTO data_subject_request(id, tenant_id, request_type, subject_kind, jurisdiction, requester_email, status, received_at, due_at)
      VALUES ('${idOf(m, 'dsar', n)}', '${m.tenant}', 'ACCESS', 'BUYER', 'MY', 'buyer${n}@shop-${m.key}.example', 'RECEIVED', now(), now() + interval '30 days');`,
    )}
    SET ROLE app_user;
    SET app.tenant_id = '${m.tenant}';
    SET app.user_id = '${m.owner}';
    INSERT INTO psp_connection(id, tenant_id, provider, adapter, connector_ref, connected_by)
      VALUES ('${idOf(m, 'psp', 1)}', '${m.tenant}', 'PAYPAL', 'HYPERSWITCH', 'conn-${m.key}', '${m.owner}');
    ${each(
      (n) => `
    INSERT INTO inquiry(tenant_id, channel, message) VALUES ('${m.tenant}', 'MANUAL', 'Need a price');
    INSERT INTO usage_charge(tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros)
      SELECT '${m.tenant}', 'USD', 'qa-usage-${n}', 'THIRD_PARTY', 'social.publish', price_list_id, id, 1, ${costMicros}, 2500, ${priceMicros}, ${priceMicros}
        FROM price_item WHERE code = 'qa_home_post';
    INSERT INTO quote(id, tenant_id, kind, currency) VALUES ('${idOf(m, 'quote', n)}', '${m.tenant}', 'QUOTE', 'USD');
    INSERT INTO quote_line(tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
      VALUES ('${m.tenant}', '${idOf(m, 'quote', n)}', 'Item', 10, 5000, 'MANUAL');
    UPDATE quote SET status = 'SENT', approved_by = '${m.owner}', valid_until = now() + interval '1 day',
      public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = '${idOf(m, 'quote', n)}';
    INSERT INTO quote_version(tenant_id, quote_id, document) VALUES ('${m.tenant}', '${idOf(m, 'quote', n)}', '{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan(id, tenant_id, quote_id, currency, total_minor, milestones)
      VALUES ('${idOf(m, 'plan', n)}', '${m.tenant}', '${idOf(m, 'quote', n)}', 'USD', 50000, '[{"seq":1,"kind":"CUSTOM","label":"Deposit","amount_minor":50000}]');`,
    )}
    SET ROLE app_platform;
    INSERT INTO psp_capability(tenant_id, psp_connection_id, capability, status) VALUES ('${m.tenant}', '${idOf(m, 'psp', 1)}', 'PAYMENTS', 'ACTIVE');
    ${each(
      (n) => `
    INSERT INTO payment_request(id, tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, currency, expires_at, idempotency_key)
      VALUES ('${idOf(m, 'request', n)}', '${m.tenant}', '${idOf(m, 'plan', n)}', '${idOf(m, 'quote', n)}', 1, 'PSP', '${idOf(m, 'psp', 1)}', 'PAYPAL', 'USD', now() + interval '1 day', 'qa-home-pr-${m.key}-000${n}');
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${idOf(m, 'request', n)}';
    INSERT INTO dispute(id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at)
      VALUES ('${idOf(m, 'dispute', n)}', '${m.tenant}', '${idOf(m, 'request', n)}', 'PAYPAL', 'PP-${m.key}-${n}', 'USD', 25000, 'UNAUTHORIZED', now() + interval '10 days', now());`,
    )}
  `
}

beforeAll(async () => {
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    SET app.staff_id = '${ADMIN}';
    SET app.access_reason = 'Seed restricted home test';
    INSERT INTO user_account(id, email, display_name, email_verified_at) VALUES
      ('${ADMIN}', 'staff@platform.example', 'Staff', now()), ('${REVIEWER}', '${REVIEWER_EMAIL}', 'QA', now());
    INSERT INTO staff_account(user_id, role) VALUES ('${ADMIN}', 'PLATFORM_ADMIN'), ('${REVIEWER}', 'REVIEWER');
    INSERT INTO price_list(id, version, markup_bps, effective_from) VALUES ('d0000000-0000-4000-8000-000000000001', 99, 2500, now());
    INSERT INTO price_item(price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
      VALUES ('d0000000-0000-4000-8000-000000000001', 2500, 'THIRD_PARTY', 'qa_home_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5000);
    UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = '${ADMIN}' WHERE version = 99;
    ${merchantSql(A)}
    ${merchantSql(B)}
    RESET app.staff_id; RESET app.access_reason; RESET app.tenant_id; RESET app.user_id; RESET ROLE;
  `)
  sessionId = await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ id: string }>(
      `INSERT INTO session(user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
       VALUES ($1, 'OPS', sha256(convert_to('qa-home', 'UTF8')), 'EMAIL_CODE', now(), now() + interval '15 minutes', now() + interval '15 minutes')
       RETURNING id::text AS id`,
      [REVIEWER],
    )
    return res.rows[0]?.id ?? ''
  })
}, 180_000)

beforeEach(() => {
  jar.clear()
  sessionOverride.value = null
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // 受限会话只在这组配置下有效；服务器端名单两家都放行，差别只来自会话自己的名单
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', REVIEWER_EMAIL)
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', `${A.tenant},${B.tenant}`)
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'x'.repeat(24))
  vi.stubEnv('OPS_OVERVIEW_PUBLIC_AGGREGATES', '')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
})

function reviewerSession(qaTenantIds?: readonly string[]): OpsStaffSession {
  const now = Math.floor(Date.now() / 1000)
  return {
    staffId: REVIEWER,
    email: REVIEWER_EMAIL,
    role: 'OPS_READONLY',
    staffRole: 'REVIEWER',
    mfaVerified: true,
    iat: now,
    exp: now + 600,
    sessionId,
    ...(qaTenantIds ? { qaTenantIds } : {}),
  }
}
const login = async (qaTenantIds?: readonly string[]) => jar.set(OPS_SESSION_COOKIE, await signOpsSession(reviewerSession(qaTenantIds), SECRET))

const QUEUES = [
  ['kyb', 'kyb_verification'],
  ['trust-safety', 'abuse_risk'],
  ['billing-dispute', 'merchant_support'],
  ['high-risk-payout', 'chargeback_dispute'],
  ['compliance-dsar', 'privacy_compliance'],
] as const

/** 打开首页，把两处队列（汇总区与五队列面板）的每个标签都点开一遍，收集员工看到的内容。 */
async function openHome() {
  const page = await OpsHome({})
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(h('div', null, page)))
    const connected = host.querySelector('[data-ops-live-connected="true"]') !== null
    const kpis = [...host.querySelectorAll('[data-ops-kpi-card]')].slice(0, 3).map((card) => card.querySelector('.type-metric')?.textContent)
    const counts: (string | null | undefined)[] = []
    const rows: Record<string, string[]> = {}
    const links = new Set<string>()
    let html = ''
    for (const [tab, panelTab] of QUEUES) {
      await act(async () => host.querySelector<HTMLButtonElement>(`[data-ops-queue-tab="${tab}"]`)?.click())
      await act(async () => host.querySelector<HTMLButtonElement>(`[data-five-queue-tab="${panelTab}"]`)?.click())
      counts.push(host.querySelector(`[data-ops-queue-tab="${tab}"] .type-metric`)?.textContent)
      const scopes = [host.querySelector(`[data-ops-active-queue="${tab}"]`), host.querySelector(`[data-five-queue-active="${panelTab}"]`)]
      expect(scopes.every(Boolean), `queue ${tab} did not open`).toBe(true)
      // 单据短码形如 a1000001，工单形如 TKT-A30001：两处表格里出现过的都算
      rows[tab] = [
        ...new Set(
          scopes.flatMap((s) =>
            [...(s?.querySelectorAll('tbody') ?? [])].flatMap((b) => b.textContent?.match(/[ab][1-5]00000\d|KYB-[0-9A-Z]{6}|TKT-[0-9A-F]{6}/g) ?? []),
          ),
        ),
      ].sort()
      for (const s of scopes) for (const a of s?.querySelectorAll('tbody a') ?? []) links.add(a.getAttribute('href') ?? '')
      html += host.innerHTML
    }
    return { connected, kpis, counts, rows, links: [...links].sort(), html }
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
}

const rowsOf = (...ms: Merchant[]) => {
  const pick = (kind: keyof typeof KIND, code = short) => ms.flatMap((m) => m.rows.map((n) => code(idOf(m, kind, n)))).sort()
  return {
    kyb: ms.map((m) => makeShortCode(idOf(m, 'kyb', 1), 'KYB')).sort(),
    'trust-safety': pick('abuse'),
    'billing-dispute': pick('ticket', ticketRef),
    'high-risk-payout': pick('dispute'),
    'compliance-dsar': pick('dsar'),
  }
}
const linksOf = (...ms: Merchant[]) =>
  [
    '/chargeback-cases',
    '/dsar-workflow',
    '/enforcement',
    ...ms.flatMap((m) => [`/kyb/${idOf(m, 'kyb', 1)}`, ...m.rows.map((n) => `/tickets/${idOf(m, 'ticket', n)}?tenantId=${m.tenant}`)]),
  ].sort()
const tracesOf = (m: Merchant) => [m.name, m.tenant, `shop-${m.key}`]

describe('ops home for the restricted QA login', () => {
  it.each([
    ['A', A, B, ['1', '1', '$1.60'], ['1', '1', '1', '1', '1']],
    ['B', B, A, ['1', '2', '$4.00'], ['1', '2', '2', '2', '2']],
  ] as const)('limited to workspace %s: rows, links and figures are those of that workspace only', async (_name, own, other, kpis, counts) => {
    await login([own.tenant])
    const home = await openHome()
    expect(home.connected).toBe(true)
    expect(home.rows).toEqual(rowsOf(own))
    expect(home.links).toEqual(linksOf(own))
    expect(home.counts).toEqual(counts)
    expect(home.kpis).toEqual(kpis)
    for (const trace of tracesOf(other)) expect(home.html, `the page shows "${trace}" of the other workspace`).not.toContain(trace)
  })

  it('limited to both workspaces: sees both', async () => {
    await login([A.tenant, B.tenant])
    const home = await openHome()
    expect(home.rows).toEqual(rowsOf(A, B))
    expect(home.counts).toEqual(['2', '3', '3', '3', '3'])
    expect(home.kpis).toEqual(['2', '3', '$5.60'])
  })

  it('the same staff member without a restriction still sees every workspace', async () => {
    await login()
    const home = await openHome()
    expect(home.connected).toBe(true)
    expect(home.rows).toEqual(rowsOf(A, B))
    expect(home.links).toEqual(linksOf(A, B))
    expect(home.counts).toEqual(['2', '3', '3', '3', '3'])
    expect(home.kpis).toEqual(['2', '3', '$5.60'])
  })

  it('a cookie with an empty workspace list is not accepted as an unrestricted login', async () => {
    await login([])
    const home = await openHome()
    expect(home.connected).toBe(false)
    expect(Object.values(home.rows).flat()).toEqual([])
    for (const trace of [...tracesOf(A), ...tracesOf(B)]) expect(home.html).not.toContain(trace)
  })

  it('an empty workspace list that reaches the page means nothing, not everything', async () => {
    sessionOverride.value = reviewerSession([])
    const home = await openHome()
    expect(home.connected).toBe(true)
    expect(Object.values(home.rows).flat()).toEqual([])
    expect(home.links).toEqual([])
    expect(home.counts).toEqual(Array(5).fill('0'))
    expect(home.kpis).toEqual(['0', '0', '$0.00'])
    for (const trace of [...tracesOf(A), ...tracesOf(B)]) expect(home.html).not.toContain(trace)
  })
})
