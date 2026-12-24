// OPS:/tickets/[ticketId]：已登录页头不显示待接入占位，支持 resolve / close 持久化落库与审计，只读员工拒绝写操作。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/tickets/[ticketId]/route'
import TicketPage from '../src/app/tickets/[ticketId]/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-ticket-resolve-test-signing-secret-01'
const ORIGIN = 'https://ops.example.test'
const SUPPORT_ID = 'e7300000-0000-4000-8000-000000000001'
const REVIEWER_ID = 'e7300000-0000-4000-8000-000000000002'
const OWNER_ID = 'a7300000-0000-4000-8000-000000000011'
const TENANT_A = 'a7300000-0000-4000-8000-000000000001'
const TICKET_ID = 'c7300000-0000-4000-8000-000000000001'

const { getOpsDbMock, jar, redirectMock } = vi.hoisted(() => ({
  getOpsDbMock: vi.fn(),
  jar: new Map<string, string>(),
  redirectMock: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
}))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: redirectMock,
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}

const post = (body: unknown) =>
  POST(
    new Request(`${ORIGIN}/api/ops/tickets/${TICKET_ID}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ ticketId: TICKET_ID }) },
  )

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'support@resolve.example', 'Support Resolver', now()),
         ($2, 'reviewer@resolve.example', 'Read Reviewer', now()),
         ($3, 'owner@resolve.example', 'Merchant Owner', now())`,
      [SUPPORT_ID, REVIEWER_ID, OWNER_ID],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'SUPPORT'), ($2, 'REVIEWER')`, [SUPPORT_ID, REVIEWER_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'resolve-lamp', 'Resolve Lamp Sdn Bhd', 'Resolve Lamp', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A],
    )
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [TENANT_A, OWNER_ID])
    await tx.query(`INSERT INTO ticket (id, tenant_id, category, subject, opened_by) VALUES ($1, $2, 'SITE', 'Domain SSL renewal check', $3)`, [
      TICKET_ID,
      TENANT_A,
      OWNER_ID,
    ])
  })
}, 180_000)

beforeEach(() => {
  jar.clear()
  redirectMock.mockClear()
})

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/tickets/[ticketId] header identity and resolve/close persistence', () => {
  it('redirects anonymous requests to /login and renders signed-in staff header without pending connection text', async () => {
    await expect(TicketPage({ params: Promise.resolve({ ticketId: TICKET_ID }) })).rejects.toThrow('NEXT_REDIRECT:/login?next=')

    await signIn(SUPPORT_ID, 'support@resolve.example', 'OPS_SUPPORT')
    const html = renderToStaticMarkup(await TicketPage({ params: Promise.resolve({ ticketId: TICKET_ID }) }))
    expect(html).toContain('support@resolve.example · OPS_SUPPORT')
    expect(html).not.toContain('Staff sign-in pending connection')
    expect(html).toContain('data-ops-action="resolve-ticket"')
    expect(html).toContain('data-ops-action="close-ticket"')
  })

  it('forbids reviewer from resolving and persists resolve -> close transitions + audit_log for support staff', async () => {
    await signIn(REVIEWER_ID, 'reviewer@resolve.example', 'OPS_READONLY')
    expect((await post({ action: 'resolve' })).status).toBe(403)

    await signIn(SUPPORT_ID, 'support@resolve.example', 'OPS_SUPPORT')
    expect((await post({ action: 'resolve' })).status).toBe(200)
    expect((await post({ action: 'close' })).status).toBe(200)
    // Resolved after closed must return 409 conflict
    expect((await post({ action: 'resolve' })).status).toBe(409)

    const verify = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const t = await tx.query<{ status: string; assignee_id: string }>('SELECT status, assignee_id::text FROM ticket WHERE id = $1::uuid', [TICKET_ID])
      const a = await tx.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE target_id = $1::uuid AND action IN ('support.ticket.resolve', 'support.ticket.close') ORDER BY created_at ASC`,
        [TICKET_ID],
      )
      return { ticket: t.rows[0], actions: a.rows.map((r) => r.action) }
    })

    expect(verify.ticket).toEqual({ status: 'CLOSED', assignee_id: SUPPORT_ID })
    expect(verify.actions).toEqual(['support.ticket.resolve', 'support.ticket.close'])
  })
})
