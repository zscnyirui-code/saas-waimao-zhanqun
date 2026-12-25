// D3-09 reminders after 3/7/14 days without news, and the D3-10 per-tenant daily limit on platform replies. Real handlers,
// migrations and `admin` database entry.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { PUT } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET, POST } from '@/app/api/merchant/inquiry-follow-ups/route'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `43000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), viewer: id(13), inquiry: id(31), second: id(32) }
const B = { tenant: id(2), owner: id(12) }
let tdb: TestDb

const request = (method: string, body: unknown) =>
  new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

const admin = (sql: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<Record<string, unknown>>(sql)).rows
  })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  vi.stubEnv('RESEND_API_KEY', '')
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES
      ('${A.tenant}', 'follow-a', 'A', 'Acme', 'CN', 'ONBOARDING'), ('${B.tenant}', 'follow-b', 'B', 'Bee', 'CN', 'ONBOARDING');
    INSERT INTO user_account (id, email, display_name) VALUES
      ('${A.owner}', 'owner@a.example', 'O'), ('${A.viewer}', 'viewer@a.example', 'V'), ('${B.owner}', 'owner@b.example', 'O');
    INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenant}', '${A.owner}', 'OWNER', 'ACTIVE'),
      ('${A.tenant}', '${A.viewer}', 'VIEWER', 'ACTIVE'), ('${B.tenant}', '${B.owner}', 'OWNER', 'ACTIVE');
    INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message) VALUES
      ('${A.inquiry}', '${A.tenant}', 'MANUAL', 'Buyer One', 'one@x.example', 'hi'),
      ('${A.second}', '${A.tenant}', 'MANUAL', 'Buyer Two', 'two@x.example', 'hi');
    COMMIT`)
}, 120_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb.close()
})

async function reply(inquiryId: string, key: string) {
  const params = { params: Promise.resolve({ inquiryId }) }
  const saved = await (await PUT(request('PUT', { language: 'en', subject: 'Re', body: 'Our answer', pendingFields: [] }), params)).json()
  return SEND(request('POST', { draftId: saved.draft.id, idempotencyKey: key }), params)
}

// A reply that went out `days` ago: the provider accepted it, then time passed
const sentDaysAgo = async (days: number) => {
  await admin(`UPDATE outbound_message SET provider = 'resend', provider_message_id = 'msg-' || id, status = 'SENT' WHERE status = 'QUEUED'`)
  // sent_at is written once by the guard trigger, so the table owner lifts it to move the clock
  await tdb.execWithNotices(`BEGIN;
    ALTER TABLE reply_draft DISABLE TRIGGER reply_draft_guard;
    SET LOCAL ROLE app_platform;
    UPDATE reply_draft SET sent_at = now() - make_interval(days => ${days}) WHERE status = 'SENT';
    RESET ROLE;
    ALTER TABLE reply_draft ENABLE TRIGGER reply_draft_guard; COMMIT`)
}

const list = async () => (await (await GET()).json()) as { reminders: { id: string; stageDays: number; buyer: string }[]; sending: object }

it('reminds after 3 and 7 days, stores the reminder and the draft, and can be stopped', async () => {
  ctx.session = { tenantId: A.tenant, userId: A.owner }
  expect((await reply(A.inquiry, 'follow-up-key-000001')).status).toBe(200)
  expect((await list()).reminders).toEqual([])

  await sentDaysAgo(3)
  const first = await list()
  expect(first.reminders).toMatchObject([{ buyer: 'Buyer One', stageDays: 3 }])
  expect(first.sending).toEqual({ sentToday: 1, dailyLimit: 100, paused: false })
  expect((await list()).reminders[0]?.id).toBe(first.reminders[0]?.id)

  await sentDaysAgo(8)
  const later = await list()
  expect(later.reminders).toMatchObject([{ stageDays: 7 }])
  expect(await admin(`SELECT status FROM task ORDER BY idempotency_key`)).toEqual([{ status: 'CANCELLED' }, { status: 'OPEN' }])

  // Another workspace and a role that cannot reply get nothing
  ctx.session = { tenantId: B.tenant, userId: B.owner }
  expect((await list()).reminders).toEqual([])
  expect((await POST(request('POST', { taskId: later.reminders[0]?.id, action: 'dismiss' }))).status).toBe(404)
  ctx.session = { tenantId: A.tenant, userId: A.viewer }
  expect((await GET()).status).toBe(403)
  expect((await POST(request('POST', { taskId: later.reminders[0]?.id, action: 'dismiss' }))).status).toBe(403)

  ctx.session = { tenantId: A.tenant, userId: A.owner }
  expect((await POST(request('POST', { taskId: later.reminders[0]?.id, action: 'draft' }))).status).toBe(200)
  expect(await admin(`SELECT tone, status FROM reply_draft WHERE idempotency_key LIKE 'followup:%'`)).toEqual([{ tone: 'FOLLOW_UP', status: 'DRAFT' }])
  expect((await POST(request('POST', { taskId: later.reminders[0]?.id, action: 'dismiss' }))).status).toBe(200)
  await sentDaysAgo(20)
  expect((await list()).reminders).toEqual([])
})

it('refuses a reply over the daily limit and keeps the draft', async () => {
  ctx.session = { tenantId: A.tenant, userId: A.owner }
  await admin(`INSERT INTO inquiry_setting (tenant_id, daily_send_limit) VALUES ('${A.tenant}', 1)
                 ON CONFLICT (tenant_id) DO UPDATE SET daily_send_limit = 1 RETURNING 1`)
  const before = await admin('SELECT count(*)::int AS n FROM outbound_message')
  const refused = await reply(A.second, 'follow-up-key-000002')
  expect(refused.status).toBe(409)
  expect(await admin('SELECT count(*)::int AS n FROM outbound_message')).toEqual(before)
  expect(await admin(`SELECT status FROM reply_draft WHERE inquiry_id = '${A.second}'`)).toEqual([{ status: 'DRAFT' }])
  expect((await list()).sending).toEqual({ sentToday: 1, dailyLimit: 1, paused: false })

  await admin(`UPDATE inquiry_setting SET daily_send_limit = 2 RETURNING 1`)
  expect((await reply(A.second, 'follow-up-key-000003')).status).toBe(200)
})
