// A payment request reaches the buyer by e-mail: once per request, in the quote's language, with a link that opens the
// quote. Real routes and migrations; only the mail provider is stubbed.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>
type Mail = { to: string[]; from: string; reply_to?: string; subject: string; text: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as newLink } from '@/app/api/merchant/quotes/[quoteId]/new-link/route'
import { POST as reviseQuote } from '@/app/api/merchant/quotes/[quoteId]/revise/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as withdrawQuote } from '@/app/api/merchant/quotes/[quoteId]/withdraw/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { POST as cancelRequest } from '@/app/api/payment-requests/[requestId]/cancel/route'
import { POST as remind } from '@/app/api/payment-requests/[requestId]/remind/route'
import { POST as createRequest } from '@/app/api/payment-requests/route'
import { readMerchantQuoteDetail } from '@/server/merchant-quotes-payments'
import { readMerchantPaymentRequestDetail, submitOrReconcileBankSlip } from '@/server/payment-request-detail-api'

const ORIGIN = 'https://admin.neutral-host.test'
const BUYER = 'buyer@example.test'

describe('b37 the payment request mail', () => {
  let tdb: TestDb
  let edge: ReturnType<typeof createEntryDb>
  const mails: Mail[] = []
  let provider = 200

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  function request(path: string, method: string, body?: unknown, extra: Record<string, string> = {}): Request {
    const req = new Request(`${ORIGIN}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const headers = new Map([['origin', ORIGIN], ...Object.entries(extra)])
    if (body !== undefined) headers.set('content-type', 'application/json')
    Object.defineProperty(req, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
    return req
  }

  async function member(tenantId: string, role: string): Promise<Session> {
    const userId = randomUUID()
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${userId.slice(0, 8)}@example.test`, role])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
    return { tenantId, userId }
  }

  async function workspace(): Promise<Session> {
    const tenantId = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Link Co', 'L', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, `pm-${tenantId.slice(0, 8)}`],
    )
    return member(tenantId, 'OWNER')
  }

  async function bankAccount(owner: Session): Promise<string> {
    const account = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Link Co', 'Synthetic Bank', 'CN', 'USD', '8877', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $3::uuid, now(), now() - interval '48 hours', now() - interval '24 hours', 'ACTIVE', now(), $3::uuid)`,
        [account, owner.tenantId, owner.userId],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
    return account
  }

  async function quoted(owner: Session, locale = 'en', email = BUYER) {
    const account = await bankAccount(owner)
    ctx.session = owner
    const contact = randomUUID()
    await sql(`INSERT INTO contact (id, tenant_id, name, email) VALUES ($1, $2, 'Buyer', $3)`, [contact, owner.tenantId, email])
    const created = await createQuote(
      request('/api/merchant/quotes', 'POST', {
        currency: 'USD',
        locale,
        contactId: contact,
        lines: [{ description: 'LED panel 600x600', quantity: '100', unit: 'pcs', unitPriceMinor: '2400' }],
      }),
    )
    expect(created.status).toBe(201)
    const id = ((await created.json()) as { quote: { id: string } }).quote.id
    const res = await sendQuote(request(`/api/merchant/quotes/${id}/send`, 'POST', {}), { params: Promise.resolve({ quoteId: id }) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { buyerViewToken: string; quote?: { number: string }; number?: string }
    const number = (await sql<{ number: string }>('SELECT number FROM quote WHERE id = $1', [id]))[0]?.number as string
    return { id, number, token: body.buyerViewToken, account }
  }

  const due = new Date(Date.now() + 7 * 86_400_000).toISOString()
  async function ask(owner: Session, quote: { id: string; account: string }) {
    ctx.session = owner
    const res = await createRequest(
      request('/api/payment-requests', 'POST', {
        quoteId: quote.id,
        method: 'BANK_TRANSFER',
        payoutAccountId: quote.account,
        expiresAt: due,
        note: 'IBAN DE00 1234 5678',
        idempotencyKey: `b37-${quote.id}`,
      }),
    )
    const body = (await res.json()) as { paymentRequest: { id: string }; buyerMail?: string }
    return { status: res.status, id: body.paymentRequest?.id, buyerMail: body.buyerMail }
  }

  const tokenIn = (text: string) =>
    text
      .split(/\s+/)
      .find((w) => w.startsWith('http'))
      ?.split(/[?&#/=]/)
      .filter((p) => /^[A-Za-z0-9_-]{32}$/.test(p))
      .at(-1) ?? ''
  const reads = (who: Session, token: string) => readPublicQuoteByTokenInDb(edge, { tenantId: who.tenantId }, token)
  const rows = (tenantId: string) =>
    sql<{ status: string; to_email: string }>(
      "SELECT status, to_email FROM outbound_message WHERE tenant_id = $1 AND kind = 'PAYMENT_REQUEST' ORDER BY created_at",
      [tenantId],
    )
  async function mailRoute(who: Session, requestId: string, method: 'GET' | 'POST') {
    const route = await import('@/app/api/payment-requests/[requestId]/mail/route')
    ctx.session = who
    const res = await route[method](request(`/api/payment-requests/${requestId}/mail`, method, method === 'GET' ? undefined : {}), {
      params: Promise.resolve({ requestId }),
    })
    return { status: res.status, body: (await res.json()) as { buyerMail?: string; canSend?: boolean; blocked?: string } }
  }

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url) !== 'https://api.resend.com/emails') return new Response('{}', { status: 404 })
      mails.push(JSON.parse(String(init?.body)) as Mail)
      return provider === 200 ? Response.json({ id: `m-${randomUUID()}` }) : new Response('{}', { status: provider })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    edge = createEntryDb(tdb.appDriver, 'edge')
  }, 120_000)

  beforeEach(() => {
    mails.length = 0
    provider = 200
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@mail.neutral-host.test')
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('mails the buyer once, with the figures and a link that opens the quote', async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    const made = await ask(owner, quote)
    expect(made.status).toBe(201)
    expect(mails).toHaveLength(1)
    const mail = mails[0] as Mail
    expect(mail.to).toEqual([BUYER])
    expect(mail.from).toBe('"Link Co" <no-reply@mail.neutral-host.test>')
    expect(mail.reply_to).toMatch(/@example\.test$/)
    for (const part of [quote.number, 'USD', '2,400.00', due.slice(0, 10)]) expect(`${mail.subject}\n${mail.text}`).toContain(part)
    expect(mail.text).not.toMatch(/8877|IBAN|1234 5678|paid/i)
    expect(made.buyerMail).toBe('sent')
    expect(await rows(owner.tenantId)).toEqual([{ status: 'SENT', to_email: BUYER }])
    const token = tokenIn(mail.text)
    expect(await reads(owner, token)).toMatchObject({ quoteNumber: quote.number, paymentRequests: [{ status: 'PENDING' }] })
    // the link the merchant already sent keeps working
    expect(await reads(owner, quote.token)).toMatchObject({ quoteNumber: quote.number })
    // a repeated request creates nothing and mails nothing
    expect((await ask(owner, quote)).status).toBe(409)
    expect(mails).toHaveLength(1)
    // replacing the buyer link ends the mailed one too
    ctx.session = owner
    await newLink(request(`/api/merchant/quotes/${quote.id}/new-link`, 'POST', {}), { params: Promise.resolve({ quoteId: quote.id }) })
    await expect(reads(owner, token)).rejects.toMatchObject({ code: 'not_found' })
  })

  it("writes in the quote's language", async () => {
    const owner = await workspace()
    await ask(owner, await quoted(owner, 'zh-CN'))
    expect(mails[0]?.subject).toContain('付款请求')
    expect(mails[0]?.text).not.toContain('已付')
  })

  it.each([
    ['zh-TW', '付款請求', '查看報價與付款方式', '付款提醒'],
    ['ar', 'طلب دفع', 'اعرض عرض السعر وطرق الدفع', 'تذكير بالدفع'],
  ])('writes a %s quote in its own language, the reminder too', async (locale, subject, view, reminderSubject) => {
    const owner = await workspace()
    const made = await ask(owner, await quoted(owner, locale))
    expect((await reminder(owner, made.id)).status).toBe(200)
    expect(mails).toHaveLength(2)
    expect(mails[0]?.subject).toContain(subject)
    expect(mails[1]?.subject).toContain(reminderSubject)
    for (const mail of mails) {
      expect(mail.text).toContain(view)
      expect(`${mail.subject}\n${mail.text}`).not.toMatch(/reminder|Amount|Payment|查看报价|请在/)
    }
  })

  describe('one company name per language (b39)', () => {
    const chineseRegistered = (who: Session, names: object = { 'zh-CN': '北门灯饰有限公司' }) =>
      sql(
        `INSERT INTO company_profile (tenant_id, legal_names) VALUES ($1, $2::jsonb)
         ON CONFLICT (tenant_id) DO UPDATE SET legal_names = EXCLUDED.legal_names`,
        [who.tenantId, JSON.stringify(names)],
      )
    const issuedSeller = async (quoteId: string) =>
      (await sql<{ s: string }>("SELECT document->>'sellerLegalName' AS s FROM quote_version WHERE quote_id = $1", [quoteId]))[0]?.s
    async function draft(who: Session, locale: string) {
      ctx.session = who
      const contact = randomUUID()
      await sql(`INSERT INTO contact (id, tenant_id, name, email) VALUES ($1, $2, 'Buyer', $3)`, [contact, who.tenantId, `${contact}@example.test`])
      const res = await createQuote(
        request('/api/merchant/quotes', 'POST', {
          currency: 'USD',
          locale,
          contactId: contact,
          lines: [{ description: 'LED panel', quantity: '1', unit: 'pcs', unitPriceMinor: '100' }],
        }),
      )
      return ((await res.json()) as { quote: { id: string } }).quote.id
    }
    const detail = async (who: Session, quoteId: string) => (await readMerchantQuoteDetail(createEntryDb(tdb.appDriver, 'admin'), who, quoteId)).quote

    it('keeps the legal name on an English quote beside the English one, and mails in the English one', async () => {
      const owner = await workspace()
      await chineseRegistered(owner)
      const quote = await quoted(owner)
      expect(await issuedSeller(quote.id)).toBe('Link Co (北门灯饰有限公司)')
      const made = await ask(owner, quote)
      expect((await reminder(owner, made.id)).status).toBe(200)
      expect(mails).toHaveLength(2)
      for (const mail of mails) {
        expect(mail.subject).toContain('Link Co')
        expect(`${mail.from}\n${mail.subject}\n${mail.text}`).not.toContain('北门')
        expect(mail.from).toBe('"Link Co" <no-reply@mail.neutral-host.test>')
        expect(mail.reply_to).toMatch(/@example\.test$/)
      }
      // the currency once
      expect(mails[0]?.text.match(/USD/g)).toHaveLength(1)

      await submitOrReconcileBankSlip(createEntryDb(tdb.appDriver, 'admin'), owner, made.id, {
        amountMinor: '240000',
        currency: 'USD',
        reconcile: true,
        reconcileNote: 'seen on the statement',
      })
      const received = mails.at(-1)
      expect(received?.subject).toContain('Payment received')
      expect(received?.subject).toContain('Link Co')
      expect(received?.text).not.toContain('北门')
      expect(received?.from).toBe('"Link Co" <no-reply@mail.neutral-host.test>')
      expect(received?.reply_to).toMatch(/@example\.test$/)
    })

    it('uses the Chinese legal name in Chinese', async () => {
      const owner = await workspace()
      await chineseRegistered(owner)
      const quote = await quoted(owner, 'zh-CN')
      expect(await issuedSeller(quote.id)).toBe('北门灯饰有限公司')
      await ask(owner, quote)
      expect(mails[0]?.from).toContain('北门灯饰有限公司')
    })

    it('tells the merchant before sending when there is no English name, and never invents one', async () => {
      const owner = await workspace()
      await chineseRegistered(owner)
      await sql("UPDATE tenant SET legal_name = '北门灯饰有限公司', display_name_zh = '北门灯饰' WHERE id = $1", [owner.tenantId])
      const english = await draft(owner, 'en')
      expect(await detail(owner, english)).toMatchObject({ sellerNameMissing: true })
      expect(await detail(owner, await draft(owner, 'zh-CN'))).not.toHaveProperty('sellerNameMissing')
      // sending is not blocked
      expect((await sendQuote(request(`/api/merchant/quotes/${english}/send`, 'POST', {}), { params: Promise.resolve({ quoteId: english }) })).status).toBe(200)
      expect(await issuedSeller(english)).toBe('北门灯饰有限公司')
      expect(await detail(owner, english)).not.toHaveProperty('sellerNameMissing')

      // a display name in English is a confirmed English name
      await sql('UPDATE company_profile SET short_names = $2::jsonb WHERE tenant_id = $1', [owner.tenantId, '{"en":"Northgate Lighting"}'])
      const next = await draft(owner, 'en')
      expect(await detail(owner, next)).not.toHaveProperty('sellerNameMissing')
      await sendQuote(request(`/api/merchant/quotes/${next}/send`, 'POST', {}), { params: Promise.resolve({ quoteId: next }) })
      expect(await issuedSeller(next)).toBe('Northgate Lighting (北门灯饰有限公司)')
      // what was sent stays as it was
      expect(await issuedSeller(english)).toBe('北门灯饰有限公司')
    })
  })

  it('says it is queued while mail is not configured, and sends it when asked again', async () => {
    const owner = await workspace()
    vi.stubEnv('RESEND_API_KEY', '')
    const made = await ask(owner, await quoted(owner))
    expect(made.buyerMail).toBe('queued')
    expect(mails).toHaveLength(0)
    expect((await mailRoute(owner, made.id, 'GET')).body).toEqual({ buyerMail: 'queued', canSend: true })
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    expect((await mailRoute(owner, made.id, 'POST')).body.buyerMail).toBe('sent')
    expect(mails).toHaveLength(1)
    expect((await rows(owner.tenantId)).map((r) => r.status)).toEqual(['SENT'])
  })

  it('says it failed, and sends again on request', async () => {
    const owner = await workspace()
    provider = 422
    const made = await ask(owner, await quoted(owner))
    expect(made.status).toBe(201)
    expect(made.buyerMail).toBe('failed')
    provider = 200
    expect((await mailRoute(owner, made.id, 'POST')).body.buyerMail).toBe('sent')
    expect((await rows(owner.tenantId)).map((r) => r.status)).toEqual(['FAILED', 'SENT'])
  })

  it('sends nothing to an address on the do-not-send list', async () => {
    const owner = await workspace()
    const quote = await quoted(owner, 'en', 'stop@example.test')
    await sql("INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, 'stop@example.test', 'UNSUBSCRIBE')", [owner.tenantId])
    const made = await ask(owner, quote)
    expect(made.status).toBe(201)
    expect(made.buyerMail).toBe('suppressed')
    expect((await mailRoute(owner, made.id, 'POST')).body).toMatchObject({ buyerMail: 'suppressed', canSend: false })
    expect(mails).toHaveLength(0)
  })

  it('lets only those who may request payment send it, and nobody from another workspace', async () => {
    const owner = await workspace()
    const [sales, finance, viewer] = [await member(owner.tenantId, 'SALES'), await member(owner.tenantId, 'FINANCE'), await member(owner.tenantId, 'VIEWER')]
    const stranger = await workspace()
    const made = await ask(owner, await quoted(owner))
    for (const who of [owner, sales, finance, viewer]) {
      // one request takes only three mails a day, so each member starts from none
      await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL SESSION AUTHORIZATION postgres')
        await tx.query('DELETE FROM outbound_message WHERE tenant_id = $1', [owner.tenantId])
      })
      mails.length = 0
      const may = (
        await tdb.admin.transaction(async (tx) => {
          await tx.query('SET LOCAL ROLE app_platform')
          await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [who.tenantId, who.userId])
          return (await tx.query<{ ok: boolean }>("SELECT app_member_can(app_tenant_id(), 'payment_request.create', 'write') AS ok")).rows
        })
      )[0]?.ok
      const before = mails.length
      const res = await mailRoute(who, made.id, 'POST')
      expect(res.status).toBe(may ? 200 : 403)
      expect(mails.length).toBe(may ? before + 1 : before)
    }
    expect((await mailRoute(stranger, made.id, 'POST')).status).toBe(404)
    expect((await mailRoute(stranger, made.id, 'GET')).status).toBe(404)
    // the other workspace sees neither the mail nor the link's key
    const other = createEntryDb(tdb.appDriver, 'admin')
    const seen = await other.asTenant({ ...stranger, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ n: number }>(
        `SELECT ((SELECT count(*) FROM quote_link_alias WHERE tenant_id = $1::uuid)
               + (SELECT count(*) FROM outbound_message WHERE tenant_id = $1::uuid))::int AS n`,
        [owner.tenantId],
      ),
    )
    expect(seen.rows[0]?.n).toBe(0)
    await expect(reads(stranger, tokenIn(mails[0]?.text ?? ''))).rejects.toMatchObject({ code: 'not_found' })
  })

  const replaceLink = (owner: Session, quoteId: string) => {
    ctx.session = owner
    return newLink(request(`/api/merchant/quotes/${quoteId}/new-link`, 'POST', {}), { params: Promise.resolve({ quoteId }) })
  }
  /** Moves a date into the past, which no route does */
  const age = (table: 'quote' | 'payment_request', column: 'valid_until' | 'expires_at', id: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE ${table} SET ${column} = now() - interval '1 minute' WHERE id = $1`, [id])
      await tx.query('RESET ROLE')
      await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    })

  for (const [name, first] of [
    ['a waiting mail', 'unconfigured'],
    ['a mail the provider may have taken', 'fault'],
  ] as const) {
    it(`never resends ${name} with a link that was replaced`, async () => {
      const owner = await workspace()
      const quote = await quoted(owner)
      if (first === 'unconfigured') vi.stubEnv('RESEND_API_KEY', '')
      else provider = 503
      const made = await ask(owner, quote)
      expect(made.buyerMail).toBe(first === 'unconfigured' ? 'queued' : 'unconfirmed')
      await replaceLink(owner, quote.id)
      provider = 200
      mails.length = 0
      vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
      expect((await mailRoute(owner, made.id, 'POST')).body.buyerMail).toBe('sent')
      expect(mails).toHaveLength(1)
      expect(await reads(owner, tokenIn(mails[0]?.text ?? ''))).toMatchObject({ quoteNumber: quote.number })
      expect((await rows(owner.tenantId)).map((r) => r.status)).toEqual(['FAILED', 'SENT'])
    })
  }

  for (const [why, blocked] of [
    ['the request is past its due date', 'request_expired'],
    ['the quote is past its validity', 'quote_not_open'],
    ['the quote was withdrawn', 'link_withdrawn'],
  ] as const) {
    it(`sends nothing when ${why}, and says so`, async () => {
      const owner = await workspace()
      const quote = await quoted(owner)
      vi.stubEnv('RESEND_API_KEY', '')
      const made = await ask(owner, quote)
      vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
      if (why.includes('due date')) await age('payment_request', 'expires_at', made.id)
      else if (why.includes('validity')) await age('quote', 'valid_until', quote.id)
      else {
        ctx.session = owner
        const res = await withdrawQuote(request(`/api/merchant/quotes/${quote.id}/withdraw`, 'POST', {}), {
          params: Promise.resolve({ quoteId: quote.id }),
        })
        expect(res.status).toBe(200)
      }
      const res = await mailRoute(owner, made.id, 'POST')
      // a withdrawn quote cancels nothing else here: either way no mail leaves and the panel names the reason
      expect(res.body).toMatchObject({ canSend: false, blocked })
      expect(mails).toHaveLength(0)
      // the database refuses as well, whatever the caller thinks
      const claimed = await createEntryDb(tdb.appDriver, 'admin').asTenant({ ...owner, actor: 'MEMBER' }, (tx) =>
        tx.query("SELECT c.id FROM outbound_message o, LATERAL e3_claim_payment_mail(o.id, 'resend') c WHERE o.kind = 'PAYMENT_REQUEST'"),
      )
      expect(claimed.rows).toEqual([])
    })
  }

  it('stops at three mails for one request in a day', async () => {
    const owner = await workspace()
    const made = await ask(owner, await quoted(owner))
    for (let press = 0; press < 5; press++) await mailRoute(owner, made.id, 'POST')
    expect(mails).toHaveLength(3)
    expect((await mailRoute(owner, made.id, 'GET')).body).toEqual({ buyerMail: 'sent', canSend: false, blocked: 'daily_limit' })
  })

  it('says a timed out or refused-by-fault mail may not have arrived', async () => {
    const owner = await workspace()
    provider = 503
    expect((await ask(owner, await quoted(owner))).buyerMail).toBe('unconfirmed')
  })

  it('marks a waiting mail as not sent when the buyer unsubscribes', async () => {
    const owner = await workspace()
    vi.stubEnv('RESEND_API_KEY', '')
    const made = await ask(owner, await quoted(owner, 'en', 'later@example.test'))
    await sql("INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, 'later@example.test', 'UNSUBSCRIBE')", [owner.tenantId])
    expect((await rows(owner.tenantId)).map((r) => r.status)).toEqual(['SUPPRESSED'])
    expect((await mailRoute(owner, made.id, 'GET')).body).toEqual({ buyerMail: 'suppressed', canSend: false, blocked: 'suppressed' })
  })

  it('does not count mails the provider refused', async () => {
    const owner = await workspace()
    provider = 401
    const made = await ask(owner, await quoted(owner))
    for (let press = 0; press < 3; press++) await mailRoute(owner, made.id, 'POST')
    provider = 200
    expect((await mailRoute(owner, made.id, 'POST')).body).toEqual({ buyerMail: 'sent', canSend: true })
  })

  it('counts resends of one mail through an outage once', async () => {
    const owner = await workspace()
    provider = 503
    const made = await ask(owner, await quoted(owner))
    for (let press = 0; press < 3; press++) {
      expect((await mailRoute(owner, made.id, 'POST')).body).toEqual({ buyerMail: 'unconfirmed', canSend: true })
    }
    provider = 200
    expect((await mailRoute(owner, made.id, 'POST')).body).toEqual({ buyerMail: 'sent', canSend: true })
    expect(new Set(mails.map((m) => m.text)).size).toBe(1)
    // two more mails fill the day, and then nothing leaves
    await mailRoute(owner, made.id, 'POST')
    await mailRoute(owner, made.id, 'POST')
    const before = mails.length
    expect((await mailRoute(owner, made.id, 'POST')).body).toMatchObject({ canSend: false, blocked: 'daily_limit' })
    expect(mails.length).toBe(before)
  })

  it('a withdrawn quote: cancel the request, issue a new version, ask again - and the buyer is mailed', async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    const made = await ask(owner, quote)
    const params = { params: Promise.resolve({ quoteId: quote.id }) }
    ctx.session = owner
    expect((await withdrawQuote(request(`/api/merchant/quotes/${quote.id}/withdraw`, 'POST', {}), params)).status).toBe(200)
    // what the old text advised does not work
    expect((await replaceLink(owner, quote.id)).status).toBe(409)
    // the local profile has no second factor to check the code against
    const cancel = request(`/api/payment-requests/${made.id}/cancel`, 'POST', { reason: 'withdrawn' }, { 'x-step-up-code': '123456' })
    const cancelled = await cancelRequest(cancel, {
      params: Promise.resolve({ requestId: made.id }),
    })
    expect(cancelled.status).toBe(200)
    const revised = await reviseQuote(request(`/api/merchant/quotes/${quote.id}/revise`, 'POST', {}), params)
    expect(revised.status).toBeLessThan(300)
    const nextId = ((await revised.json()) as { id: string }).id
    const sent = await sendQuote(request(`/api/merchant/quotes/${nextId}/send`, 'POST', {}), { params: Promise.resolve({ quoteId: nextId }) })
    expect(sent.status).toBe(200)
    mails.length = 0
    expect((await ask(owner, { id: nextId, account: quote.account })).buyerMail).toBe('sent')
    expect(await reads(owner, tokenIn(mails[0]?.text ?? ''))).toMatchObject({ quoteNumber: quote.number })
  })

  it('tells the merchant nothing that is not so', async () => {
    const { readFileSync } = await import('node:fs')
    const panel = readFileSync(new URL('../src/components/sales/buyer-payment-mail.tsx', import.meta.url), 'utf8')
    expect(panel).not.toMatch(/Issue a new link|请先生成新链接|have gone out|已发过 3 封|You can send it again|可以重新发送/)
  })

  const remindBuyer = async (owner: Session, requestId: string) => {
    ctx.session = owner
    mails.length = 0
    const res = await remind(request(`/api/payment-requests/${requestId}/remind`, 'POST', {}), { params: Promise.resolve({ requestId }) })
    expect(res.status).toBe(200)
    return mails[0]?.text ?? ''
  }

  it('a reminder carries the link of the payment mail, and no link once that one is dead', async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    const made = await ask(owner, quote)
    const mailed = tokenIn(mails[0]?.text ?? '')
    const text = await remindBuyer(owner, made.id)
    expect(tokenIn(text)).toBe(mailed)
    await replaceLink(owner, quote.id)
    expect(await remindBuyer(owner, made.id)).not.toContain('/quote')
    // a reminder writes no payment mail, so it takes nothing from the daily limit
    expect(await rows(owner.tenantId)).toHaveLength(1)
  })

  it('the request page reads the mail as sent, and says when its link has been replaced', async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    const made = await ask(owner, quote)
    const detail = await readMerchantPaymentRequestDetail(createEntryDb(tdb.appDriver, 'admin'), owner, made.id)
    expect(detail.paymentRequest?.sentAtIso).toBeTruthy()
    await replaceLink(owner, quote.id)
    expect((await mailRoute(owner, made.id, 'GET')).body).toEqual({ buyerMail: 'link_replaced', canSend: true })
    mails.length = 0
    expect((await mailRoute(owner, made.id, 'POST')).body.buyerMail).toBe('sent')
    expect(await reads(owner, tokenIn(mails[0]?.text ?? ''))).toMatchObject({ quoteNumber: quote.number })
  })

  it('gives the reason when nothing can be sent after an earlier mail', async () => {
    const owner = await workspace()
    const made = await ask(owner, await quoted(owner, 'en', 'once@example.test'))
    await sql("INSERT INTO inquiry_setting (tenant_id, sending_paused_at, sending_pause_reason) VALUES ($1, now(), 'BOUNCE_RATE')", [owner.tenantId])
    expect((await mailRoute(owner, made.id, 'GET')).body).toEqual({ buyerMail: 'sent', canSend: false, blocked: 'paused' })
    await sql('UPDATE inquiry_setting SET sending_paused_at = NULL, sending_pause_reason = NULL WHERE tenant_id = $1', [owner.tenantId])
    await sql("INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, 'once@example.test', 'UNSUBSCRIBE')", [owner.tenantId])
    expect((await mailRoute(owner, made.id, 'GET')).body).toEqual({ buyerMail: 'sent', canSend: false, blocked: 'suppressed' })
  })

  const reminder = async (who: Session, requestId: string) => {
    ctx.session = who
    const res = await remind(request(`/api/payment-requests/${requestId}/remind`, 'POST', {}), { params: Promise.resolve({ requestId }) })
    return { status: res.status, body: (await res.json()) as { reason?: string } }
  }

  it('sends at most three reminders for a request in a day, also when pressed together', async () => {
    const owner = await workspace()
    const made = await ask(owner, await quoted(owner))
    mails.length = 0
    const pressed = await Promise.all(Array.from({ length: 6 }, () => reminder(owner, made.id)))
    expect(pressed.map((p) => p.status).sort()).toEqual([200, 200, 200, 409, 409, 409])
    expect(pressed.find((p) => p.status === 409)?.body.reason).toBe('reminder_daily_limit')
    expect(mails).toHaveLength(3)
    // another workspace sees none of the count and cannot add to it
    const stranger = await workspace()
    expect((await reminder(stranger, made.id)).status).toBe(404)
    const seen = await createEntryDb(tdb.appDriver, 'admin').asTenant({ ...stranger, actor: 'MEMBER' }, (tx) =>
      tx.query<{ n: number; id: string | null }>('SELECT (SELECT count(*) FROM payment_reminder)::int AS n, e3_reserve_reminder($1::uuid)::text AS id', [
        made.id,
      ]),
    )
    expect(seen.rows[0]).toEqual({ n: 0, id: null })
  })

  it('does not count a reminder the provider refused, and counts one that may have arrived', async () => {
    const owner = await workspace()
    const made = await ask(owner, await quoted(owner))
    provider = 422
    for (let press = 0; press < 4; press++) expect((await reminder(owner, made.id)).status).toBe(503)
    provider = 503
    for (let press = 0; press < 3; press++) expect((await reminder(owner, made.id)).status).toBe(503)
    provider = 200
    expect((await reminder(owner, made.id)).body.reason).toBe('reminder_daily_limit')
  })

  it("reminds in the quote's language", async () => {
    const owner = await workspace()
    const made = await ask(owner, await quoted(owner, 'zh-CN'))
    const text = await remindBuyer(owner, made.id)
    expect(mails[0]?.subject).toContain('付款提醒')
    expect(text).toContain('查看报价与付款方式')
    expect(text).not.toMatch(/reminder|Amount due/)
  })
})
