// D3-11: with inbound mail configured a buyer's reply comes back into the inquiry's thread. Real database entries and the
// real storefront webhook handler; the mail provider is a local stub and nothing is sent.
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  approveAndSendMerchantInquiryReply,
  listMerchantInboxInquiries,
  readMerchantInquiryDetail,
  saveMerchantInquiryReplyDraft,
} from '@/server/merchant-inquiries-workbench'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb, queueInquiryReceiptInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

const WORKER = new URL('../../storefront-worker/src/index.ts', import.meta.url).pathname
const INBOUND = new URL('../../storefront-worker/src/inbound-mail.ts', import.meta.url).pathname
const APP_ENV = new URL('../../../tools/dev/app-env.mjs', import.meta.url).pathname
const uid = (n: number) => `d3110000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B] = [uid(1), uid(2), uid(3), uid(4)]
const DOMAIN = 'reply.mail.test'
const hookKey = Buffer.alloc(32, 7)
const BUYER = 'anna@buyer-co.de'

describe('inbound buyer mail', () => {
  let tdb: TestDb
  let worker: (config: unknown) => { fetch: (request: Request) => Promise<Response> }
  let buildAppEnv: (input: unknown) => { ok: boolean; message?: string; env: Record<string, string | undefined> }
  const sent: Record<string, unknown>[] = []
  const fetched: string[] = []
  let received: Record<string, unknown> = {}
  let files: unknown[] = []
  let sendStatus = 200

  const rows = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  /** What the thread will show: the stored messages of one inquiry, with whether the merchant's copy has gone out. */
  const messages = (inquiryId: string) =>
    rows(
      `SELECT m.from_email, m.body_text, m.attachment_names, m.automatic, m.sender_unverified, coalesce(o.status = 'SENT', false) AS copy_sent
         FROM inbound_message m LEFT JOIN outbound_message o ON o.id = m.copy_message_id WHERE m.inquiry_id = $1 ORDER BY m.received_at`,
      [inquiryId],
    )
  const owner = (tenant = TENANT_A) => ({ userId: tenant === TENANT_A ? OWNER_A : OWNER_B, tenantId: tenant }) as never

  const post = (emailId: string, to: string, opts: { sign?: boolean; age?: number; pad?: number } = {}) => {
    const body = JSON.stringify({ type: 'email.received', data: { email_id: emailId, to: [to], pad: 'x'.repeat(opts.pad ?? 0) } })
    const now = Date.now()
    const timestamp = String(Math.floor(now / 1000) - (opts.age ?? 0))
    const signature = createHmac('sha256', opts.sign === false ? Buffer.alloc(32, 8) : hookKey)
      .update(`msg_${emailId}.${timestamp}.${body}`)
      .digest('base64')
    const headers = { 'svix-id': `msg_${emailId}`, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` }
    const request = new Request('https://storefront.test/_api/webhooks/inbound-mail', { method: 'POST', headers, body })
    return worker({ runtime: {}, pgEdge: { edgeDb: createEntryDb(tdb.appDriver, 'edge') }, nowMs: () => now }).fetch(request)
  }

  /** A website inquiry and its confirmation, queued the way the storefront does it. Returns the confirmation's reply-to. */
  const inquiry = async (tenant: string, key: string, inboundDomain: string | null) => {
    const edge = createEntryDb(tdb.appDriver, 'edge')
    await acceptPublicInquiryInDb(
      edge,
      { tenantId: tenant },
      { idempotencyKey: key, message: 'Price please', consent: { explicit: true }, buyerName: 'Anna', buyerEmail: BUYER },
    )
    const mail = await queueInquiryReceiptInDb(edge, tenant, {
      idempotencyKey: key,
      fromEmail: 'no-reply@mail.test',
      subject: '{{company}}',
      body: '{{company}}',
      chinese: false,
      provider: null,
      inboundDomain,
    })
    const [row] = await rows<{ inquiry_id: string }>('SELECT inquiry_id FROM outbound_message WHERE id = $1', [mail?.id])
    return { id: row?.inquiry_id as string, replyTo: mail?.reply_to_email as string }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
          ($1, 'in-a', 'Alpha Lighting Ltd', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
          ($2, 'in-b', 'Beta Lighting Ltd', '乙', 'VN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      for (const [user, email, tenant] of [
        [OWNER_A, 'owner@in-a.test', TENANT_A],
        [OWNER_B, 'owner@in-b.test', TENANT_B],
      ]) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, email])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant, user])
      }
    })
    ;({ createStorefrontWorker: worker } = await import(/* @vite-ignore */ WORKER))
    ;({ buildAppEnv } = await import(/* @vite-ignore */ APP_ENV))
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  }, 60_000)

  beforeEach(() => {
    sent.length = 0
    fetched.length = 0
    files = []
    sendStatus = 200
    received = { from: `Anna <${BUYER}>`, subject: 'Re: quote', text: 'We take 500 pcs.', headers: {}, authentication: { dmarc: 'pass' } }
    vi.stubEnv('INBOUND_MAIL_DOMAIN', DOMAIN)
    vi.stubEnv('INBOUND_MAIL_WEBHOOK_SECRET', `whsec_${hookKey.toString('base64')}`)
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@mail.test')
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
      const path = String(url).replace('https://api.resend.com/', '')
      if (init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)))
        return Response.json(sendStatus === 200 ? { id: `m-${sent.length}-${Date.now()}` } : { message: 'no' }, { status: sendStatus })
      }
      fetched.push(path)
      return Response.json(path.includes('/attachments') ? { data: files } : received)
    })
  })

  it('leaves the reply-to and the webhook as they were without the setting', async () => {
    vi.stubEnv('INBOUND_MAIL_DOMAIN', '')
    const { replyTo } = await inquiry(TENANT_A, 'inbound-intake-off', null)
    expect(replyTo).toBe('owner@in-a.test')
    expect((await post('off-1', `r-${'0'.repeat(32)}@${DOMAIN}`)).status).toBe(404)
  })

  it('stores a buyer reply once in the thread, copies the merchant and raises the notice', async () => {
    const { id, replyTo } = await inquiry(TENANT_A, 'inbound-intake-valid', DOMAIN)
    expect(replyTo).toMatch(/^r-[0-9a-f]{32}@reply\.mail\.test$/)

    const db = createEntryDb(tdb.appDriver, 'admin')
    const { draft } = await saveMerchantInquiryReplyDraft(db, owner(), id, { language: 'en', subject: 'Re', body: 'Hello', pendingFields: [] })
    await approveAndSendMerchantInquiryReply(db, owner(), id, { draftId: draft.id, idempotencyKey: 'inbound-reply-valid' })
    expect(sent.map((m) => m.reply_to)).toEqual([replyTo])
    sent.length = 0

    files = [{ filename: 'spec.pdf', size: 1000, download_url: 'https://files.test/spec' }]
    received = { ...received, text: null, html: '<p>We take <b>500</b> pcs.</p><script>alert(1)</script>' }
    expect((await post('valid-1', replyTo)).status).toBe(200)
    expect((await post('valid-1', replyTo)).status).toBe(200)

    expect(await messages(id)).toMatchObject([
      { from_email: BUYER, body_text: 'We take 500 pcs.', attachment_names: ['spec.pdf'], automatic: false, sender_unverified: false, copy_sent: true },
    ])
    const detail = await readMerchantInquiryDetail(db, owner(), id)
    expect(detail.outboundMessages.map((m) => m.kind).sort()).toEqual(['RECEIPT', 'REPLY'])
    // the whole conversation, oldest first: the question, the confirmation, the reply and the mailed answer
    expect(detail.thread.map((entry) => [entry.kind, entry.body])).toMatchObject([
      ['buyer', 'Price please'],
      ['receipt', expect.any(String)],
      ['reply', 'Hello'],
      ['buyer', 'We take 500 pcs.'],
    ])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: ['owner@in-a.test'], reply_to: BUYER, attachments: [{ filename: 'spec.pdf', path: 'https://files.test/spec' }] })
    expect(sent[0]?.text).toContain('We take 500 pcs.')
    expect((await listMerchantInboxInquiries(db, owner())).items.find((i) => i.id === id)?.newBuyerMessage).toBe(true)
    const notices = await rows(`SELECT user_id FROM notification WHERE event_type = 'inquiry.buyer_replied' AND payload ->> 'inquiryId' = $1`, [id])
    expect(notices).toEqual([{ user_id: OWNER_A }])
  })

  it('refuses a wrong or old signature and an oversized event, and drops an unknown address', async () => {
    const { replyTo } = await inquiry(TENANT_A, 'inbound-intake-refuse', DOMAIN)
    const before = await rows('SELECT id FROM inbound_message')
    expect((await post('bad-1', replyTo, { sign: false })).status).toBe(401)
    expect((await post('bad-2', replyTo, { age: 3600 })).status).toBe(401)
    expect((await post('bad-3', replyTo, { pad: 70_000 })).status).toBe(413)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const to of [`r-${'f'.repeat(32)}@${DOMAIN}`, `sales@${DOMAIN}`, replyTo.replace(DOMAIN, 'other.test')]) {
      expect((await post('bad-4', to)).status).toBe(200)
    }
    expect(warn).toHaveBeenCalledTimes(3)
    warn.mockRestore()
    expect(await rows('SELECT id FROM inbound_message')).toEqual(before)
    expect([sent, fetched]).toEqual([[], []])
  })

  it('keeps a second workspace to its own address', async () => {
    const a = await inquiry(TENANT_A, 'inbound-intake-two-a', DOMAIN)
    const b = await inquiry(TENANT_B, 'inbound-intake-two-b', DOMAIN)
    expect((await post('two-b', b.replyTo)).status).toBe(200)
    expect(await rows('SELECT tenant_id, inquiry_id FROM inbound_message WHERE provider_email_id = $1', ['two-b'])).toEqual([
      { tenant_id: TENANT_B, inquiry_id: b.id },
    ])
    expect(sent.map((m) => (m.to as string[])[0])).toEqual(['owner@in-b.test'])
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await messages(a.id)).toEqual([])
    await expect(readMerchantInquiryDetail(db, owner(), b.id)).rejects.toThrow('not found')
    const read = await db.asTenant({ ...(owner() as object), actor: 'MEMBER' } as never, (tx) =>
      tx.query('SELECT id FROM inbound_message WHERE inquiry_id = $1', [b.id]),
    )
    expect(read.rows).toEqual([])
  })

  it('does not treat an automatic answer as the buyer writing, and never answers it or our own mail', async () => {
    const { id, replyTo } = await inquiry(TENANT_A, 'inbound-intake-auto', DOMAIN)
    received = { ...received, headers: { 'Auto-Submitted': 'auto-replied' } }
    await post('auto-1', replyTo)
    received = { ...received, from: 'no-reply@mail.test', headers: {} }
    await post('auto-2', replyTo)
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await messages(id)).toMatchObject([{ automatic: true }])
    expect((await listMerchantInboxInquiries(db, owner())).items.find((i) => i.id === id)?.newBuyerMessage).toBe(false)
    expect(await rows(`SELECT id FROM notification WHERE event_type = 'inquiry.buyer_replied' AND payload ->> 'inquiryId' = $1`, [id])).toEqual([])
    // the only mail out is the copy to the merchant
    expect(sent.map((m) => (m.to as string[])[0])).toEqual(['owner@in-a.test'])
  })

  it('asks for the event again until the copy has gone out, and then sends it once', async () => {
    const { id, replyTo } = await inquiry(TENANT_A, 'inbound-intake-retry', DOMAIN)
    sendStatus = 500
    expect((await post('retry-1', replyTo)).status).toBe(503)
    expect(await messages(id)).toMatchObject([{ copy_sent: false }])
    sendStatus = 200
    expect((await post('retry-1', replyTo)).status).toBe(200)
    expect((await post('retry-1', replyTo)).status).toBe(200)
    expect(sent).toHaveLength(2)
    expect(await messages(id)).toMatchObject([{ copy_sent: true }])
  })

  // one Node process serves every merchant's site, so converting one mail must not grow with the square of its size
  it.each(['<', '<head ', '<style>', '<br '])('converts a mail of repeated %s in time that grows with its size only', async (piece) => {
    const { htmlToText } = await import(/* @vite-ignore */ INBOUND)
    const time = (size: number) => {
      const html = piece.repeat(Math.ceil(size / piece.length)).slice(0, size)
      const start = performance.now()
      htmlToText(html)
      return performance.now() - start
    }
    const small = time(25_000)
    // eight times the input: about eight times the work when linear, sixty-four times when quadratic
    expect(time(200_000)).toBeLessThan(small * 24 + 200)
  })

  it('keeps the text of an ordinary HTML mail', async () => {
    const { htmlToText } = await import(/* @vite-ignore */ INBOUND)
    const html = '<html><HEAD><title>no</title></head><body><style>p{}</STYLE><div>Hi &amp; bye</div><header>Top</header><p>500<br/>pcs</p>a < b'
    expect(htmlToText(html)).toBe('Hi & bye\nTop500\npcs\na < b')
  })

  it('stores a mail whose attachment name and body are cut in the middle of an emoji', async () => {
    const { id, replyTo } = await inquiry(TENANT_A, 'inbound-intake-emoji', DOMAIN)
    files = [{ filename: `${'a'.repeat(199)}\u{1F600}.pdf`, size: 10, download_url: 'https://files.test/e' }]
    received = { ...received, subject: 'Re \ud83d', text: `${'b'.repeat(39_999)}\u{1F600} end` }
    expect((await post('emoji-1', replyTo)).status).toBe(200)
    const [stored] = await messages(id)
    expect(stored).toMatchObject({ attachment_names: [`${'a'.repeat(199)}\uFFFD`] })
    const db = createEntryDb(tdb.appDriver, 'admin')
    const thread = (await readMerchantInquiryDetail(db, owner(), id)).thread
    expect(thread.at(-1)).toMatchObject({ kind: 'buyer', subject: 'Re \uFFFD', attachmentNames: [`${'a'.repeat(199)}\uFFFD`] })
  })

  it('gives the two settings only to the processes that need them', () => {
    const secrets = { pg_edge_password: 'p', pg_admin_password: 'p', inbound_mail_domain: DOMAIN, resend_inbound_webhook_secret: 'w' }
    const env = (db: string, s: Record<string, string> = secrets) => {
      const built = buildAppEnv({ baseEnv: {}, def: { name: db, port: 1, db }, secrets: s, pgPort: 1, dbName: 'x' })
      if (!built.ok) throw new Error(built.message)
      return [built.env.INBOUND_MAIL_DOMAIN, built.env.INBOUND_MAIL_WEBHOOK_SECRET]
    }
    expect(env('edge')).toEqual([DOMAIN, 'w'])
    expect(env('admin')).toEqual([DOMAIN, undefined])
    expect(env('edge', { ...secrets, resend_inbound_webhook_secret: '' })).toEqual([undefined, undefined])
  })

  it('reads the real sender, not an address a quoted name or comment holds', async () => {
    const { bareAddress } = await import(/* @vite-ignore */ INBOUND)
    expect(
      [
        'Anna <Anna@Buyer-Co.de>',
        'anna@buyer-co.de',
        '"<owner@in-a.test>" <x@evil.example>',
        '"a \\" <owner@in-a.test>" <x@evil.example>',
        '(<owner@in-a.test>) x@evil.example',
        'owner@in-a.test <x@evil.example>',
        '<owner@in-a.test> <x@evil.example>',
        'Smith, Jo <jo@list.example>',
        'x@evil.example, owner@in-a.test',
        '<x@evil.example>, <owner@in-a.test>',
        'owner@in-a.test, x <x@evil.example>',
        '"<owner@in-a.test>"',
        'x@evil.example <broken',
        '"open <owner@in-a.test>',
        '',
        'x\u0000y@evil.example',
        'x@evil\u0001.example',
        '=?utf-8?q?owner@in-a.test?=',
      ].map((value) => bareAddress(value)),
    ).toEqual([
      'anna@buyer-co.de',
      'anna@buyer-co.de',
      'x@evil.example',
      'x@evil.example',
      'x@evil.example',
      'x@evil.example',
      'x@evil.example',
      'jo@list.example',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
    ])
  })

  it('stores a forged display name under the real address, and an unreadable sender as unknown', async () => {
    const { id, replyTo } = await inquiry(TENANT_A, 'inbound-intake-forged', DOMAIN)
    received = { ...received, from: '"<owner@in-a.test>" <x@evil.example>', authentication: { dmarc: 'none' } }
    expect((await post('forged-1', replyTo)).status).toBe(200)
    received = { ...received, from: 'owner@in-a.test, x@evil.example' }
    expect((await post('forged-2', replyTo)).status).toBe(200)

    expect(await messages(id)).toMatchObject([{ from_email: 'x@evil.example' }, { from_email: 'unknown', sender_unverified: true }])
    const thread = (await readMerchantInquiryDetail(createEntryDb(tdb.appDriver, 'admin'), owner(), id)).thread
    expect(thread.filter((entry) => entry.teamAddress)).toEqual([])
    expect(thread.filter((entry) => entry.unknownSender)).toHaveLength(1)
  })
})
