// Faults found walking the merchant journey: an assigned colleague was never told, the home to-do counted answered
// inquiries, the typed company was lost, the follow-up reminder ignored the buyer's answer and the unread reminder time
// was saved but never used. Real migrations and database entries; the mail provider is a local stub.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb, queueInquiryReceiptInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

const browser = vi.hoisted(() => ({
  getDb: vi.fn(),
  session: null as null | { tenantId: string; userId: string },
  headers: {} as Record<string, string>,
}))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(browser.headers), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getRequestConfig: (config: unknown) => config,
  getTranslations: async () => (key: string) => key,
}))

import { GET as readDetail } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { loadCustomerRows } from '@/app/customers/customer-rows'
import InquiryDetailPage from '@/app/inquiries/[inquiryId]/page'
import { handOffContact } from '@/server/contact-handoff'
import { loadAdminHomeLiveSnapshot } from '@/server/home-dashboard-pg'
import { syncFollowUps } from '@/server/inquiry-follow-ups'
import { createManualInquiry } from '@/server/manual-inquiry'
import {
  approveAndSendMerchantInquiryReply,
  assignMerchantInquiry,
  listMerchantInboxInquiries,
  saveMerchantInquiryReplyDraft,
} from '@/server/merchant-inquiries-workbench'
import { sweepNotifications } from '@/server/notification-sweep'
import { offboardMemberInDb } from '@/server/team-members-pg'
import { readWeeklyTodos } from '@/server/weekly-todos'

const uid = (n: number) => `f0110000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B, SALES_A] = [uid(1), uid(2), uid(3), uid(4), uid(5)]
const DOMAIN = 'reply.mail.test'

describe('merchant walk faults', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const sent: { to: string[]; subject: string }[] = []
  let messageSeq = 0

  const rows = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  /** Moves stored timestamps into the past, which the table guards refuse. */
  const backdate = (table: string, sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(sql, params)
      await tx.query('RESET ROLE')
      await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    })
  const worker = () => createEntryDb(tdb.appDriver, 'worker')
  const owner = (tenant = TENANT_A) => ({ tenantId: tenant, userId: tenant === TENANT_A ? OWNER_A : OWNER_B }) as never
  const sales = { tenantId: TENANT_A, userId: SALES_A } as never
  const mailsTo = (email: string, subject: string) => sent.filter((m) => m.to[0] === email && m.subject === subject).length
  const notices = (inquiryId: string, type: string) =>
    rows<{ user_id: string }>(`SELECT user_id FROM notification WHERE event_type = $2 AND payload ->> 'inquiryId' = $1 ORDER BY user_id`, [inquiryId, type])

  let seq = 0
  const webInquiry = async (tenant: string, email: string, extra: Record<string, string> = {}) => {
    const edge = createEntryDb(tdb.appDriver, 'edge')
    seq += 1
    const key = `walk-intake-key-${1000 + seq}`
    await acceptPublicInquiryInDb(
      edge,
      { tenantId: tenant },
      { idempotencyKey: key, message: 'Price please', consent: { explicit: true }, buyerName: `Buyer ${seq}`, buyerEmail: email, ...extra },
    )
    const mail = await queueInquiryReceiptInDb(edge, tenant, {
      idempotencyKey: key,
      fromEmail: 'no-reply@mail.test',
      subject: '{{company}}',
      body: '{{company}}',
      chinese: false,
      provider: null,
      inboundDomain: DOMAIN,
    })
    const [row] = await rows<{ inquiry_id: string }>('SELECT inquiry_id FROM outbound_message WHERE id = $1', [mail?.id])
    return { id: row?.inquiry_id as string, token: (mail?.reply_to_email as string).slice(2, 34) }
  }

  const reply = async (who: never, id: string) => {
    const { draft } = await saveMerchantInquiryReplyDraft(db, who, id, { language: 'en', subject: 'Re', body: 'Hello', pendingFields: [] })
    await approveAndSendMerchantInquiryReply(db, who, id, { draftId: draft.id, idempotencyKey: `walk-reply-${id}` })
  }

  const buyerAnswers = (token: string, emailId: string, from: string) =>
    createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: uid(0) }, (tx) =>
      tx.query(`SELECT * FROM d3_store_inbound_mail($1, $2, $3, 'Re', 'We take 500', '[]'::jsonb, false, false, $4, 'Buyer reply', 'copy', 'resend')`, [
        token,
        emailId,
        from,
        'no-reply@mail.test',
      ]),
    )

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@mail.test')
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)))
      messageSeq += 1
      return Response.json({ id: `m-${messageSeq}` })
    })
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
          ($1, 'walk-a', 'Alpha Ltd', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
          ($2, 'walk-b', 'Beta Ltd', '乙', 'VN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      for (const [user, email, tenant, role] of [
        [OWNER_A, 'owner@walk-a.test', TENANT_A, 'OWNER'],
        [OWNER_B, 'owner@walk-b.test', TENANT_B, 'OWNER'],
        [SALES_A, 'sales@walk-a.test', TENANT_A, 'SALES'],
      ]) {
        await tx.query(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, $2, 'en')`, [user, email])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user, role])
      }
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  }, 60_000)

  it('tells an assigned colleague once, by bell and mail, and not someone who assigns to themselves', async () => {
    const one = await webInquiry(TENANT_A, 'one@buyer.test')
    const own = await webInquiry(TENANT_A, 'own@buyer.test')
    await assignMerchantInquiry(db, owner(), one.id, { assigneeId: SALES_A })
    await assignMerchantInquiry(db, owner(), one.id, { assigneeId: SALES_A })
    await assignMerchantInquiry(db, sales, own.id, {})
    expect(await notices(one.id, 'inquiry.assigned')).toEqual([{ user_id: SALES_A }])
    expect(await notices(own.id, 'inquiry.assigned')).toEqual([])
    await sweepNotifications(worker())
    await sweepNotifications(worker())
    expect(mailsTo('sales@walk-a.test', 'An inquiry was assigned to you')).toBe(1)
    expect(sent.filter((m) => m.to[0] === 'owner@walk-b.test' && m.subject.includes('assigned'))).toEqual([])
  })

  it('mails the assignee about the buyer’s answer once, unless they turned mail off', async () => {
    const one = await webInquiry(TENANT_A, 'answer@buyer.test')
    await assignMerchantInquiry(db, owner(), one.id, { assigneeId: SALES_A })
    await reply(owner(), one.id)
    await buyerAnswers(one.token, 'walk-answer-1', 'answer@buyer.test')
    await buyerAnswers(one.token, 'walk-answer-1', 'answer@buyer.test')
    await sweepNotifications(worker())
    await sweepNotifications(worker())
    expect(mailsTo('sales@walk-a.test', 'Buyer replied')).toBe(1)
    // the owner already gets the copy of the answer itself
    expect(mailsTo('owner@walk-a.test', 'Buyer replied')).toBe(0)
    expect(mailsTo('owner@walk-b.test', 'Buyer replied')).toBe(0)

    await rows(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, $2, 'inquiry.buyer_replied', '{}')`, [TENANT_A, SALES_A])
    await buyerAnswers(one.token, 'walk-answer-2', 'answer@buyer.test')
    await sweepNotifications(worker())
    expect(mailsTo('sales@walk-a.test', 'Buyer replied')).toBe(1)
  })

  it('counts unanswered inquiries on the home page as the weekly page does', async () => {
    const answered = await webInquiry(TENANT_A, 'answered@buyer.test')
    await reply(owner(), answered.id)
    const won = await webInquiry(TENANT_A, 'won@buyer.test')
    await rows(`UPDATE inquiry SET status = 'WON' WHERE id = $1`, [won.id])
    await webInquiry(TENANT_A, 'waiting@buyer.test')
    await webInquiry(TENANT_B, 'waiting@buyer.test')
    const weekly = (await readWeeklyTodos(owner())).find((t) => t.key === 'unanswered')?.count as number
    const home = (await loadAdminHomeLiveSnapshot(db, owner()))?.todos.unrepliedInquiries
    expect(home).toBe(weekly)
    const [all] = await rows<{ n: number }>('SELECT count(*)::int AS n FROM inquiry WHERE tenant_id = $1', [TENANT_A])
    expect(weekly).toBeLessThan(all?.n as number)
    expect((await loadAdminHomeLiveSnapshot(db, owner(TENANT_B)))?.todos.unrepliedInquiries).toBe(1)
  })

  it('keeps the company the buyer typed on the new customer and leaves the column empty without one', async () => {
    await webInquiry(TENANT_A, 'typed@acme.test', { buyerCompany: ' Acme GmbH ' })
    await webInquiry(TENANT_A, 'second@acme.test', { buyerCompany: 'acme gmbh' })
    await webInquiry(TENANT_A, 'typed@acme.test', { buyerCompany: 'Another Ltd' })
    await webInquiry(TENANT_A, 'none@buyer.test')
    await webInquiry(TENANT_B, 'typed@acme.test', { buyerCompany: 'Acme GmbH' })
    await createManualInquiry(db, owner(), {
      idempotencyKey: uid(900),
      buyerName: 'Booth Visitor',
      buyerEmail: 'booth@show.test',
      buyerCompany: 'Show Co',
      message: 'met at the fair',
    })
    const list = (await loadCustomerRows(owner()))?.rows ?? []
    const column = (email: string) => list.find((r) => r.email === email)?.companyName
    expect(column('typed@acme.test')).toBe('Acme GmbH')
    expect(column('second@acme.test')).toBe('Acme GmbH')
    expect(column('booth@show.test')).toBe('Show Co')
    expect(column('none@buyer.test')).toBe('')
    expect(await rows('SELECT tenant_id, name FROM company ORDER BY tenant_id, name')).toEqual([
      { tenant_id: TENANT_A, name: 'Acme GmbH' },
      { tenant_id: TENANT_A, name: 'Show Co' },
      { tenant_id: TENANT_B, name: 'Acme GmbH' },
    ])
  })

  it('does not ask to follow up a buyer who has answered since the reply', async () => {
    const answered = await webInquiry(TENANT_A, 'later@buyer.test')
    const silent = await webInquiry(TENANT_A, 'silent@buyer.test')
    for (const i of [answered, silent]) {
      await reply(owner(), i.id)
      await backdate('reply_draft', `UPDATE reply_draft SET sent_at = now() - interval '4 days' WHERE inquiry_id = $1`, [i.id])
    }
    expect((await syncFollowUps(db, owner())).reminders.map((r) => r.inquiryId).sort()).toEqual([answered.id, silent.id].sort())
    await buyerAnswers(answered.token, 'walk-later-1', 'later@buyer.test')
    expect((await syncFollowUps(db, owner())).reminders.map((r) => r.inquiryId)).toEqual([silent.id])
    expect(await rows(`SELECT status FROM task WHERE inquiry_id = $1`, [answered.id])).toEqual([{ status: 'CANCELLED' }])
  })

  it('reminds once about an unread inquiry after the saved time', async () => {
    await rows('DELETE FROM inquiry WHERE true')
    await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
    await rows(
      `INSERT INTO notification_pref (tenant_id, event_type, inquiry_remind_minutes, inquiry_escalate_minutes) VALUES ($1, '*', 1, 10080), ($2, '*', 600, 10080)`,
      [TENANT_A, TENANT_B],
    )
    const unread = await webInquiry(TENANT_A, 'unread@buyer.test')
    const read = await webInquiry(TENANT_A, 'read@buyer.test')
    const other = await webInquiry(TENANT_B, 'unread@buyer.test')
    await rows(`UPDATE notification SET read_at = now() WHERE user_id = $2 AND payload ->> 'inquiryId' = $1`, [read.id, OWNER_A])
    await backdate('inquiry', `UPDATE inquiry SET received_at = now() - interval '10 minutes' WHERE id = ANY($1::uuid[])`, [[unread.id, read.id, other.id]])
    sent.length = 0
    await sweepNotifications(worker())
    await sweepNotifications(worker())
    expect(await notices(unread.id, 'inquiry.unattended')).toEqual([{ user_id: OWNER_A }, { user_id: SALES_A }])
    expect(await notices(read.id, 'inquiry.unattended')).toEqual([])
    expect(await notices(other.id, 'inquiry.unattended')).toEqual([])
    expect(mailsTo('owner@walk-a.test', 'An inquiry is still unread')).toBe(1)
  })

  it('marks a member’s own new-inquiry notice read when they open the inquiry, and only then', async () => {
    const viaApi = await webInquiry(TENANT_A, 'opened-api@buyer.test')
    const viaPage = await webInquiry(TENANT_A, 'opened-page@buyer.test')
    const other = await webInquiry(TENANT_B, 'opened-b@buyer.test')
    const read = async (id: string) =>
      (
        await rows<{ user_id: string }>(
          `SELECT user_id FROM notification WHERE dedupe_key = 'inquiry.received:' || $1::text AND read_at IS NOT NULL ORDER BY user_id`,
          [id],
        )
      ).map((r) => r.user_id)
    const get = (id: string, headers: Record<string, string> = {}) =>
      readDetail(new Request(`https://admin.test/api/merchant/inquiries/${id}`, { headers }), {
        params: Promise.resolve({ inquiryId: id }),
      })
    const open = (id: string) => InquiryDetailPage({ params: Promise.resolve({ inquiryId: id }) })

    browser.session = sales
    expect((await get(viaApi.id, { 'x-inquiry-preview': '1' })).status).toBe(200)
    expect((await get(viaApi.id, { 'sec-purpose': 'prefetch' })).status).toBe(200)
    await listMerchantInboxInquiries(db, sales)
    browser.headers = { 'next-router-prefetch': '1' }
    await open(viaPage.id)
    expect([await read(viaApi.id), await read(viaPage.id)]).toEqual([[], []])

    browser.headers = {}
    expect((await get(viaApi.id)).status).toBe(200)
    await open(viaPage.id)
    // another workspace's inquiry: not found, and its owner's notice stays unread
    expect((await get(other.id)).status).toBe(404)
    await open(other.id)
    expect([await read(viaApi.id), await read(viaPage.id), await read(other.id)]).toEqual([[SALES_A], [SALES_A], []])

    // the notice cannot be written: the inquiry is still served
    await tdb.admin.query('REVOKE UPDATE ON notification FROM app_user')
    browser.session = owner()
    expect((await get(viaApi.id)).status).toBe(200)
    expect(await read(viaApi.id)).toEqual([SALES_A])
    await tdb.admin.query('GRANT UPDATE ON notification TO app_user')
  })

  it('keeps the lock and retry against a customer merge in the web-intake contact function', async () => {
    const [fn] = await rows<{ body: string }>(`SELECT pg_get_functiondef('d4_contact_on_web_inquiry()'::regprocedure) AS body`)
    // without them a merge running at the same moment rolls the buyer's inquiry back (1371)
    expect(fn?.body).toMatch(/LOOP[\s\S]+FOR KEY SHARE;[\s\S]+END LOOP/)
  })

  const member = async (n: number, email: string) => {
    await rows(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, $2, 'en')`, [uid(n), email])
    const [row] = await rows<{ id: string }>(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE') RETURNING id`, [
      TENANT_A,
      uid(n),
    ])
    return { userId: uid(n), memberId: row?.id as string }
  }
  const assignedNotices = (userId: string) =>
    rows<{ payload: unknown }>(`SELECT payload FROM notification WHERE event_type = 'inquiry.assigned' AND user_id = $1`, [userId])

  it('sends one summary for a bulk hand-over, by customer or on offboarding', async () => {
    const leaving = await member(20, 'leaving@walk-a.test')
    const taking = await member(21, 'taking@walk-a.test')
    for (let n = 0; n < 3; n += 1) await webInquiry(TENANT_A, 'bulk@buyer.test')
    const [contact] = await rows<{ id: string }>(`SELECT id FROM contact WHERE tenant_id = $1 AND email = 'bulk@buyer.test'`, [TENANT_A])
    sent.length = 0
    await handOffContact(db, owner(), contact?.id as string, leaving.userId, 'yours now')
    expect(await assignedNotices(leaving.userId)).toEqual([{ payload: { kind: 'handover', count: 3 } }])
    const done = await offboardMemberInDb(db, owner(), leaving.memberId, {
      assigneeMemberId: taking.memberId,
      expectedVersion: 1,
      preserveFirstResponseDeadline: true,
    })
    expect(done).toMatchObject({ ok: true })
    expect(await assignedNotices(taking.userId)).toEqual([{ payload: { kind: 'handover', count: 3 } }])
    await sweepNotifications(worker())
    await sweepNotifications(worker())
    expect(mailsTo('taking@walk-a.test', '3 inquiries were assigned to you')).toBe(1)
    expect(sent.filter((m) => m.to[0] === 'taking@walk-a.test' && m.subject.includes('assigned'))).toHaveLength(1)
    expect(await assignedNotices(OWNER_B)).toEqual([])
  })

  it('notifies the automatic assignee of a typed inquiry once', async () => {
    const taking = await member(30, 'rule@walk-a.test')
    await rows(
      `INSERT INTO inquiry_setting (tenant_id, assignment_mode) VALUES ($1, 'ROUND_ROBIN')
                ON CONFLICT (tenant_id) DO UPDATE SET assignment_mode = 'ROUND_ROBIN'`,
      [TENANT_A],
    )
    await rows('INSERT INTO inquiry_assignment_rule (tenant_id, membership_id) VALUES ($1, $2)', [TENANT_A, taking.memberId])
    const { id } = await createManualInquiry(db, owner(), { idempotencyKey: uid(901), buyerName: 'Fair Visitor', message: 'met at the fair' })
    expect(await rows(`SELECT event_type FROM notification WHERE user_id = $2 AND payload ->> 'inquiryId' = $1`, [id, taking.userId])).toEqual([
      { event_type: 'inquiry.assigned' },
    ])
  })
})
