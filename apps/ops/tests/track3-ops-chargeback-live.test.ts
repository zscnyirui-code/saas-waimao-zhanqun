// OPS:/chargeback-cases：真实 dispute 行、举证与提交落库、审计、角色限制。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/chargeback-cases/route'
import ChargebackPage from '../src/app/chargeback-cases/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-chargeback-live-test-secret-000001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0f320000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT = uid(1)
const OWNER = uid(11)
const FINANCE = uid(21)
const REVIEWER = uid(22)
const DISPUTE = uid(101)

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`)
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb

const rows = async <T>(sql: string): Promise<T[]> =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows as T[]
  })

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const asFinance = () => signIn(FINANCE, 'finance@platform.test', 'FINANCE_OPS')
const asReviewer = () => signIn(REVIEWER, 'reviewer@platform.test', 'REVIEWER')

const post = (body: unknown) =>
  POST(
    new Request(`${ORIGIN}/api/ops/chargeback-cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify(body),
    }),
  )
const html = async () => renderToStaticMarkup(await ChargebackPage({ searchParams: Promise.resolve({}) }))

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES ('${TENANT}', 'o32', 'O32 Export Co.', 'O32 出口商', 'CN', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account(id, email, display_name) VALUES
      ('${OWNER}', 'owner@o32.test', 'Owner'), ('${FINANCE}', 'finance@platform.test', 'Finance'), ('${REVIEWER}', 'reviewer@platform.test', 'Reviewer');
    INSERT INTO staff_account(user_id, role) VALUES ('${FINANCE}', 'FINANCE_OPS'), ('${REVIEWER}', 'REVIEWER');
    INSERT INTO membership(tenant_id, user_id, role, status) VALUES ('${TENANT}', '${OWNER}', 'OWNER', 'ACTIVE');
    SET ROLE app_user;
    SET app.tenant_id = '${TENANT}';
    SET app.user_id = '${OWNER}';
    INSERT INTO quote(id, tenant_id, kind, currency) VALUES ('${uid(31)}', '${TENANT}', 'QUOTE', 'USD');
    INSERT INTO quote_line(tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
    VALUES ('${TENANT}', '${uid(31)}', 'LED Floodlight', 10, 5000, 'MANUAL');
    UPDATE quote SET status = 'SENT', approved_by = '${OWNER}', valid_until = now() + interval '1 day',
      public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = '${uid(31)}';
    INSERT INTO quote_version(tenant_id, quote_id, document) VALUES ('${TENANT}', '${uid(31)}', '{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan(id, tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('${uid(41)}', '${TENANT}', '${uid(31)}', 'USD', 50000, '[{"seq":1,"kind":"CUSTOM","label":"Deposit","amount_minor":50000}]');
    INSERT INTO psp_connection(id, tenant_id, provider, adapter, connector_ref, connected_by)
    VALUES ('${uid(51)}', '${TENANT}', 'PAYPAL', 'HYPERSWITCH', 'o32-conn', '${OWNER}');
    SET ROLE app_platform;
    INSERT INTO psp_capability(tenant_id, psp_connection_id, capability, status) VALUES ('${TENANT}', '${uid(51)}', 'PAYMENTS', 'ACTIVE');
    INSERT INTO payment_request(id, tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, currency, expires_at, idempotency_key)
    VALUES ('${uid(61)}', '${TENANT}', '${uid(41)}', '${uid(31)}', 1, 'PSP', '${uid(51)}', 'PAYPAL', 'USD', now() + interval '1 day', 'o32-pr-idemp-0001');
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${uid(61)}';
    INSERT INTO dispute(id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at)
    VALUES ('${DISPUTE}', '${TENANT}', '${uid(61)}', 'PAYPAL', 'PP-REAL-001', 'USD', 25000, 'UNAUTHORIZED', now() + interval '10 days', now());
    RESET app.tenant_id;
    RESET app.user_id;
    RESET ROLE;
  `)
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('ops chargeback cases', () => {
  it('shows the stored dispute and no sandbox cases', async () => {
    await asFinance()
    const out = await html()
    expect(out).toContain('PP-REAL-001')
    expect(out).toContain('USD 250.00')
    expect(out).not.toContain('data-chargeback-sandbox-banner')
    expect(out).toContain('data-evidence-item="DELIVERY_PROOF:MISSING"')
  })

  it('refuses an incomplete submission, then stores evidence and the submission with an audit trail', async () => {
    await asFinance()
    const submit = { action: 'submit', disputeId: DISPUTE, reason: 'Submitted in PayPal console', idempotencyKey: 'dispute-submit-0001' }
    expect((await post(submit)).status).toBe(409)
    for (const item of ['PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF']) {
      expect((await post({ action: 'evidence', disputeId: DISPUTE, item, status: 'READY', ref: `DOC-${item}` })).status).toBe(200)
    }
    expect(await html()).toContain('DOC-DELIVERY_PROOF')
    expect((await post(submit)).status).toBe(200)

    const out = await html()
    expect(out).toContain('data-chargeback-status="SUBMITTED"')
    expect(await rows('SELECT status, submitted_by FROM dispute')).toEqual([{ status: 'SUBMITTED', submitted_by: FINANCE }])
    const audit = await rows<{ action: string; actor_id: string }>(`SELECT action, actor_id FROM audit_log WHERE action LIKE 'dispute.evidence.%'`)
    expect(audit).toHaveLength(4)
    expect(audit.every((a) => a.actor_id === FINANCE)).toBe(true)
  })

  it('lets a reviewer read but not write', async () => {
    await asReviewer()
    expect(await html()).toContain('PP-REAL-001')
    expect((await post({ action: 'evidence', disputeId: DISPUTE, item: 'DELIVERY_PROOF', status: 'MISSING' })).status).toBe(403)
    jar.clear()
    expect((await post({ action: 'evidence', disputeId: DISPUTE, item: 'DELIVERY_PROOF', status: 'MISSING' })).status).toBe(401)
  })
})
