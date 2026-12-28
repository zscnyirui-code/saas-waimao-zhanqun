// D3-05: an approved reply is handed to the mail provider once and becomes SENT only with the provider's message id. Real
// handlers, migrations and `admin` database entry; only the provider's HTTP endpoint is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as RESEND } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/resend/route'
import { POST as RETRY } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/retry/route'
import { PUT } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { dispatchQueuedReply } from '@/server/reply-dispatch'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `42000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), inquiry: id(31) }
const B = { tenant: id(2), owner: id(12) }

const calls: { key: string; body: { from: string; to: string[]; reply_to?: string; text: string } }[] = []
let providerStatus = 200
let connectionDrops = false

function request(method: string, body: unknown) {
  return new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

describe('reply dispatch', () => {
  let tdb: TestDb
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string>; body: string }) => {
      expect(url).toBe('https://api.resend.com/emails')
      calls.push({ key: init.headers['Idempotency-Key'] ?? '', body: JSON.parse(init.body) })
      // the provider has the request, the answer never arrives
      if (connectionDrops) throw new Error('socket hang up')
      return providerStatus === 200 ? Response.json({ id: `msg_${calls.length}` }) : Response.json({ message: 'bad domain' }, { status: providerStatus })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES
        ('${A.tenant}', 'send-a', 'A', 'Acme', 'CN', 'ONBOARDING'), ('${B.tenant}', 'send-b', 'B', 'Bee', 'CN', 'ONBOARDING');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.owner}', 'owner@a.example', 'O'), ('${B.owner}', 'owner@b.example', 'O');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenant}', '${A.owner}', 'OWNER', 'ACTIVE'), ('${B.tenant}', '${B.owner}', 'OWNER', 'ACTIVE');
      INSERT INTO inquiry (id, tenant_id, channel, buyer_email, message) VALUES ('${A.inquiry}', '${A.tenant}', 'MANUAL', 'buyer@x.example', 'hi');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb.close()
  })

  const params = { params: Promise.resolve({ inquiryId: A.inquiry }) }
  const reply = async (body: string, key: string) => {
    const saved = await (await PUT(request('PUT', { language: 'en', subject: 'Re: pumps', body, pendingFields: [] }), params)).json()
    const sent = await (await SEND(request('POST', { draftId: saved.draft.id, idempotencyKey: key }), params)).json()
    return sent.outboundMessage
  }
  const rows = () =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ id: string; status: string; provider_message_id: string | null }>(
          'SELECT id, status, provider_message_id FROM outbound_message ORDER BY created_at',
        )
      ).rows
    })

  it('stays queued and calls nobody without a mail key', async () => {
    ctx.session = { tenantId: A.tenant, userId: A.owner }
    vi.stubEnv('RESEND_API_KEY', '')
    expect(await reply('first', 'reply-key-without-mail')).toMatchObject({ status: 'QUEUED', deliveryEnvironment: 'SANDBOX_QUEUE' })
    expect(calls).toHaveLength(0)
  })

  it('sends once, records the provider id, and records a refusal as FAILED', async () => {
    ctx.session = { tenantId: A.tenant, userId: A.owner }
    const fakeValue = 'x'.repeat(8)
    vi.stubEnv('RESEND_API_KEY', fakeValue)
    vi.stubEnv('RESEND_FROM_EMAIL', 'inquiries@mail.platform.example')
    expect(await reply('second', 'reply-key-first-send')).toMatchObject({ status: 'SENT', deliveryEnvironment: 'LIVE' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.body).toMatchObject({
      from: '"Acme" <inquiries@mail.platform.example>',
      to: ['buyer@x.example'],
      reply_to: 'owner@a.example',
      text: 'second',
    })

    providerStatus = 422
    expect(await reply('third', 'reply-key-second-send')).toMatchObject({ status: 'FAILED', failureReason: 'provider_rejected:422 bad domain' })

    providerStatus = 200
    const db = await ctx.getDb()
    const [, sent] = await rows()
    for (const session of [
      { tenantId: A.tenant, userId: A.owner },
      { tenantId: B.tenant, userId: B.owner },
    ]) {
      await dispatchQueuedReply(db, session as never, sent?.id as string)
    }
    expect(calls).toHaveLength(2)
    expect((await rows()).map((row) => [row.status, Boolean(row.provider_message_id)])).toEqual([
      ['QUEUED', false],
      ['SENT', true],
      ['FAILED', false],
    ])
  })

  it('resend and retry send a failed reply once, however often they are pressed', async () => {
    ctx.session = { tenantId: A.tenant, userId: A.owner }
    const failed = (await rows()).find((row) => row.status === 'FAILED')?.id as string
    const at = () => ({ params: Promise.resolve({ inquiryId: A.inquiry, deliveryId: failed }) })
    const before = calls.length

    const first = await (await RESEND(request('POST', { mode: 'original' }), at())).json()
    expect(first).toMatchObject({ delivery: { status: 'sent' } })
    for (const again of [await RESEND(request('POST', { mode: 'original' }), at()), await RETRY(request('POST', { channel: 'email' }), at())]) {
      expect(await again.json()).toMatchObject({ deliveryId: first.deliveryId, delivery: { status: 'sent' } })
    }
    expect(calls).toHaveLength(before + 1)
    expect(calls.at(-1)?.body).toMatchObject({ from: '"Acme" <inquiries@mail.platform.example>', text: 'third' })
  })

  const age = (table: 'outbound_message' | 'notification_delivery', rowId: string) =>
    tdb.execWithNotices(`BEGIN; ALTER TABLE ${table} DISABLE TRIGGER USER; SET LOCAL ROLE app_platform;
      UPDATE ${table} SET updated_at = now() - interval '3 minutes' WHERE id = '${rowId}';
      RESET ROLE; ALTER TABLE ${table} ENABLE TRIGGER USER; COMMIT`)
  const platform = <T>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  const press = async (deliveryId: string) => {
    const res = await RESEND(request('POST', { mode: 'original' }), { params: Promise.resolve({ inquiryId: A.inquiry, deliveryId }) })
    return { status: res.status, body: await res.json() }
  }

  it('sends the stuck queued row itself once, also when pressed twice at the same moment', async () => {
    ctx.session = { tenantId: A.tenant, userId: A.owner }
    // the first row is stuck too, but later replies went out since: it is no longer sent
    const outdated = (await rows())[0]?.id as string
    await age('outbound_message', outdated)
    vi.stubEnv('RESEND_API_KEY', '')
    await reply('latest', 'reply-key-latest-queued')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    const stuck = (await rows()).at(-1)?.id as string
    await age('outbound_message', stuck)
    const before = calls.length
    expect((await press(outdated)).status).toBe(409)
    await Promise.all([press(stuck), press(stuck)])
    expect(calls).toHaveLength(before + 1)
    expect(calls.at(-1)).toMatchObject({ key: stuck, body: { text: 'latest', from: '"Acme" <inquiries@mail.platform.example>' } })
    expect((await rows()).at(-1)).toMatchObject({ id: stuck, status: 'SENT' })

    // another tenant cannot reach it
    ctx.session = { tenantId: B.tenant, userId: B.owner }
    expect((await press(stuck)).status).toBe(404)
  })

  it('calls nobody for a suppressed address, a paused workspace or a quarantined inquiry', async () => {
    ctx.session = { tenantId: A.tenant, userId: A.owner }
    providerStatus = 422
    await reply('fourth', 'reply-key-fourth-send')
    providerStatus = 200
    const failed = (await rows()).at(-1)?.id as string
    const before = calls.length
    for (const [block, unblock] of [
      [`INSERT INTO suppression_list (tenant_id, email, reason) VALUES ('${A.tenant}', 'buyer@x.example', 'HARD_BOUNCE')`, `DELETE FROM suppression_list`],
      [
        `INSERT INTO inquiry_setting (tenant_id, sending_paused_at, sending_pause_reason) VALUES ('${A.tenant}', now(), 'PLATFORM')`,
        `DELETE FROM inquiry_setting`,
      ],
      [`UPDATE inquiry SET status = 'SPAM' WHERE id = '${A.inquiry}'`, `UPDATE inquiry SET status = 'NEW' WHERE id = '${A.inquiry}'`],
    ] as const) {
      await platform(block)
      expect((await press(failed)).status).toBe(409)
      await platform(unblock)
    }
    expect(calls).toHaveLength(before)
    expect((await press(failed)).body).toMatchObject({ delivery: { status: 'sent' } })
  })

  it("sends the member's own failed alert once", async () => {
    ctx.session = { tenantId: A.tenant, userId: A.owner }
    const [note] = await platform<{ id: string }>(
      `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status)
       VALUES ('${A.tenant}', '${A.owner}', 'IN_APP', 'inquiry.new', '{"inquiryId":"${A.inquiry}"}', 'a1', 'QUEUED') RETURNING id`,
    )
    const [alert] = await platform<{ id: string }>(
      `INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key) VALUES ('${A.tenant}', '${note?.id}', 'EMAIL', 'k1') RETURNING id`,
    )
    await platform(`UPDATE notification_delivery SET status = 'FAILED', error_code = 'x' WHERE id = '${alert?.id}'`)
    const before = calls.length
    const first = await press(alert?.id as string)
    expect(first.body).toMatchObject({ delivery: { status: 'sent' } })
    await press(alert?.id as string)
    expect(calls).toHaveLength(before + 1)
    expect(calls.at(-1)).toMatchObject({ key: first.body.deliveryId, body: { to: ['owner@a.example'] } })
  })

  it('resends a mail the provider may already have under the same idempotency key', async () => {
    ctx.session = { tenantId: A.tenant, userId: A.owner }
    connectionDrops = true
    expect(await reply('fifth', 'reply-key-fifth-send')).toMatchObject({ status: 'FAILED', failureReason: 'provider_unreachable' })
    const first = (await rows()).at(-1)?.id as string
    const sentOnce = calls.at(-1)
    const copy = (await press(first)).body.deliveryId as string
    expect(calls.at(-1)).toEqual(sentOnce)
    connectionDrops = false
    expect((await press(copy)).body).toMatchObject({ delivery: { status: 'sent' } })
    expect(calls.at(-1)).toEqual(sentOnce)
    expect(sentOnce?.key).toBe(first)
  })
})
