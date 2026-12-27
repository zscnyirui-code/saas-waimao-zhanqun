// D3-10 / R-116: platform staff lift a paused merchant's e-mail sending on /enforcement, with a reason and an audit row.
// The merchant cannot lift it. Real migrations and row-level security on PGlite.
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/enforcement/mail-sending/route'
import EnforcementPage from '../src/app/enforcement/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-mail-sending-test-secret-0000001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0f3a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: uid(1), owner: uid(11), tag: 'a' }
const B = { tenant: uid(2), owner: uid(12), tag: 'b' }
const ADMIN = uid(21)
const OPS = uid(22)
const SUPPORT = uid(23)
const REVIEWER = uid(24)
const REASON = 'Merchant removed the dead addresses from their list'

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

type Role = 'app_platform' | 'app_auth'
const sql = async <T>(text: string, role: Role = 'app_platform'): Promise<T[]> =>
  tdb.admin.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${role}`)
    return (await tx.query<T>(text)).rows as T[]
  })

/** What the merchant's own owner can do: app_user under row-level security. */
const asMerchant = <T>(who: typeof A, text: string): Promise<T[]> =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_user')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [who.tenant, who.owner])
    return (await tx.query<T>(text)).rows as T[]
  })

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const asOps = () => signIn(OPS, 'ops@platform.test', 'OPERATIONS')

async function resume(body: Record<string, unknown>, origin = ORIGIN) {
  const res = await POST(
    new Request(`${ORIGIN}/api/ops/enforcement/mail-sending`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(body),
    }),
  )
  return { status: res.status, body: (await res.json()) as { alreadyResumed?: boolean } }
}
const html = async () => renderToStaticMarkup(await EnforcementPage({ searchParams: Promise.resolve({}) }))
const setting = async (who: typeof A) =>
  (
    await sql<{ paused: boolean; reason: string | null; resumed: string | null }>(
      `SELECT sending_paused_at IS NOT NULL AS paused, sending_pause_reason AS reason, sending_resumed_at::text AS resumed
         FROM inquiry_setting WHERE tenant_id = '${who.tenant}'`,
    )
  )[0]
const audits = () =>
  sql<{ tenant_id: string; staff_id: string; actor_type: string; access_reason: string }>(
    `SELECT tenant_id::text, staff_id::text, actor_type, access_reason FROM audit_log WHERE action = 'inquiry.sending_resumed'`,
  )
const hardBounce = (messageId: string) => sql(`SELECT d3_record_delivery_event('${messageId}', 'HARD_BOUNCE')`, 'app_auth')

/** The owner presses send on one prepared draft. */
async function memberReply(who: typeof A, n: number) {
  const email = `${who.tag}${n}@buyers.example`
  return asMerchant(
    who,
    `INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
     SELECT i.tenant_id, i.id, d.id, 'REPLY', 'inquiries@mail.platform.example', '${email}', 'Re', 'Hello', 'member:' || i.id, '${who.owner}', now()
       FROM inquiry i JOIN reply_draft d ON d.tenant_id = i.tenant_id AND d.inquiry_id = i.id WHERE i.buyer_email = '${email}' RETURNING id`,
  )
}

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, status) VALUES
      ('${A.tenant}', 'paused-a', 'Alpha Lamp Co.', 'Alpha Lamp', 'MY', 'ONBOARDING'),
      ('${B.tenant}', 'paused-b', 'Beta Pump Co.', 'Beta Pump', 'MY', 'ONBOARDING');
    INSERT INTO user_account(id, email, display_name) VALUES
      ('${A.owner}', 'a@shop.test', 'a'), ('${B.owner}', 'b@shop.test', 'b'), ('${ADMIN}', 'admin@platform.test', 'Admin'),
      ('${OPS}', 'ops@platform.test', 'Ops'), ('${SUPPORT}', 'support@platform.test', 'Sup'), ('${REVIEWER}', 'reviewer@platform.test', 'Rev');
    INSERT INTO staff_account(user_id, role) VALUES
      ('${ADMIN}', 'PLATFORM_ADMIN'), ('${OPS}', 'OPERATIONS'), ('${SUPPORT}', 'SUPPORT'), ('${REVIEWER}', 'REVIEWER');
    INSERT INTO membership(tenant_id, user_id, role, status) VALUES ('${A.tenant}', '${A.owner}', 'OWNER', 'ACTIVE'), ('${B.tenant}', '${B.owner}', 'OWNER', 'ACTIVE');
    RESET ROLE;
  `)
  // each merchant: 22 sent replies, 3 unsent drafts, then 2 permanent bounces that pause sending
  for (const who of [A, B]) {
    await sql(`INSERT INTO inquiry (tenant_id, channel, buyer_email, message)
      SELECT '${who.tenant}', 'MANUAL', '${who.tag}' || n || '@buyers.example', 'hi' FROM generate_series(1, 25) n`)
    await sql(`INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, subject, body, created_by)
      SELECT tenant_id, id, 'USER', 'en', 'Re', 'Hello', '${who.owner}' FROM inquiry WHERE tenant_id = '${who.tenant}'`)
    await sql(`INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
      SELECT i.tenant_id, i.id, d.id, 'REPLY', 'inquiries@mail.platform.example', i.buyer_email, 'Re', 'Hello', 'fixture:' || i.id, '${who.owner}', now()
        FROM inquiry i JOIN reply_draft d ON d.tenant_id = i.tenant_id AND d.inquiry_id = i.id
       WHERE i.tenant_id = '${who.tenant}' AND i.buyer_email !~ '^${who.tag}(23|24|25)@'`)
    await sql(`UPDATE outbound_message SET status = 'SENT', provider = 'resend', provider_message_id = split_part(to_email, '@', 1)
      WHERE tenant_id = '${who.tenant}'`)
    await hardBounce(`${who.tag}1`)
    await hardBounce(`${who.tag}2`)
  }
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('resume a paused merchant (D3-10)', () => {
  it('lists paused merchants with reason and counts; the button is only for writer roles', async () => {
    expect(await setting(A)).toMatchObject({ paused: true, reason: 'BOUNCE_RATE' })
    await asOps()
    const page = await html()
    expect(page).toContain(`data-paused-sender="${A.tenant}"`)
    expect(page).toContain(`data-paused-sender="${B.tenant}"`)
    expect(page).toContain('Bounce rate over the limit')
    expect(page).toContain('Replies sent: 22 · Permanent bounces: 2 · Spam reports: 0')
    expect(page).toContain('Resume sending')
    await signIn(SUPPORT, 'support@platform.test', 'SUPPORT')
    const readOnly = await html()
    expect(readOnly).toContain(`data-paused-sender="${A.tenant}"`)
    expect(readOnly).not.toContain('Resume sending</button>')
  })

  it('the merchant owner cannot clear the pause', async () => {
    for (const statement of [
      `UPDATE inquiry_setting SET sending_paused_at = NULL, sending_pause_reason = NULL`,
      `UPDATE inquiry_setting SET sending_resumed_at = now()`,
      `DELETE FROM inquiry_setting`,
      `INSERT INTO inquiry_setting (tenant_id) VALUES ('${A.tenant}') ON CONFLICT (tenant_id) DO UPDATE SET sending_paused_at = NULL`,
    ]) {
      await expect(asMerchant(A, statement)).rejects.toThrow(/permission denied/)
    }
    expect((await setting(A))?.paused).toBe(true)
  })

  it('refuses everyone but platform administrators and operations staff, and requires a reason', async () => {
    const body = { tenantId: A.tenant, reason: REASON }
    expect((await resume(body)).status).toBe(401)
    await signIn(SUPPORT, 'support@platform.test', 'SUPPORT')
    expect((await resume(body)).status).toBe(403)
    await signIn(REVIEWER, 'reviewer@platform.test', 'REVIEWER')
    expect((await resume(body)).status).toBe(403)
    // a merchant owner holding a forged staff session is not on the staff list
    await signIn(A.owner, 'a@shop.test', 'PLATFORM_ADMIN')
    expect((await resume(body)).status).toBe(403)
    await asOps()
    expect((await resume(body, 'https://evil.example')).status).toBe(403)
    expect((await resume({ tenantId: A.tenant, reason: '  no ' })).status).toBe(400)
    expect((await resume({ tenantId: 'nope', reason: REASON })).status).toBe(400)
    expect((await resume({ tenantId: uid(999), reason: REASON })).status).toBe(404)
    expect((await setting(A))?.paused).toBe(true)
    expect(await audits()).toEqual([])
  })

  it('lifts one merchant only, audits it, lets a reply go out again, ignores old bounces and answers a repeat', async () => {
    await expect(memberReply(A, 23)).rejects.toThrow()
    await asOps()
    expect(await resume({ tenantId: A.tenant, reason: REASON })).toMatchObject({ status: 200, body: { alreadyResumed: false } })

    const lifted = await setting(A)
    expect(lifted).toMatchObject({ paused: false, reason: null })
    expect(lifted?.resumed).not.toBeNull()
    expect(await setting(B)).toEqual({ paused: true, reason: 'BOUNCE_RATE', resumed: null })
    expect(await audits()).toEqual([{ tenant_id: A.tenant, staff_id: OPS, actor_type: 'STAFF', access_reason: REASON }])

    expect(await memberReply(A, 23)).toHaveLength(1)
    await expect(memberReply(B, 23)).rejects.toThrow()
    await hardBounce('a3')
    await hardBounce('a4')
    expect((await setting(A))?.paused).toBe(false)

    await signIn(ADMIN, 'admin@platform.test', 'PLATFORM_ADMIN')
    expect(await resume({ tenantId: A.tenant, reason: REASON })).toMatchObject({ status: 200, body: { alreadyResumed: true } })
    expect((await setting(A))?.resumed).toBe(lifted?.resumed)
    expect(await audits()).toHaveLength(1)
    await asOps()
    expect(await html()).not.toContain(`data-paused-sender="${A.tenant}"`)
  })
})
