// @vitest-environment happy-dom
// Batch 33: a sent quote, "Reply with this link", one press on the reply: the buyer gets the working link.
import { createHash, randomUUID } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
let session: Session | null = null
const ctx = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb, hasConfiguredDatabaseUrl: () => true }))
vi.mock('@/server/session', () => ({
  currentSession: async () => session,
  requireSession: async () => session,
  requireApiSession: async () => session,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/inquiries',
  useSearchParams: () => new URLSearchParams(),
}))

import { PUT as saveDraft } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as sendReply } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET as readInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'
import { BuyerLinkReceipt } from '@/components/sales/buyer-link-receipt'
import { takeQuoteLink } from '@/lib/quote-link-handoff'
import { readQuoteReplyPrefill } from '@/server/quote-reply-prefill'

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
let db: never
const sql = <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })

function request(path: string, body?: unknown, method = 'POST'): Request {
  const req = new Request(`${ORIGIN}${path}`, body === undefined ? { method: 'GET' } : { method, body: JSON.stringify(body) })
  const headers = new Map([
    ['origin', ORIGIN],
    ['content-type', 'application/json'],
  ])
  Object.defineProperty(req, 'headers', {
    value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null, has: (name: string) => headers.has(name.toLowerCase()) },
  })
  return req
}

async function member(tenantId: string, role: string): Promise<Session> {
  const userId = randomUUID()
  await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'P')`, [userId, `${userId.slice(0, 8)}@example.test`])
  await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
  return { tenantId, userId }
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin') as never
  ctx.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => tdb?.close?.())

/** Outside one long act: React only shows the new state when each act ends */
async function until(check: () => unknown) {
  for (let i = 0; ; i++) {
    await act(async () => void (await new Promise((done) => setTimeout(done, 25))))
    try {
      await check()
      return
    } catch (error) {
      if (i > 400) throw error
    }
  }
}

describe('b33 reply with the quote link', () => {
  it('send quote, reply with link, approve and send: the outbound message holds the working link', async () => {
    const tenantId = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
       VALUES ($1, $2, 'Own Co', 'O', 'CN', 'lighting', '1.0', 'ACTIVE', true)`,
      [tenantId, `rl-${tenantId.slice(0, 8)}`],
    )
    const owner = await member(tenantId, 'OWNER')
    const sales = await member(tenantId, 'SALES')
    const inquiryId = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message) VALUES ($1, $2, 'WEB_FORM', 'Ann', 'ann@example.test', 'Quote')`,
      [inquiryId, tenantId],
    )
    session = owner
    const line = { description: 'Panel', quantity: '1', unit: 'pcs', unitPriceMinor: '125000' }
    const made = await createQuote(request('/api/merchant/quotes', { currency: 'USD', lines: [line], inquiryId }))
    const quoteId = ((await made.json()) as { quote: { id: string } }).quote.id
    const sent = await sendQuote(request(`/api/merchant/quotes/${quoteId}/send`, {}), { params: Promise.resolve({ quoteId }) })
    const { buyerViewUrl } = (await sent.json()) as { buyerViewUrl: string }
    expect(buyerViewUrl).toContain('/quote?token=')

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.body.appendChild(document.createElement('div'))
    const params = { params: Promise.resolve({ inquiryId }) }
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
      if (url.endsWith('/reply-draft')) return saveDraft(request(url, body, 'PUT'), params)
      if (url.endsWith('/reply-send')) return sendReply(request(url, body), params)
      if (url === `/api/merchant/inquiries/${inquiryId}`) return readInquiry(request(url), params)
      return Response.json({}, { status: 404 })
    })
    // opened without a handed-over link: the text as before, the page says where to copy the link, no new link is made
    const before = createRoot(host)
    const unlinked = await readQuoteReplyPrefill(db, owner as never, inquiryId, quoteId)
    await act(async () => before.render(h(MobileInquiryDetail, { inquiryId, locale: 'en', prefill: unlinked })))
    await until(() => expect(host.querySelector('[data-reply-link-missing]')).not.toBeNull())
    expect(host.querySelector('[data-reply-link-missing] a')?.getAttribute('href')).toBe(`/quotes/editor/${quoteId}`)
    expect(host.querySelector<HTMLTextAreaElement>('#m-reply-body')?.value).not.toContain('/quote?token=')
    const hashOf = () => sql<{ hash: string }>(`SELECT encode(public_token_hash, 'hex') AS hash FROM quote WHERE id = $1`, [quoteId])
    expect((await hashOf())[0]?.hash).toBe(
      createHash('sha256')
        .update(new URL(buyerViewUrl).searchParams.get('token') as string)
        .digest('hex'),
    )
    await act(async () => before.unmount())

    const receipt = createRoot(host)
    await act(async () => receipt.render(h(BuyerLinkReceipt, { locale: 'en', url: buyerViewUrl, number: 'QT', quoteId, inquiryId })))
    const reply = host.querySelector<HTMLAnchorElement>('[data-share-link-action="reply"]')
    expect(reply?.getAttribute('href')).toBe(`/inquiries/${inquiryId}?quote=${quoteId}`)
    reply?.addEventListener('click', (event) => event.preventDefault())
    await act(async () => reply?.click())
    await act(async () => receipt.unmount())

    // what a sales member who may not see this quote gets: no text, so the handed-over link goes nowhere
    expect(await readQuoteReplyPrefill(db, sales as never, inquiryId, quoteId)).toBeNull()
    const prefill = await readQuoteReplyPrefill(db, owner as never, inquiryId, quoteId)

    const page = createRoot(host)
    await act(async () => page.render(h(MobileInquiryDetail, { inquiryId, locale: 'en', prefill })))
    await until(() => expect(host.querySelector('#m-reply-body'), host.textContent ?? '').not.toBeNull())
    const box = host.querySelector<HTMLTextAreaElement>('#m-reply-body')
    expect(box?.value).toContain(`View and accept the quote: ${buyerViewUrl}`)
    expect(box?.value).toContain('1,250.00')
    expect(host.querySelector('[data-reply-link-missing]')).toBeNull()
    expect(sessionStorage.length).toBe(0)

    const send = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Approve & send reply')
    await act(async () => send?.click())
    await until(async () => expect(await sql('SELECT 1 FROM outbound_message WHERE tenant_id = $1', [tenantId])).toHaveLength(1))
    const [out] = await sql<{ body_text: string }>('SELECT body_text FROM outbound_message WHERE tenant_id = $1', [tenantId])
    expect(out?.body_text).toContain(buyerViewUrl)
    const token = new URL(buyerViewUrl).searchParams.get('token') as string
    const [quote] = await hashOf()
    expect(createHash('sha256').update(token).digest('hex')).toBe(quote?.hash)
    await act(async () => page.unmount())

    vi.unstubAllGlobals()
  }, 60_000)

  it('takes only the buyer page of that quote, once', async () => {
    const known = 'tok-1234567890'
    const page = (address: string, value = known) => `${address}?${new URLSearchParams({ token: value })}`
    const hash = createHash('sha256').update(known).digest('hex')
    const taken = async (url: string) => {
      sessionStorage.setItem('quote-link:q', url)
      return takeQuoteLink('q', hash)
    }
    expect(await taken(page('https://shop.test/de/quote'))).toBe(page('https://shop.test/de/quote'))
    expect(await takeQuoteLink('q', hash)).toBeNull()
    for (const bad of [
      page('https://shop.test/quote', 'another-token'),
      page('http://shop.test/quote'),
      page('https://shop.test/pay'),
      page('https://user@shop.test/quote'),
      'javascript:alert(1)',
      'free text',
    ])
      expect(await taken(bad), bad).toBeNull()
    expect(sessionStorage.length).toBe(0)
  })
})
