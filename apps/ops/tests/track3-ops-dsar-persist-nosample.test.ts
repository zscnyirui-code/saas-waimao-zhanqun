// OPS:/dsar-workflow 真实持久化与零样例回退回归测试（PGlite + SSR + POST /api/ops/dsar/requests/:ticketId[/export]）
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as exportDsarRoute } from '../src/app/api/ops/dsar/requests/[ticketId]/export/route'
import { POST as mutateDsarRoute } from '../src/app/api/ops/dsar/requests/[ticketId]/route'
import { toDsarShortRef } from '../src/app/dsar-workflow/dsar-workflow-model'
import OpsDsarWorkflowPage from '../src/app/dsar-workflow/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-dsar-persist-nosample-secret-0001'
const ORIGIN = 'https://ops.example.test'
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const uid = (n: number) => `0d5b0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT = uid(1)
const OWNER = uid(11)
const ADMIN = uid(21)
const REVIEWER = uid(22)
const SESSION_QA = uid(71)
const MEMBER_TICKET = uid(101)

const { getOpsDbMock, dbConfiguredRef, jar } = vi.hoisted(() => ({
  getOpsDbMock: vi.fn(),
  dbConfiguredRef: { value: true },
  jar: new Map<string, string>(),
}))

vi.mock('@/server/db', () => ({
  getOpsDb: getOpsDbMock,
  hasConfiguredOpsDatabase: () => dbConfiguredRef.value,
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`)
  },
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async () => () => 'Skip to content',
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb
let buyerDsrId = ''

async function signIn(staffId: string, email: string, role: OpsStaffRole, qaTenantIds?: readonly string[]) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      {
        staffId,
        email,
        role,
        ...(qaTenantIds ? { staffRole: 'REVIEWER' as const, sessionId: SESSION_QA, qaTenantIds, exp: now + 900 } : { exp: now + 3600 }),
        mfaVerified: true,
        iat: now,
      },
      SECRET,
    ),
  )
}

const renderPage = async () => renderToStaticMarkup(await OpsDsarWorkflowPage({ searchParams: Promise.resolve({}) }))

const postMutate = (ref: string, body: unknown) =>
  mutateDsarRoute(
    new Request(`${ORIGIN}/api/ops/dsar/requests/${encodeURIComponent(ref)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ ticketId: ref }) },
  )

const postExport = (ref: string, body: unknown) =>
  exportDsarRoute(
    new Request(`${ORIGIN}/api/ops/dsar/requests/${encodeURIComponent(ref)}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ ticketId: ref }) },
  )

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'ops-dsar-test-gate-password')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'reviewer@dsar-ops.test')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT)

  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'dsar-real-co', 'Selangor Luminaire Export Sdn Bhd', '雪兰莪照明出口', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await tx.query(
      `INSERT INTO user_account(id, email, display_name, preferred_locale) VALUES
       ($1, 'owner@luminaire.test', 'Luminaire Owner', 'en'),
       ($2, 'admin@dsar-ops.test', 'Privacy Admin', 'en'),
       ($3, 'reviewer@dsar-ops.test', 'Audit Reviewer', 'en')`,
      [OWNER, ADMIN, REVIEWER],
    )
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'REVIEWER')`, [ADMIN, REVIEWER])
    await tx.query(
      `INSERT INTO session(id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at) VALUES
       ($1, $2, 'OPS', sha256(convert_to('dsar-admin-sess', 'UTF8')), 'EMAIL_CODE', now(), now() + interval '2 hours', now() + interval '2 hours'),
       ($3, $4, 'OPS', sha256(convert_to('dsar-qa-sess', 'UTF8')), 'EMAIL_CODE', now(), now() + interval '1 hour', now() + interval '1 hour')`,
      [uid(70), ADMIN, SESSION_QA, REVIEWER],
    )
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT, OWNER])
  })

  // 1. Member-submitted DSAR ticket via app_user (ADMIN portal)
  const merchantDb = createEntryDb(tdb.appDriver, 'admin')
  await merchantDb.asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      `INSERT INTO ticket(id, tenant_id, category, subject, source, opened_by, context)
       VALUES ($1, $2, 'DATA_SUBJECT_REQUEST', 'Data portability request', 'ADMIN', $3, $4::jsonb)`,
      [MEMBER_TICKET, TENANT, OWNER, JSON.stringify({ kind: 'portability', note: 'Export my workspace profile' })],
    )
  })

  // 2. Storefront buyer-submitted DSAR row via app_public (identical to POST /_api/dsar)
  const edgeDb = createEntryDb(tdb.appDriver, 'edge')
  await edgeDb.asPublic({ tenantId: TENANT }, async (tx) => {
    await tx.query(
      `INSERT INTO public.data_subject_request (
         tenant_id, request_type, subject_kind, jurisdiction, requester_name, requester_email, details, idempotency_key
       ) VALUES ($1, 'ERASURE', 'BUYER', 'MY', 'Buyer Ahmad', 'ahmad.buyer@import.example.my', 'Erase inquiry contact details', 'buyer-dsar-idem-20261224')`,
      [TENANT],
    )
  })

  buyerDsrId = await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const r = await tx.query<{ id: string }>(`SELECT id::text AS id FROM data_subject_request WHERE idempotency_key = 'buyer-dsar-idem-20261224'`)
    return (r.rows[0]?.id ?? '').toLowerCase()
  })
}, 180_000)

beforeEach(() => {
  jar.clear()
  dbConfiguredRef.value = true
})

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/dsar-workflow real persistence, buyer-site forwarding, CSR short refs, and zero sample fallback', () => {
  it('renders honest not_connected state without fabricated sample cases when DATABASE_URL is unconfigured, and forbidden for QA-scoped sessions', async () => {
    dbConfiguredRef.value = false
    await signIn(ADMIN, 'admin@dsar-ops.test', 'OPS_SUPER_ADMIN')
    const disconnectedHtml = await renderPage()
    expect(disconnectedHtml).toContain('data-dsar-state="not_connected"')
    expect(disconnectedHtml).not.toContain('Penang Architectural Luminaire')
    expect(disconnectedHtml).not.toContain('Johor Heavy Valves')
    expect(disconnectedHtml).not.toMatch(RAW_UUID_RE)

    dbConfiguredRef.value = true
    await signIn(REVIEWER, 'reviewer@dsar-ops.test', 'REVIEWER', [TENANT])
    const qaHtml = await renderPage()
    expect(qaHtml).toContain('data-dsar-state="forbidden"')
    expect(qaHtml).not.toContain('data-dsar-live="error"')
    expect(qaHtml).not.toMatch(RAW_UUID_RE)
  })

  it('renders live member and buyer-site DSAR requests with CSR short refs and zero raw 36-char UUIDs in HTML', async () => {
    await signIn(ADMIN, 'admin@dsar-ops.test', 'OPS_SUPER_ADMIN')
    const html = await renderPage()
    const memberRef = toDsarShortRef(MEMBER_TICKET, 'CSR')
    const buyerRef = toDsarShortRef(buyerDsrId, 'CSR')

    expect(html).toContain('data-dsar-live="ready"')
    expect(html).toContain(`data-dsar-case="${memberRef}:NEW"`)
    expect(html).toContain(`data-dsar-case="${buyerRef}:RECEIVED"`)
    expect(html).toContain('ahmad.buyer@import.example.my')
    expect(html).toContain('Record as forwarded to merchant')
    // 本页没有任何发给商户的通道，界面必须照实说
    expect(html).toContain('Nothing is sent to the merchant or the buyer from this page')
    expect(html).not.toMatch(RAW_UUID_RE)
  })

  it('persists storefront BUYER_SITE forwarding, audit steps, merchant RLS visibility, and honest non-deletion closure via CSR short ref', async () => {
    await signIn(ADMIN, 'admin@dsar-ops.test', 'OPS_SUPER_ADMIN')
    const buyerRef = toDsarShortRef(buyerDsrId, 'CSR')

    // Cannot close before forwarding to the controller merchant
    const prematureClose = await postMutate(buyerRef, {
      action: 'close',
      outcome: 'REJECTED',
      reason: 'Premature close attempt before forwarding',
      reply: 'Closing prematurely without forwarding.',
    })
    expect(prematureClose.status).toBe(412)

    // Forward buyer request to controller merchant
    const fwdRes = await postMutate(buyerRef, {
      action: 'forward',
      reason: 'Forwarded buyer erasure notice to merchant controller workspace',
    })
    expect(fwdRes.status).toBe(200)

    // Merchant (app_user RLS buyer_or_self) sees status='FORWARDED' and due_at populated
    const merchantDb = createEntryDb(tdb.appDriver, 'admin')
    const merchantSeenAfterForward = await merchantDb.asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER', readOnly: true }, async (tx) => {
      return (
        await tx.query<{ status: string; has_due_at: boolean }>(
          'SELECT status, due_at IS NOT NULL AS has_due_at FROM data_subject_request WHERE id = $1::uuid',
          [buyerDsrId],
        )
      ).rows[0]
    })
    expect(merchantSeenAfterForward).toEqual({ status: 'FORWARDED', has_due_at: true })

    // Record step note
    const noteRes = await postMutate(buyerRef, {
      action: 'note',
      reason: 'Confirmed merchant controller received forwarded buyer erasure request',
    })
    expect(noteRes.status).toBe(200)

    // Platform never marks buyer erasure as COMPLETED; closes honestly with REJECTED + statutory retention disclosure
    const badComplete = await postMutate(buyerRef, {
      action: 'close',
      outcome: 'COMPLETED',
      reason: 'Attempted platform completion on buyer data',
      reply: 'Platform deleted buyer records.',
    })
    expect(badComplete.status).toBe(412)

    const closeRes = await postMutate(buyerRef, {
      action: 'close',
      outcome: 'REJECTED',
      reason: 'Merchant controller notified; closing platform intake record',
      reply: 'Forwarded to the merchant data controller for direct handling.',
    })
    expect(closeRes.status).toBe(200)

    const finalHtml = await renderPage()
    expect(finalHtml).toContain(`data-dsar-case="${buyerRef}:REJECTED"`)
    expect(finalHtml).toContain('Recorded as forwarded to merchant')
    expect(finalHtml).toContain('No data has been deleted')
    expect(finalHtml).not.toMatch(RAW_UUID_RE)
  })

  it('persists member DSAR take, verify, sanitized CSR JSON export, and completion via CSR short ref', async () => {
    await signIn(ADMIN, 'admin@dsar-ops.test', 'OPS_SUPER_ADMIN')
    const memberRef = toDsarShortRef(MEMBER_TICKET, 'CSR')

    expect((await postMutate(memberRef, { action: 'take', reason: 'Taking member portability request' })).status).toBe(200)
    expect((await postMutate(memberRef, { action: 'verify', reason: 'Verified member TOTP and callback' })).status).toBe(200)

    const exportRes = await postExport(memberRef, { reason: 'Generating verified member portability JSON' })
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('content-disposition')).toBe(`attachment; filename="data-request-${memberRef.toLowerCase()}.json"`)
    const payload = await exportRes.text()
    expect(payload).toContain('owner@luminaire.test')
    expect(payload).toContain(`"requestId": "${memberRef}"`)

    const closeRes = await postMutate(memberRef, {
      action: 'close',
      outcome: 'COMPLETED',
      reason: 'Delivered JSON portability archive to verified address',
      reply: 'Your portability archive has been delivered to your verified email.',
    })
    expect(closeRes.status).toBe(200)

    const finalHtml = await renderPage()
    expect(finalHtml).toContain(`data-dsar-case="${memberRef}:COMPLETED"`)
    expect(finalHtml).not.toMatch(RAW_UUID_RE)
  })
})
