// D3-10: "monitor the bounce and complaint rate, pause platform sending when over the limit, keep the do-not-send list."
// The mail provider (Resend) reports deliveries, bounces and complaints with a signed POST to /api/webhooks/resend: headers
// svix-id, svix-timestamp, svix-signature = "v1,<base64 HMAC-SHA256 of id.timestamp.body>", key = base64 part of
// RESEND_WEBHOOK_SECRET ("whsec_<base64>"). Only member-sent replies count for the pause: receipts go to addresses anyone can
// type into the public form. Real handlers and migrations on PGlite, a made-up key, no network.
import { createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { GET as DELIVERIES } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/route'
import { PUT } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET as FOLLOW_UPS } from '@/app/api/merchant/inquiry-follow-ups/route'
import { GET as SUPPRESSIONS, DELETE as UNLIST } from '@/app/api/merchant/suppressions/route'
import { parseDeliveriesSnapshotPayload } from '@/app/inquiries/notification-recovery/notification-recovery-model'
import { InquiryNotificationRecoveryWorkbench } from '@/app/inquiries/notification-recovery/notification-recovery-workbench'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
const ROUTE = fileURLToPath(new URL('../src/app/api/webhooks/resend/route.ts', import.meta.url))
const KEY = Buffer.from('made-up-signing-key-for-tests')
const id = (n: number) => `43000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => ({ tenant: id(n), owner: id(100 + n), inquiry: id(200 + n) })
const [A, B, C, D] = [tenant(1), tenant(2), tenant(3), tenant(4)]
/** Each later test has its own workspace and an untouched one next to it. */
const pair = (n: number) => [tenant(n), tenant(n + 1)] as const
const [RECEIPTS, MIXED, SOFT_ONLY, UPGRADED, LIFTED, SHOWN, MANUAL, EARLY] = [pair(5), pair(7), pair(9), pair(31), pair(33), pair(35), pair(37), pair(39)]
const [ONE_COMPLAINER, ONE_BOUNCER, SOFT_COMPLAINT, MANUAL_BOUNCE, FOLLOWED] = [pair(41), pair(43), pair(45), pair(47), pair(49)]
const BUYER = 'buyer@shared.example'

/** What the running app answers at this address: 404 while the route file does not exist. */
async function deliver(request: Request): Promise<Response> {
  if (!existsSync(ROUTE)) return new Response('no such route', { status: 404 })
  const route = (await import(/* @vite-ignore */ ROUTE)) as { POST: (request: Request) => Promise<Response> }
  return route.POST(request)
}

interface EventOptions {
  readonly data?: Record<string, unknown>
  readonly eventId?: string
  readonly key?: Buffer
  /** Age of this delivery attempt (the signed svix-timestamp). */
  readonly ageSeconds?: number
  /** Age of the event itself (created_at), the same in every repeat. */
  readonly happenedMinutesAgo?: number
  readonly tamper?: (body: string) => string
}

function event(type: string, messageId: string, options: EventOptions = {}): Request {
  const body = JSON.stringify({
    type,
    created_at: new Date(Date.now() - (options.happenedMinutesAgo ?? 0) * 60_000).toISOString(),
    data: { email_id: messageId, to: [BUYER], ...options.data },
  })
  const eventId = options.eventId ?? `evt_${type}_${messageId}`
  const timestamp = String(Math.floor(Date.now() / 1000) - (options.ageSeconds ?? 0))
  const signature = createHmac('sha256', options.key ?? KEY)
    .update(`${eventId}.${timestamp}.${body}`)
    .digest('base64')
  return new Request(`${ORIGIN}/api/webhooks/resend`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'svix-id': eventId, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` },
    body: options.tamper ? options.tamper(body) : body,
  })
}
const HARD = { data: { bounce: { type: 'Permanent', subType: 'General', message: 'mailbox does not exist' } } }
const SOFT = { data: { bounce: { type: 'Transient', subType: 'MailboxFull', message: 'mailbox full' } } }

function request(method: string, body: unknown): Request {
  return new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

describe('D3-10 bounce and complaint events from the mail provider', () => {
  let tdb: TestDb
  let mails = 0
  let keys = 0

  const platform = <T>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  const statusOf = async (messageId: string) =>
    (await platform<{ status: string }>(`SELECT status FROM outbound_message WHERE provider_message_id = '${messageId}'`))[0]?.status
  const listed = (tenantId: string) =>
    platform<{ email: string; reason: string }>(`SELECT email, reason FROM suppression_list WHERE tenant_id = '${tenantId}' ORDER BY email`)
  const pause = async (tenantId: string) =>
    (
      await platform<{ paused: boolean; reason: string | null }>(
        `SELECT sending_paused_at IS NOT NULL AS paused, sending_pause_reason AS reason FROM inquiry_setting WHERE tenant_id = '${tenantId}'`,
      )
    )[0] ?? { paused: false, reason: null }

  /** The member writes a reply and presses send. */
  async function reply(who: typeof A): Promise<{ status: number; messageId: string }> {
    ctx.session = { tenantId: who.tenant, userId: who.owner }
    const params = { params: Promise.resolve({ inquiryId: who.inquiry }) }
    const saved = await (await PUT(request('PUT', { language: 'en', subject: 'Re: pumps', body: 'Hello', pendingFields: [] }), params)).json()
    const res = await SEND(request('POST', { draftId: saved.draft.id, idempotencyKey: `bounce-reply-key-${++keys}` }), params)
    return { status: res.status, messageId: `msg_${mails}` }
  }

  /** Mails the provider accepted, one per buyer; the message id is the part of the address before the @. */
  async function sentReplies(who: typeof A, tag: string, count: number) {
    const from = `inquiry WHERE tenant_id = '${who.tenant}' AND buyer_email ~ '^${tag}[0-9]+@'`
    await platform(`INSERT INTO inquiry (tenant_id, channel, buyer_email, message)
      SELECT '${who.tenant}', 'MANUAL', '${tag}' || n || '@buyers.example', 'hi' FROM generate_series(1, ${count}) n`)
    await platform(`INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, subject, body, created_by)
      SELECT tenant_id, id, 'USER', 'en', 'Re: pumps', 'Hello', '${who.owner}' FROM ${from}`)
    await platform(`INSERT INTO outbound_message
        (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
      SELECT i.tenant_id, i.id, d.id, 'REPLY', 'inquiries@mail.platform.example', i.buyer_email, 'Re: pumps', 'Hello', 'fixture:' || i.id, '${who.owner}', now()
        FROM (SELECT * FROM ${from}) i JOIN reply_draft d ON d.tenant_id = i.tenant_id AND d.inquiry_id = i.id`)
    await handedOver(who, tag)
  }
  async function sentReceipts(who: typeof A, tag: string, count: number) {
    await platform(`WITH i AS (
        INSERT INTO inquiry (tenant_id, channel, buyer_email, message)
        SELECT '${who.tenant}', 'WEB_FORM', '${tag}' || n || '@buyers.example', 'hi' FROM generate_series(1, ${count}) n RETURNING id, tenant_id, buyer_email)
      INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key)
      SELECT tenant_id, id, 'RECEIPT', 'inquiries@mail.platform.example', buyer_email, 'Received', 'Thank you', 'receipt:' || id FROM i`)
    await handedOver(who, tag)
  }
  const handedOver = (who: typeof A, tag: string) =>
    platform(`UPDATE outbound_message SET status = 'SENT', provider = 'resend', provider_message_id = split_part(to_email, '@', 1)
      WHERE tenant_id = '${who.tenant}' AND to_email ~ '^${tag}[0-9]+@'`)
  const ids = (tag: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => `${tag}${from + n}`)
  async function report(type: string, messageIds: readonly string[], options: EventOptions = {}) {
    for (const messageId of messageIds) expect((await deliver(event(type, messageId, options))).status).toBe(200)
  }
  const RUNNING = { paused: false, reason: null }
  const listedAs = (messageIds: readonly string[], reason: string) =>
    messageIds.map((m) => ({ email: `${m}@buyers.example`, reason })).sort((x, y) => (x.email < y.email ? -1 : 1))

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('RESEND_FROM_EMAIL', 'inquiries@mail.platform.example')
    vi.stubGlobal('fetch', async () => Response.json({ id: `msg_${++mails}` }))
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const all = [
      A,
      B,
      C,
      D,
      ...[RECEIPTS, MIXED, SOFT_ONLY, UPGRADED, LIFTED, SHOWN, MANUAL, EARLY].flat(),
      ...[ONE_COMPLAINER, ONE_BOUNCER, SOFT_COMPLAINT, MANUAL_BOUNCE, FOLLOWED].flat(),
    ]
    await platform(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES
      ${all.map((t, i) => `('${t.tenant}', 'bounce-${i}', 'T${i}', 'T${i}', 'CN', 'ONBOARDING')`).join(',')}`)
    await platform(`INSERT INTO user_account (id, email, display_name) VALUES ${all.map((t, i) => `('${t.owner}', 'owner${i}@t.example', 'O')`).join(',')}`)
    await platform(
      `INSERT INTO membership (tenant_id, user_id, role, status) VALUES ${all.map((t) => `('${t.tenant}', '${t.owner}', 'OWNER', 'ACTIVE')`).join(',')}`,
    )
    await platform(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_email, message) VALUES ${all.map((t) => `('${t.inquiry}', '${t.tenant}', 'MANUAL', '${BUYER}', 'hi')`).join(',')}`,
    )
    // C and D each sent 40 replies to 40 different buyers
    await sentReplies(C, 'c', 40)
    await sentReplies(D, 'd', 40)
  }, 120_000)
  beforeEach(async () => {
    vi.stubEnv('RESEND_WEBHOOK_SECRET', `whsec_${KEY.toString('base64')}`)
    await platform(`DELETE FROM suppression_list WHERE tenant_id IN ('${A.tenant}', '${B.tenant}')`)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb.close()
  })

  it('a hard bounce marks the mail, lists the address for that merchant only and stops the next mail; repeats change nothing', async () => {
    const sent = await reply(A)
    expect(sent.status).toBe(200)
    for (let n = 0; n < 3; n++) expect((await deliver(event('email.bounced', sent.messageId, HARD))).status).toBe(200)

    expect(await statusOf(sent.messageId)).toBe('BOUNCED')
    expect(await listed(A.tenant)).toEqual([{ email: BUYER, reason: 'HARD_BOUNCE' }])

    // the merchant sees both facts
    const deliveries = await (await DELIVERIES(new Request(`${ORIGIN}/api/x`), { params: Promise.resolve({ inquiryId: A.inquiry }) })).json()
    expect(deliveries.outboundMessages[0]).toMatchObject({ status: 'BOUNCED' })
    const list = await (await SUPPRESSIONS(new Request(`${ORIGIN}/api/x`))).json()
    expect(list.items).toMatchObject([{ reason: 'HARD_BOUNCE', removable: false }])

    const before = mails
    expect((await reply(A)).status).toBe(409)
    expect(mails).toBe(before)

    // the other merchant writes to the same buyer as before
    expect(await listed(B.tenant)).toEqual([])
    expect((await reply(B)).status).toBe(200)
    expect(mails).toBe(before + 1)
  })

  it('a complaint after delivery lists the address, and a late "delivered" does not undo it', async () => {
    const sent = await reply(B)
    expect((await deliver(event('email.delivered', sent.messageId))).status).toBe(200)
    expect(await statusOf(sent.messageId)).toBe('DELIVERED')
    expect((await deliver(event('email.complained', sent.messageId))).status).toBe(200)
    expect((await deliver(event('email.delivered', sent.messageId, { eventId: 'evt_late' }))).status).toBe(200)

    expect(await statusOf(sent.messageId)).toBe('COMPLAINED')
    expect(await listed(B.tenant)).toEqual([{ email: BUYER, reason: 'COMPLAINT' }])
    expect(await listed(A.tenant)).toEqual([])
    expect((await reply(B)).status).toBe(409)
  })

  it('a temporary bounce does not block the address', async () => {
    const sent = await reply(A)
    expect((await deliver(event('email.bounced', sent.messageId, SOFT))).status).toBe(200)
    expect(await listed(A.tenant)).toEqual([])
    expect((await reply(A)).status).toBe(200)
  })

  it('refuses events that the provider did not sign, and all events while no key is configured', async () => {
    const { messageId } = await reply(A)
    const forged: EventOptions[] = [
      { ...HARD, key: Buffer.from('another-key') },
      { ...HARD, tamper: (body) => body.replace('mailbox', 'Mailbox') },
      { ...HARD, ageSeconds: 3600 },
    ]
    for (const options of forged) expect((await deliver(event('email.bounced', messageId, options))).status).toBe(401)
    const unsigned = event('email.bounced', messageId, HARD)
    unsigned.headers.delete('svix-signature')
    expect((await deliver(unsigned)).status).toBe(401)

    vi.stubEnv('RESEND_WEBHOOK_SECRET', '')
    expect((await deliver(event('email.bounced', messageId, { ...HARD, key: Buffer.alloc(0) }))).status).toBe(503)

    expect(await statusOf(messageId)).toBe('SENT')
    expect(await listed(A.tenant)).toEqual([])
  })

  it('an event for an unknown mail is asked for again while it is young, then accepted; neither writes anything', async () => {
    const stored = async () => [
      await platform('SELECT id, status, updated_at FROM outbound_message ORDER BY id'),
      await platform('SELECT id, email, reason FROM suppression_list ORDER BY id'),
      await platform('SELECT * FROM inquiry_setting ORDER BY tenant_id'),
    ]
    const before = await stored()
    for (const [type, options] of [
      ['email.bounced', HARD],
      ['email.complained', {}],
      ['email.delivered', {}],
    ] as const) {
      expect((await deliver(event(type, 'msg_unknown', { ...options, happenedMinutesAgo: 0 }))).status).toBe(503)
      expect((await deliver(event(type, 'msg_unknown', { ...options, happenedMinutesAgo: 9 }))).status).toBe(503)
      expect((await deliver(event(type, 'msg_unknown', { ...options, happenedMinutesAgo: 11 }))).status).toBe(200)
    }
    expect(await stored()).toEqual(before)
  })

  it('a bounce that arrives before our row has its message id is recorded when the provider repeats it', async () => {
    const [who, other] = EARLY
    const early = `msg_${mails + 1}`
    const options = { ...HARD, eventId: 'evt_early' }
    expect((await deliver(event('email.bounced', early, options))).status).toBe(503)

    expect(await reply(who)).toEqual({ status: 200, messageId: early })
    expect(await statusOf(early)).toBe('SENT')
    // a known mail is recorded whatever the age of the event
    expect((await deliver(event('email.bounced', early, { ...options, happenedMinutesAgo: 30 }))).status).toBe(200)
    expect(await statusOf(early)).toBe('BOUNCED')
    expect(await listed(who.tenant)).toEqual([{ email: BUYER, reason: 'HARD_BOUNCE' }])
    expect(await listed(other.tenant)).toEqual([])
    expect((await reply(other)).status).toBe(200)
  })

  it('pauses platform sending when too many mails bounce, not after one bounce that is reported again and again', async () => {
    for (let n = 0; n < 5; n++) expect((await deliver(event('email.bounced', 'c1', { ...HARD, eventId: `evt_c1_${n}` }))).status).toBe(200)
    expect(await pause(C.tenant)).toEqual({ paused: false, reason: null })

    // 4 of 40 = 10 %
    for (const messageId of ['c2', 'c3', 'c4']) await deliver(event('email.bounced', messageId, HARD))
    expect(await pause(C.tenant)).toEqual({ paused: true, reason: 'BOUNCE_RATE' })
    expect((await reply(C)).status).toBe(409)

    // nobody else is paused
    expect(await pause(A.tenant)).toMatchObject({ paused: false })
    expect((await reply(A)).status).toBe(200)
  })

  it('pauses platform sending when buyers complain', async () => {
    for (const messageId of ['d1', 'd2']) expect((await deliver(event('email.complained', messageId))).status).toBe(200)
    expect(await pause(D.tenant)).toEqual({ paused: true, reason: 'COMPLAINT_RATE' })
    expect((await reply(D)).status).toBe(409)
  })
  it('receipts to addresses typed into the public form never pause sending, but dead addresses are listed', async () => {
    const [who, other] = RECEIPTS
    await sentReplies(who, 'ra', 25)
    await sentReceipts(who, 'rb', 40)
    await sentReceipts(other, 'rc', 40)
    await report('email.bounced', ids('rb', 1, 20), HARD)
    await report('email.complained', ids('rb', 21, 40))
    // one bad reply next to forty bad receipts is still one
    await report('email.bounced', ['ra1'], HARD)

    expect(await pause(who.tenant)).toEqual(RUNNING)
    expect(await listed(who.tenant)).toEqual(
      [...listedAs([...ids('rb', 1, 20), 'ra1'], 'HARD_BOUNCE'), ...listedAs(ids('rb', 21, 40), 'COMPLAINT')].sort((x, y) => (x.email < y.email ? -1 : 1)),
    )
    expect((await reply(who)).status).toBe(200)
    expect(await pause(other.tenant)).toEqual(RUNNING)
    expect(await listed(other.tenant)).toEqual([])
  })

  it('good receipts do not hide bad replies: the rate is taken over replies only', async () => {
    const [who, other] = MIXED
    for (const [t, tag] of [
      [who, 'ma'],
      [other, 'mb'],
    ] as const) {
      await sentReplies(t, tag, 30)
      await sentReceipts(t, `${tag}r`, 200)
    }
    // 3 of 30 replies = 10 %, 3 of all 230 mails = 1.3 %
    await report('email.bounced', ids('ma', 1, 3), HARD)
    expect(await pause(who.tenant)).toEqual({ paused: true, reason: 'BOUNCE_RATE' })
    expect(await pause(other.tenant)).toEqual(RUNNING)
  })

  it('temporary bounces do not count for the pause', async () => {
    const [who, other] = SOFT_ONLY
    await sentReplies(who, 'sa', 40)
    await sentReplies(other, 'sb', 40)
    await report('email.bounced', ids('sa', 1, 20), SOFT)
    expect(await pause(who.tenant)).toEqual(RUNNING)
    // one permanent bounce does not make the twenty temporary ones count
    await report('email.bounced', ['sa21'], HARD)
    expect(await pause(who.tenant)).toEqual(RUNNING)
    expect(await listed(who.tenant)).toEqual(listedAs(['sa21'], 'HARD_BOUNCE'))
    expect((await reply(who)).status).toBe(200)

    // the same number of permanent ones does pause
    await report('email.bounced', ids('sb', 1, 20), HARD)
    expect(await pause(other.tenant)).toEqual({ paused: true, reason: 'BOUNCE_RATE' })
  })

  it('a temporary bounce followed by a permanent one counts once, as permanent, and lists the address', async () => {
    const [who, other] = UPGRADED
    await sentReplies(who, 'ua', 40)
    await sentReplies(other, 'ub', 40)
    const softThenHard = async (messageId: string) => {
      await report('email.bounced', [messageId], { ...SOFT, eventId: `evt_soft_${messageId}` })
      for (const n of [1, 2]) await report('email.bounced', [messageId], { ...HARD, eventId: `evt_hard_${messageId}_${n}` })
      // a late repeat of the first event does not take it back
      await report('email.bounced', [messageId], { ...SOFT, eventId: `evt_soft_${messageId}` })
    }
    await softThenHard('ua1')
    expect(await statusOf('ua1')).toBe('BOUNCED')
    expect(await listed(who.tenant)).toEqual(listedAs(['ua1'], 'HARD_BOUNCE'))
    expect(await pause(who.tenant)).toEqual(RUNNING)

    for (const messageId of ids('ua', 2, 4)) await softThenHard(messageId)
    expect(await listed(who.tenant)).toEqual(listedAs(ids('ua', 1, 4), 'HARD_BOUNCE'))
    expect(await pause(who.tenant)).toEqual({ paused: true, reason: 'BOUNCE_RATE' })

    expect(await pause(other.tenant)).toEqual(RUNNING)
    expect(await listed(other.tenant)).toEqual([])
  })

  it('after the platform lifts a pause only mails sent since then count', async () => {
    const [who, other] = LIFTED
    await sentReplies(who, 'la', 40)
    await sentReplies(other, 'lb', 40)
    await report('email.bounced', ids('la', 1, 4), HARD)
    await report('email.bounced', ids('lb', 1, 4), HARD)
    expect(await pause(who.tenant)).toEqual({ paused: true, reason: 'BOUNCE_RATE' })

    await platform(`UPDATE inquiry_setting SET sending_paused_at = NULL, sending_pause_reason = NULL WHERE tenant_id = '${who.tenant}'`)
    expect((await reply(who)).status).toBe(200)
    // the same old events again, and first reports about mails sent before the lift
    await report('email.bounced', ids('la', 1, 4), HARD)
    await report('email.bounced', ids('la', 5, 8), HARD)
    await report('email.complained', ids('la', 9, 12))
    expect(await pause(who.tenant)).toEqual(RUNNING)
    expect(await listed(who.tenant)).toEqual(
      [...listedAs(ids('la', 1, 8), 'HARD_BOUNCE'), ...listedAs(ids('la', 9, 12), 'COMPLAINT')].sort((x, y) => (x.email < y.email ? -1 : 1)),
    )

    await sentReplies(who, 'ln', 40)
    await report('email.bounced', ['ln1'], HARD)
    expect(await pause(who.tenant)).toEqual(RUNNING)
    // saving another setting is not a lift: the mails before it keep counting
    await platform(`UPDATE inquiry_setting SET first_response_target_minutes = 60 WHERE tenant_id = '${who.tenant}'`)
    await report('email.bounced', ids('ln', 2, 4), HARD)
    expect(await pause(who.tenant)).toEqual({ paused: true, reason: 'BOUNCE_RATE' })
    expect((await reply(who)).status).toBe(409)

    // lifting one workspace never lifted the other
    expect(await pause(other.tenant)).toEqual({ paused: true, reason: 'BOUNCE_RATE' })
  })

  it('shows a mail with a complaint as complained on the recovery page and in the reply studio, in both languages', async () => {
    const [who, other] = SHOWN
    const pills: Record<string, string[]> = {}
    for (const [name, t] of [
      ['complained', who],
      ['control', other],
    ] as const) {
      const sent = await reply(t)
      await report(t === who ? 'email.complained' : 'email.delivered', [sent.messageId])
      const view = await (await DELIVERIES(new Request(`${ORIGIN}/api/x`), { params: Promise.resolve({ inquiryId: t.inquiry }) })).json()
      const snapshot = parseDeliveriesSnapshotPayload(view, t.inquiry, { actorRole: 'owner', forceMailChannelConfigured: true })
      expect(snapshot).toMatchObject({ queuedCount: 0, records: [{ isRecoverableFailure: false }] })
      if (t === who) expect(snapshot.deliveredCount).toBe(0)

      pills[name] = []
      for (const locale of ['zh-CN', 'en'] as const) {
        const page = (children: ReactNode) => renderToStaticMarkup(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))
        const recovery = page(h(InquiryNotificationRecoveryWorkbench, { locale, initialSnapshot: snapshot }))
        const studio = page(
          h(InquiryStudioWorkbench, {
            locale,
            initialSnapshot: {
              actorRole: 'admin',
              actorMemberId: t.owner,
              channelConfigured: true,
              initialSelectedInquiryId: t.inquiry,
              inquiries: [{ id: t.inquiry, channel: 'MANUAL', status: 'IN_PROGRESS', isMine: true, message: 'hi', deliveries: view.deliveries, events: [] }],
            },
          }),
        )
        // the status label of the one mail, not its failure reason or other text of the page
        pills[name].push(
          /data-delivery-mobile-card=.*?radius-pill[^>]*>([^<]*)</s.exec(recovery)?.[1] ?? 'no row',
          /data-delivery-row=.*?radius-pill[^>]*>([^<]*)</s.exec(studio)?.[1] ?? 'no row',
        )
        // the address is on the do-not-send list: no resend is offered
        expect(studio).not.toContain('data-delivery-retry')
      }
    }
    expect(pills.control).toEqual(['已送达', '已送达', 'Delivered', 'Delivered'])
    expect(pills.complained).toEqual([
      expect.stringContaining('投诉'),
      expect.stringContaining('投诉'),
      expect.stringMatching(/complain/i),
      expect.stringMatching(/complain/i),
    ])
  })

  it('a complaint replaces a manual do-not-send entry, so the merchant cannot delete it', async () => {
    const [who, other] = MANUAL
    const { messageId } = await reply(who)
    for (const t of [who, other])
      await platform(`INSERT INTO suppression_list (tenant_id, email, reason, created_by) VALUES ('${t.tenant}', '${BUYER}', 'MANUAL', '${t.owner}')`)
    for (let n = 0; n < 2; n++) await report('email.complained', [messageId])
    expect(await listed(who.tenant)).toEqual([{ email: BUYER, reason: 'COMPLAINT' }])
    expect(await listed(other.tenant)).toEqual([{ email: BUYER, reason: 'MANUAL' }])

    const removeOwn = async (t: typeof A) => {
      ctx.session = { tenantId: t.tenant, userId: t.owner }
      const { items } = await (await SUPPRESSIONS(new Request(`${ORIGIN}/api/x`))).json()
      expect(items).toHaveLength(1)
      return { reason: items[0].reason, removable: items[0].removable, status: (await UNLIST(request('DELETE', { id: items[0].id }))).status }
    }
    expect(await removeOwn(who)).toEqual({ reason: 'SPAM_COMPLAINT', removable: false, status: 409 })
    expect(await listed(who.tenant)).toEqual([{ email: BUYER, reason: 'COMPLAINT' }])
    // the other merchant's own manual entry stays manual and removable
    expect(await removeOwn(other)).toEqual({ reason: 'MANUAL', removable: true, status: 200 })
    expect(await listed(other.tenant)).toEqual([])
  })

  /** One more inquiry of this workspace, with the buyer address written as given. */
  async function inquiryFrom(who: typeof A, email: string): Promise<typeof A> {
    const [row] = await platform<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, channel, buyer_email, message) VALUES ('${who.tenant}', 'MANUAL', '${email}', 'hi') RETURNING id`,
    )
    return { ...who, inquiry: row?.id ?? '' }
  }

  it.each([
    ['complaints', ONE_COMPLAINER, 'ka', 'email.complained', {}, 'COMPLAINED', 'COMPLAINT', 'COMPLAINT_RATE'],
    ['permanent bounces', ONE_BOUNCER, 'kb', 'email.bounced', HARD, 'BOUNCED', 'HARD_BOUNCE', 'BOUNCE_RATE'],
  ] as const)(
    '%s about several replies to one buyer count once, a second buyer pauses sending',
    async (_name, [who, other], tag, type, options, status, reason, rate) => {
      await sentReplies(who, tag, 27)
      await sentReplies(other, `${tag}x`, 27)
      // three replies to one person, who wrote the address differently each time
      const toOneBuyer: string[] = []
      for (const email of [`repeat-${tag}@buyers.example`, `Repeat-${tag}@Buyers.Example`, `REPEAT-${tag}@BUYERS.EXAMPLE`]) {
        const sent = await reply(await inquiryFrom(who, email))
        expect(sent.status).toBe(200)
        toOneBuyer.push(sent.messageId)
      }
      for (let n = 0; n < 2; n++) await report(type, toOneBuyer, options)
      for (const messageId of toOneBuyer) expect(await statusOf(messageId)).toBe(status)
      expect(await listed(who.tenant)).toEqual([{ email: `repeat-${tag}@buyers.example`, reason }])
      expect(await pause(who.tenant)).toEqual(RUNNING)
      expect((await reply(who)).status).toBe(200)

      // a different buyer: 2 of 31 replies = 6.5 %
      await report(type, [`${tag}1`], options)
      expect(await pause(who.tenant)).toEqual({ paused: true, reason: rate })
      expect((await reply(who)).status).toBe(409)
      expect(await pause(other.tenant)).toEqual(RUNNING)
      expect(await listed(other.tenant)).toEqual([])
    },
  )

  it('a complaint after a temporary bounce is stored and counts; after a permanent bounce the status stays', async () => {
    const [soft, hard] = SOFT_COMPLAINT
    // 2 of 50 = 4 %: under the bounce limit, over the complaint limit
    await sentReplies(soft, 'qa', 50)
    await sentReplies(hard, 'qb', 50)
    const stored = (messageId: string) => platform(`SELECT status, failure_reason AS reason FROM outbound_message WHERE provider_message_id = '${messageId}'`)

    await report('email.bounced', ids('qa', 1, 2), SOFT)
    for (let n = 0; n < 2; n++) await report('email.complained', ['qa1'])
    // a late repeat of the bounce does not take the complaint back
    await report('email.bounced', ['qa1'], SOFT)
    expect(await stored('qa1')).toEqual([{ status: 'COMPLAINED', reason: 'complaint' }])
    expect(await listed(soft.tenant)).toEqual(listedAs(['qa1'], 'COMPLAINT'))
    expect(await pause(soft.tenant)).toEqual(RUNNING)
    await report('email.complained', ['qa2'])
    expect(await pause(soft.tenant)).toEqual({ paused: true, reason: 'COMPLAINT_RATE' })

    await report('email.bounced', ids('qb', 1, 2), HARD)
    for (let n = 0; n < 2; n++) await report('email.complained', ids('qb', 1, 2))
    for (const messageId of ids('qb', 1, 2)) expect(await stored(messageId)).toEqual([{ status: 'BOUNCED', reason: 'bounce:permanent' }])
    expect(await listed(hard.tenant)).toEqual(listedAs(ids('qb', 1, 2), 'HARD_BOUNCE'))
    expect(await pause(hard.tenant)).toEqual(RUNNING)
  })

  it('a permanent bounce replaces a manual do-not-send entry, so a member cannot delete it', async () => {
    const [who, other] = MANUAL_BOUNCE
    const { messageId } = await reply(who)
    for (const t of [who, other])
      await platform(`INSERT INTO suppression_list (tenant_id, email, reason, created_by) VALUES ('${t.tenant}', '${BUYER}', 'MANUAL', '${t.owner}')`)
    // a temporary bounce leaves the member's own entry alone
    await report('email.bounced', [messageId], SOFT)
    expect(await listed(who.tenant)).toEqual([{ email: BUYER, reason: 'MANUAL' }])
    for (let n = 0; n < 2; n++) await report('email.bounced', [messageId], HARD)

    const removeOwn = async (t: typeof A) => {
      ctx.session = { tenantId: t.tenant, userId: t.owner }
      const { items } = await (await SUPPRESSIONS(new Request(`${ORIGIN}/api/x`))).json()
      expect(items).toHaveLength(1)
      return { reason: items[0].reason, removable: items[0].removable, status: (await UNLIST(request('DELETE', { id: items[0].id }))).status }
    }
    expect(await removeOwn(who)).toEqual({ reason: 'HARD_BOUNCE', removable: false, status: 409 })
    expect(await listed(who.tenant)).toEqual([{ email: BUYER, reason: 'HARD_BOUNCE' }])
    expect(await removeOwn(other)).toEqual({ reason: 'MANUAL', removable: true, status: 200 })
    expect(await listed(other.tenant)).toEqual([])
  })

  it('no follow-up reminder for a buyer whose latest reply ended in a complaint, a normal buyer still gets one', async () => {
    const [who, other] = FOLLOWED
    const [once, twice, normal] = [
      await inquiryFrom(who, 'once@f.example'),
      await inquiryFrom(who, 'twice@f.example'),
      await inquiryFrom(who, 'normal@f.example'),
    ]
    /** A reply that was delivered; the write-once time of its draft is moved back by the table owner. */
    const repliedDaysAgo = async (to: typeof A, days: number) => {
      const sent = await reply(to)
      expect(sent.status).toBe(200)
      await report('email.delivered', [sent.messageId])
      await tdb.execWithNotices(`BEGIN;
        ALTER TABLE reply_draft DISABLE TRIGGER reply_draft_guard;
        SET LOCAL ROLE app_platform;
        UPDATE reply_draft SET sent_at = now() - make_interval(days => ${days})
         WHERE id = (SELECT reply_draft_id FROM outbound_message WHERE provider_message_id = '${sent.messageId}');
        RESET ROLE;
        ALTER TABLE reply_draft ENABLE TRIGGER reply_draft_guard; COMMIT`)
      return sent.messageId
    }
    const reminded = async (t: typeof A) => {
      ctx.session = { tenantId: t.tenant, userId: t.owner }
      const res = await FOLLOW_UPS()
      expect(res.status).toBe(200)
      return ((await res.json()) as { reminders: { buyer: string; stageDays: number }[] }).reminders.map((r) => `${r.buyer} ${r.stageDays}`).sort()
    }
    const openTasks = () =>
      platform(`SELECT i.buyer_email AS buyer, k.idempotency_key LIKE '%:3d' AS three_days FROM task k JOIN inquiry i ON i.tenant_id = k.tenant_id AND i.id = k.inquiry_id
        WHERE k.tenant_id = '${who.tenant}' AND k.kind = 'FOLLOW_UP' AND k.status = 'OPEN' ORDER BY 1`)

    const onlyReply = await repliedDaysAgo(once, 4)
    await repliedDaysAgo(twice, 10)
    const latest = await repliedDaysAgo(twice, 4)
    await repliedDaysAgo(normal, 10)
    await repliedDaysAgo(normal, 4)
    await repliedDaysAgo(other, 4)
    // before the complaints all three are due
    expect(await reminded(who)).toEqual(['normal@f.example 3', 'once@f.example 3', 'twice@f.example 3'])

    await report('email.complained', [onlyReply, latest])
    for (let n = 0; n < 2; n++) {
      expect(await reminded(who)).toEqual(['normal@f.example 3'])
      expect(await openTasks()).toEqual([{ buyer: 'normal@f.example', three_days: true }])
    }
    expect(await reminded(other)).toEqual([`${BUYER} 3`])
  })
})
