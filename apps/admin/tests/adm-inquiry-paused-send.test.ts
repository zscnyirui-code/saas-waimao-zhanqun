// D3-10: while platform sending is paused for a merchant, sending a reply is refused by the database. The route names the
// reason, the send buttons say it in both languages, and the draft stays.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { inquiryMailRefusal } from '@/app/inquiries/studio/inquiry-studio-model'
import { refusedSendText } from '@/lib/refused-send-text'

const ORIGIN = 'https://admin.neutral-host.test'
const tenant = '46000000-0000-4000-8000-000000000010'
const user = '46000000-0000-4000-8000-000000000011'

describe('reply-send route while platform sending is paused', () => {
  let tdb: TestDb
  const sql = <T>(text: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text)).rows
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    ctx.session = { tenantId: tenant, userId: user }
    await sql(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES ('${tenant}', 'paused', 'T', 'T', 'CN', 'ONBOARDING')`)
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ('${user}', 'o@p.example', 'O')`)
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${tenant}', '${user}', 'OWNER', 'ACTIVE')`)
    await sql(`INSERT INTO inquiry_setting (tenant_id, sending_paused_at, sending_pause_reason) VALUES ('${tenant}', now(), 'BOUNCE_RATE')`)
  }, 120_000)
  afterAll(() => tdb.close())

  it('409 names the pause, both languages say it, nothing is queued and the draft stays', async () => {
    const [inquiry] = await sql<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, channel, buyer_email, message) VALUES ('${tenant}', 'MANUAL', 'b@x.example', 'hi') RETURNING id`,
    )
    const [draft] = await sql<{ id: string }>(`INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, subject, body, created_by)
      VALUES ('${tenant}', '${inquiry?.id}', 'USER', 'en', 'Re: pumps', 'Hello', '${user}') RETURNING id`)
    const res = await SEND(
      new Request(`${ORIGIN}/api/x`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ draftId: draft?.id, idempotencyKey: 'paused-reply-key-1' }),
      }),
      { params: Promise.resolve({ inquiryId: inquiry?.id ?? '' }) },
    )
    expect(res.status).toBe(409)
    expect(await res.clone().json()).toMatchObject({ code: 'conflict', reason: 'sending_paused' })
    expect(await refusedSendText(res.clone(), 'en')).toContain('Sending is paused')
    expect(await refusedSendText(res.clone(), 'zh-CN')).toContain('代发已暂停')
    expect(inquiryMailRefusal('sending_paused')).toBe('paused')
    expect(await sql(`SELECT status FROM reply_draft WHERE id = '${draft?.id}'`)).toEqual([{ status: 'DRAFT' }])
    expect(await sql(`SELECT 1 FROM outbound_message WHERE tenant_id = '${tenant}'`)).toEqual([])
  })
})
