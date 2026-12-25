// #104 支持访问（A2-08）：运营台从工单发起，所有者同意、拒绝、提前结束；到期自动失效；别的工作区看不到。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { approveSupportAccessInDb, endSupportAccessInDb, loadSupportAccessFromDb } from '../../admin/src/server/support-access-pg'
import { GET, POST } from '../src/app/api/ops/tickets/[ticketId]/route'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-support-access-test-signing-secret'
const ORIGIN = 'https://ops.example.test'
const SUPPORT_ID = 'e1000000-0000-4000-8000-000000000001'
const REVIEWER_ID = 'e1000000-0000-4000-8000-000000000002'
const OWNER_A = 'a1000000-0000-4000-8000-000000000011'
const SALES_A = 'a1000000-0000-4000-8000-000000000012'
const OWNER_B = 'b2000000-0000-4000-8000-000000000011'
const TENANT_A = 'a1000000-0000-4000-8000-000000000001'
const TENANT_B = 'b2000000-0000-4000-8000-000000000002'
const TICKET_ID = 'c1000000-0000-4000-8000-000000000001'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

let tdb: TestDb
let admin: ReturnType<typeof createEntryDb>

const owner = { userId: OWNER_A, tenantId: TENANT_A } as never
const sales = { userId: SALES_A, tenantId: TENANT_A } as never
const otherOwner = { userId: OWNER_B, tenantId: TENANT_B } as never

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const asSupport = () => signIn(SUPPORT_ID, 'support@platform.example', 'OPS_SUPPORT')

const ctx = { params: Promise.resolve({ ticketId: TICKET_ID }) }
const request = (minutes = 60) =>
  POST(
    new Request(`${ORIGIN}/api/ops/tickets/${TICKET_ID}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({ action: 'request-access', reason: 'Check the blank product page', minutes }),
    }),
    ctx,
  )
const opsView = async () => (await (await GET(new Request(`${ORIGIN}/api/ops/tickets/${TICKET_ID}`), ctx)).json()).supportAccess

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  admin = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'support@platform.example', 'Support Agent', now()),
         ($2, 'reviewer@platform.example', 'Read Reviewer', now()),
         ($3, 'owner@alpha.example', 'Alpha Owner', now()),
         ($4, 'sales@alpha.example', 'Alpha Sales', now()),
         ($5, 'owner@beta.example', 'Beta Owner', now())`,
      [SUPPORT_ID, REVIEWER_ID, OWNER_A, SALES_A, OWNER_B],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'SUPPORT'), ($2, 'REVIEWER')`, [SUPPORT_ID, REVIEWER_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'alpha', 'Alpha Lamp Sdn Bhd', 'Alpha Lamp', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, 'beta', 'Beta Kettle Pte Ltd', 'Beta Kettle', 'SG', 'small_appliance', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER'), ($1, $3, 'SALES'), ($4, $5, 'OWNER')`, [
      TENANT_A,
      OWNER_A,
      SALES_A,
      TENANT_B,
      OWNER_B,
    ])
    await tx.query(`INSERT INTO ticket (id, tenant_id, category, subject, opened_by) VALUES ($1, $2, 'SITE', 'Product page is blank', $3)`, [
      TICKET_ID,
      TENANT_A,
      OWNER_A,
    ])
  })
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

describe('#104 support access from a ticket', () => {
  it('refuses staff roles that may not ask', async () => {
    await signIn(REVIEWER_ID, 'reviewer@platform.example', 'OPS_READONLY')
    expect((await request()).status).toBe(403)
  })

  it('request, refuse, request again, approve, end early; audited; owner only; other workspace sees nothing', async () => {
    await asSupport()
    expect((await request()).status).toBe(200)
    expect((await request()).status).toBe(409)

    expect(await loadSupportAccessFromDb(admin, sales)).toBeNull()
    expect(await loadSupportAccessFromDb(admin, otherOwner)).toEqual({ grant: null, request: null, history: [] })
    const first = (await loadSupportAccessFromDb(admin, owner))?.request
    expect(first).toMatchObject({ staffName: 'Support Agent', requestedMinutes: 60, ticketSubject: 'Product page is blank' })
    const firstId = String(first?.id)
    expect(await approveSupportAccessInDb(admin, sales, firstId, 60)).toBe('forbidden')
    expect(await approveSupportAccessInDb(admin, otherOwner, firstId, 60)).toBe('not_found')
    expect(await endSupportAccessInDb(admin, otherOwner, firstId)).toBe('not_found')
    expect(await endSupportAccessInDb(admin, owner, firstId)).toBe('done')
    expect(await approveSupportAccessInDb(admin, owner, firstId, 60)).toBe('not_found')

    expect((await request(30)).status).toBe(200)
    const secondId = String((await loadSupportAccessFromDb(admin, owner))?.request?.id)
    const approved = await approveSupportAccessInDb(admin, owner, secondId, 30)
    expect(approved).toMatchObject({ status: 'APPROVED' })
    const grant = (await loadSupportAccessFromDb(admin, owner))?.grant
    expect(Date.parse(String(grant?.expiresAt)) - Date.parse(String(grant?.approvedAt))).toBe(30 * 60_000)
    expect(await endSupportAccessInDb(admin, owner, secondId)).toBe('done')
    expect((await opsView()).map((row: { status: string }) => row.status)).toEqual(['REVOKED', 'DENIED'])

    const actions = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ action: string }>(`SELECT action FROM audit_log WHERE action LIKE 'support.access.%' ORDER BY created_at`)).rows
    })
    expect(actions.map((row) => row.action)).toEqual([
      'support.access.request',
      'support.access.deny',
      'support.access.request',
      'support.access.approve',
      'support.access.revoke',
    ])
  })

  it('an approved grant expires by itself', async () => {
    await asSupport()
    expect((await request(30)).status).toBe(200)
    const id = String((await loadSupportAccessFromDb(admin, owner))?.request?.id)
    await approveSupportAccessInDb(admin, owner, id, 1)
    // 让时间过去：表的守卫不许改到期时间，测试里临时停掉再恢复
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE support_access_grant DISABLE TRIGGER support_access_grant_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE support_access_grant SET decided_at = now() - interval '1 hour', expires_at = now() - interval '59 minutes' WHERE id = $1`, [id])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE support_access_grant ENABLE TRIGGER support_access_grant_guard')
    })
    expect((await loadSupportAccessFromDb(admin, owner))?.grant).toMatchObject({ id, status: 'EXPIRED' })
    expect(await endSupportAccessInDb(admin, owner, id)).toBe('not_found')
    expect((await opsView())[0]).toMatchObject({ id, status: 'EXPIRED' })
  })
})
