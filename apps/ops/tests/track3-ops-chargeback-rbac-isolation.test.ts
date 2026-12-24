// OPS:/chargeback-cases：GET/POST /api/ops/chargeback-cases 与 /chargeback-cases SSR HTML 零 36 位 UUID 泄漏、短编号解析、FINANCE_OPS 可写与 REVIEWER 只读、以及受限 QA 会话租户隔离。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST } from '../src/app/api/ops/chargeback-cases/route'
import ChargebackPage from '../src/app/chargeback-cases/page'
import { toChargebackCaseRef } from '../src/server/ops-chargeback'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-chargeback-rbac-test-secret-01'
const ORIGIN = 'https://ops.example.test'
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const uid = (n: number) => `0f930000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const OWNER_A = uid(11)
const OWNER_B = uid(12)
const FINANCE = uid(21)
const REVIEWER = uid(22)
const SUPPORT = uid(23)
const DISPUTE_A = uid(71)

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
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'rev@cb.test')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-gate-pw-test')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_A)
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ($1, 'cb-a', 'Chargeback Alpha Co.', 'CB Alpha', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ($2, 'cb-b', 'Chargeback Beta Co.', 'CB Beta', 'SG', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO user_account(id, email, display_name) VALUES
        ($1, 'oa@cb.test', 'Owner A'),
        ($2, 'ob@cb.test', 'Owner B'),
        ($3, 'fin@cb.test', 'Finance'),
        ($4, 'rev@cb.test', 'Reviewer'),
        ($5, 'sup@cb.test', 'Support')`,
      [OWNER_A, OWNER_B, FINANCE, REVIEWER, SUPPORT],
    )
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1, 'FINANCE_OPS'), ($2, 'REVIEWER'), ($3, 'SUPPORT')`, [FINANCE, REVIEWER, SUPPORT])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $3, 'OWNER', 'ACTIVE'), ($2, $4, 'OWNER', 'ACTIVE')`, [
      TENANT_A,
      TENANT_B,
      OWNER_A,
      OWNER_B,
    ])
    await tx.query(
      `INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
       VALUES ('f9900000-0000-4000-8000-000000000099', $1, 'OPS', decode(repeat('cd', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes')`,
      [REVIEWER],
    )
  })

  const adminDb = createEntryDb(tdb.appDriver, 'admin')
  for (const [idx, tenant, owner, dispCode] of [
    [1, TENANT_A, OWNER_A, 'PP-ALPHA-01'],
    [2, TENANT_B, OWNER_B, 'PP-BETA-02'],
  ] as const) {
    const qid = uid(30 + idx)
    const pid = uid(40 + idx)
    const cid = uid(50 + idx)
    const prid = uid(60 + idx)
    const did = uid(70 + idx)
    await adminDb.asTenant({ tenantId: tenant, userId: owner, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`INSERT INTO quote(id, tenant_id, kind, currency, created_by) VALUES ($1, $2, 'QUOTE', 'USD', $3)`, [qid, tenant, owner])
      await tx.query(
        `INSERT INTO quote_line(tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'LED Fixture', 5, 4000, 'MANUAL')`,
        [tenant, qid],
      )
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $3, valid_until = now() + interval '1 day', public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE tenant_id = $1 AND id = $2`,
        [tenant, qid, owner],
      )
      await tx.query(`INSERT INTO quote_version(tenant_id, quote_id, document) VALUES ($1, $2, '{}'::jsonb)`, [tenant, qid])
      await tx.query(
        `INSERT INTO payment_plan(id, tenant_id, quote_id, currency, total_minor, milestones) VALUES ($1, $2, $3, 'USD', 20000, '[{"seq":1,"kind":"CUSTOM","label":"Full","amount_minor":20000}]'::jsonb)`,
        [pid, tenant, qid],
      )
      await tx.query(
        `INSERT INTO psp_connection(id, tenant_id, provider, adapter, connector_ref, connected_by) VALUES ($1, $2, 'PAYPAL', 'HYPERSWITCH', $3, $4)`,
        [cid, tenant, `conn-${idx}`, owner],
      )
    })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO psp_capability(tenant_id, psp_connection_id, capability, status) VALUES ($1, $2, 'PAYMENTS', 'ACTIVE')`, [tenant, cid])
      await tx.query(
        `INSERT INTO payment_request(id, tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, currency, expires_at, idempotency_key)
         VALUES ($1, $2, $3, $4, 1, 'PSP', $5, 'PAYPAL', 'USD', now() + interval '1 day', $6)`,
        [prid, tenant, pid, qid, cid, `cb-pr-idemp-000${idx}`],
      )
      await tx.query(`UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = $1`, [prid])
      await tx.query(
        `INSERT INTO dispute(id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at)
         VALUES ($1, $2, $3, 'PAYPAL', $4, 'USD', 10000, 'UNAUTHORIZED', now() + interval '7 days', now())`,
        [did, tenant, prid, dispCode],
      )
    })
  }
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/chargeback-cases RBAC, QA tenant isolation, and zero raw UUIDs', () => {
  it('returns canWrite:true for FINANCE_OPS, canWrite:false for REVIEWER/SUPPORT, isolates qaTenantIds, and leaks zero raw UUIDs', async () => {
    await signIn(FINANCE, 'fin@cb.test', 'FINANCE_OPS')
    const finRes = await GET(new Request(`${ORIGIN}/api/ops/chargeback-cases`))
    expect(finRes.status).toBe(200)
    const finRaw = await finRes.text()
    expect(finRaw).not.toMatch(RAW_UUID_RE)
    const finBody = JSON.parse(finRaw) as { canWrite: boolean; cases: { caseId: string; externalDisputeRef: string }[] }
    expect(finBody.canWrite).toBe(true)
    expect(finBody.cases.map((c) => c.externalDisputeRef).sort()).toEqual(['PP-ALPHA-01', 'PP-BETA-02'])

    const filteredRes = await GET(new Request(`${ORIGIN}/api/ops/chargeback-cases?keyword=PP-BETA-02`))
    expect(filteredRes.status).toBe(200)
    expect(((await filteredRes.json()) as { cases: { externalDisputeRef: string }[] }).cases.map((c) => c.externalDisputeRef)).toEqual(['PP-BETA-02'])

    await signIn(REVIEWER, 'rev@cb.test', 'REVIEWER')
    const revRes = await GET()
    expect(revRes.status).toBe(200)
    const revBody = (await revRes.json()) as { canWrite: boolean }
    expect(revBody.canWrite).toBe(false)

    await signIn(REVIEWER, 'rev@cb.test', 'REVIEWER', [TENANT_A])
    const qaRes = await GET()
    expect(qaRes.status).toBe(200)
    const qaBody = (await qaRes.json()) as { canWrite: boolean; cases: { externalDisputeRef: string }[] }
    expect(qaBody.canWrite).toBe(false)
    expect(qaBody.cases.map((c) => c.externalDisputeRef)).toEqual(['PP-ALPHA-01'])

    const qaHtml = renderToStaticMarkup(await ChargebackPage({ searchParams: Promise.resolve({}) }))
    expect(qaHtml).toContain('PP-ALPHA-01')
    expect(qaHtml).not.toContain('PP-BETA-02')
    expect(qaHtml).not.toMatch(RAW_UUID_RE)

    await signIn(SUPPORT, 'sup@cb.test', 'OPS_SUPPORT')
    const supRes = await GET()
    expect(supRes.status).toBe(200)
    expect(((await supRes.json()) as { canWrite: boolean }).canWrite).toBe(false)
  })

  it('renders zero raw 36-char UUIDs in /chargeback-cases SSR HTML and resolves CBK-XXXXXXXX short refs on POST mutations', async () => {
    await signIn(FINANCE, 'fin@cb.test', 'FINANCE_OPS')
    const shortRefA = toChargebackCaseRef(DISPUTE_A)
    const ssrHtml = renderToStaticMarkup(await ChargebackPage({ searchParams: Promise.resolve({}) }))
    expect(ssrHtml).toContain(`data-chargeback-case="${shortRefA}"`)
    expect(ssrHtml).not.toMatch(RAW_UUID_RE)

    const postRes = await POST(
      new Request(`${ORIGIN}/api/ops/chargeback-cases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          action: 'evidence',
          disputeId: shortRefA,
          item: 'PROFORMA_INVOICE',
          status: 'READY',
          ref: 'PI-ALPHA-2026',
        }),
      }),
    )
    expect(postRes.status).toBe(200)

    const afterHtml = renderToStaticMarkup(await ChargebackPage({ searchParams: Promise.resolve({}) }))
    expect(afterHtml).toContain('PI-ALPHA-2026')
    expect(afterHtml).not.toMatch(RAW_UUID_RE)
  })

  it('ignores ?state= on a database deployment and never shows the sandbox sample disputes', async () => {
    await signIn(FINANCE, 'fin@cb.test', 'FINANCE_OPS')
    const html = renderToStaticMarkup(await ChargebackPage({ searchParams: Promise.resolve({ state: 'forbidden' }) }))
    expect(html).toContain('PP-ALPHA-01')
    expect(html).not.toContain('data-chargeback-sandbox-banner')
  })
})
