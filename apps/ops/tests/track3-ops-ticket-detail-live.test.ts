// OPS:/tickets/[ticketId]：真实工单与往来、员工领取与回复落库、审计、权限。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST } from '../src/app/api/ops/tickets/[ticketId]/route'
import TicketPage, { generateMetadata } from '../src/app/tickets/[ticketId]/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-ticket-live-test-signing-secret-01'
const ORIGIN = 'https://ops.example.test'
const SUPPORT_ID = 'e1000000-0000-4000-8000-000000000001'
const REVIEWER_ID = 'e1000000-0000-4000-8000-000000000002'
const OWNER_ID = 'a1000000-0000-4000-8000-000000000011'
const TENANT_A = 'a1000000-0000-4000-8000-000000000001'
const TENANT_B = 'b2000000-0000-4000-8000-000000000002'
const TICKET_ID = 'c1000000-0000-4000-8000-000000000001'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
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
const asSupport = () => signIn(SUPPORT_ID, 'support@platform.example', 'OPS_SUPPORT')
const asReviewer = () => signIn(REVIEWER_ID, 'reviewer@platform.example', 'OPS_READONLY')

const ctx = (ticketId = TICKET_ID) => ({ params: Promise.resolve({ ticketId }) })
const post = (body: unknown, ticketId = TICKET_ID) =>
  POST(
    new Request(`${ORIGIN}/api/ops/tickets/${ticketId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify(body),
    }),
    ctx(ticketId),
  )
const html = async (ticketId = TICKET_ID, tenantId = TENANT_A) =>
  renderToStaticMarkup(await TicketPage({ params: Promise.resolve({ ticketId }), searchParams: Promise.resolve({ tenantId }) }))

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'support@platform.example', 'Support Agent', now()),
         ($2, 'reviewer@platform.example', 'Read Reviewer', now()),
         ($3, 'owner@alpha.example', 'Alpha Owner', now())`,
      [SUPPORT_ID, REVIEWER_ID, OWNER_ID],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'SUPPORT'), ($2, 'REVIEWER')`, [SUPPORT_ID, REVIEWER_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'alpha', 'Alpha Lamp Sdn Bhd', 'Alpha Lamp', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, 'beta', 'Beta Kettle Pte Ltd', 'Beta Kettle', 'SG', 'small_appliance', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [TENANT_A, OWNER_ID])
    await tx.query(`INSERT INTO ticket (id, tenant_id, category, subject, opened_by) VALUES ($1, $2, 'SITE', 'Product page is blank', $3)`, [
      TICKET_ID,
      TENANT_A,
      OWNER_ID,
    ])
    await tx.query(
      `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1, $2, 'USER', $3, 'The lamp page shows nothing.')`,
      [TENANT_A, TICKET_ID, OWNER_ID],
    )
  })
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('ops ticket detail', () => {
  it('shows the stored ticket and message, and nothing invented', async () => {
    await asSupport()
    const out = await html()
    expect(out).toContain('Product page is blank')
    expect(out).toContain('The lamp page shows nothing.')
    expect(out).toContain('Alpha Lamp')
    expect(out).not.toContain('Pending connection')
    expect(out).not.toContain('data-ticket-status-preview')
    const meta = await generateMetadata({ params: Promise.resolve({ ticketId: TICKET_ID }) })
    expect(meta.title).toContain(`TKT-${TICKET_ID.replaceAll('-', '').slice(-6).toUpperCase()}`)
    expect(meta.title).not.toContain(TICKET_ID)
  })

  it('claims and replies; both persist, are audited with the staff member and are not duplicated', async () => {
    await asSupport()
    expect((await post({ action: 'claim' })).status).toBe(200)
    const reply = { action: 'reply', body: 'We republished the page, please check again.', idempotencyKey: 'k1' }
    expect((await post(reply)).status).toBe(200)
    expect((await post(reply)).status).toBe(200)

    expect(await rows(`SELECT author_type, author_id FROM ticket_message WHERE author_type = 'STAFF'`)).toEqual([
      { author_type: 'STAFF', author_id: SUPPORT_ID },
    ])
    const [t] = await rows<{ status: string; assignee_id: string; first_responded_at: unknown }>(`SELECT status, assignee_id, first_responded_at FROM ticket`)
    expect(t).toMatchObject({ status: 'WAITING_CUSTOMER', assignee_id: SUPPORT_ID })
    expect(t?.first_responded_at).toBeTruthy()
    const audit = await rows<{ action: string; actor_id: string }>(
      `SELECT action, actor_id FROM audit_log WHERE action IN ('support.ticket.claim', 'support.ticket.reply') ORDER BY action`,
    )
    expect(audit).toEqual([
      { action: 'support.ticket.claim', actor_id: SUPPORT_ID },
      { action: 'support.ticket.reply', actor_id: SUPPORT_ID },
    ])

    const out = await html()
    expect(out).toContain('We republished the page, please check again.')
    expect(out).toContain('Support Agent')
  })

  it('accepts the browser origin when next start reports its own address, and still refuses another site', async () => {
    await asSupport()
    const proxied = (origin: string) =>
      POST(
        new Request(`http://localhost:3300/api/ops/tickets/${TICKET_ID}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: origin, Host: 'ops.example.test', 'x-forwarded-proto': 'https' },
          body: JSON.stringify({ action: 'claim' }),
        }),
        ctx(),
      )
    expect((await proxied(ORIGIN)).status).toBe(200)
    expect((await proxied('https://evil.example')).status).toBe(403)
  })

  it('refuses writes by a read-only role and anonymous access', async () => {
    await asReviewer()
    expect((await GET(new Request(`${ORIGIN}/x`), ctx())).status).toBe(200)
    expect((await post({ action: 'reply', body: 'no', idempotencyKey: 'k2' })).status).toBe(403)
    expect(await html()).not.toContain('data-ops-action="reply-submit"')
    jar.clear()
    expect((await GET(new Request(`${ORIGIN}/x`), ctx())).status).toBe(401)
    expect((await rows(`SELECT 1 FROM ticket_message`)).length).toBe(2)
  })

  it('does not show a ticket under another tenant or an unknown id', async () => {
    await asSupport()
    const other = await html(TICKET_ID, TENANT_B)
    expect(other).toContain('data-ticket-error="not_found"')
    expect(other).not.toContain('Product page is blank')
    expect(await html('TKT-c1000000')).toContain('data-ticket-error="not_found"')
  })
})
