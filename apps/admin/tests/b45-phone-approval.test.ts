// @vitest-environment happy-dom
// Batch 45: on the phone, a waiting approval request is decided, not edited around: approve records APPROVED and
// "send back" records REJECTED. The view runs against the real routes and database.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { GET as readQuote, PATCH as saveQuote } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as send } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as submit } from '@/app/api/merchant/quotes/[quoteId]/submit-approval/route'
import { POST as createQuote, GET as listQuotes } from '@/app/api/merchant/quotes/route'
import { POST as decide } from '@/app/api/merchant/workflows/approvals/[approvalId]/route'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'
import { listQuotesSentBack } from '@/server/quote-approval'

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
let owner: { tenantId: string; userId: string }
let sales: { tenantId: string; userId: string }

// the routes check the Origin header, which a browser-like Request refuses to carry: hand them a plain one
const request = (path: string, method = 'GET', body?: string) => {
  const headers = new Headers()
  const real = { url: `${ORIGIN}${path}`, method, headers, text: async () => body ?? '', json: async () => JSON.parse(body ?? '{}') }
  const values: Record<string, string> = { origin: ORIGIN, 'content-type': 'application/json', host: new URL(ORIGIN).host }
  Object.defineProperty(real, 'headers', { value: { get: (name: string) => values[name.toLowerCase()] ?? null } })
  const stream = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        if (body) controller.enqueue(new TextEncoder().encode(body))
        controller.close()
      },
    })
  Object.assign(real, { body: body === undefined ? null : stream(), clone: () => real })
  return real as unknown as Request
}
const calls: string[] = []
const route = async (input: unknown, init?: RequestInit): Promise<Response> => {
  const path = String(input).replace(ORIGIN, '')
  const method = init?.method ?? 'GET'
  const req = request(path, method, init?.body as string | undefined)
  calls.push(`${method} ${path.split('?')[0]}`)
  const [, id, action] = path.match(/^\/api\/merchant\/quotes\/([^/?]+)(?:\/([^?]+))?/) ?? []
  const approval = path.match(/^\/api\/merchant\/workflows\/approvals\/([^/?]+)/)?.[1]
  if (approval) return decide(req, { params: Promise.resolve({ approvalId: approval }) })
  if (!id) return listQuotes(req)
  const params = { params: Promise.resolve({ quoteId: id }) }
  if (action === 'send') return send(req, params)
  return method === 'PATCH' ? saveQuote(req, params) : readQuote(req, params)
}

beforeAll(async () => {
  vi.stubEnv('APP_BASE_URL', ORIGIN)
  tdb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  owner = await tdb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>(
      "SELECT * FROM a1_self_service_provision_workspace('owner@phone.example', 'phone-a', 'phone-a', 'lighting', 'en', NULL)",
    )
    return { tenantId: String(res.rows[0]?.out_tenant_id), userId: String(res.rows[0]?.out_user_id) }
  })
  sales = { tenantId: owner.tenantId, userId: '45000000-0000-4000-8000-0000000000b1' }
  await tdb.db.asPlatform({ staffId: '45000000-0000-4000-8000-0000000000b2', reason: 'test member' }, async (tx) => {
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'sales@phone.example', 'sales')", [sales.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [owner.tenantId, sales.userId])
  })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

let root: Root
let host: HTMLElement
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  calls.length = 0
})

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 150)))
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)
const press = async (selector: string) => {
  expect($(selector), selector).not.toBeNull()
  await act(async () => $<HTMLButtonElement>(selector)?.click())
  await settle()
}
const type = async (selector: string, value: string) => {
  const el = $<HTMLTextAreaElement>(selector)
  expect(el, selector).not.toBeNull()
  if (!el) return
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** A new quote of the sales member, submitted unless told otherwise; then the owner opens the phone page. */
async function open(submitted = true) {
  who.session = sales
  const made = await createQuote(
    request(
      '/api/merchant/quotes',
      'POST',
      JSON.stringify({ currency: 'USD', locale: 'en', lines: [{ description: 'Lamp', quantity: '1', unit: 'pcs', unitPriceMinor: '1500' }] }),
    ),
  )
  const madeBody = (await made.json()) as { quote: { id: string } }
  expect(made.status, JSON.stringify(madeBody)).toBe(201)
  const id = madeBody.quote.id
  if (submitted)
    expect((await submit(request(`/api/merchant/quotes/${id}/submit-approval`, 'POST', '{}'), { params: Promise.resolve({ quoteId: id }) })).status).toBe(200)
  who.session = owner
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', route)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(h(MobileQuotesView, { locale: 'en', autoLoad: true, canCreate: true, canApprove: true } as never)))
  await settle()
  if ($(`[data-quote-select="${id}"]`)) await press(`[data-quote-select="${id}"]`)
  expect($(`[data-quotes-detail="${id}"]`), 'the quote is open').not.toBeNull()
  return id
}
const stored = async (id: string) =>
  tdb.db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => ({
    quote: (await tx.query<{ status: string; notes: string | null }>('SELECT status, notes FROM quote WHERE id = $1::uuid', [id])).rows[0],
    requests: (
      await tx.query<{ status: string; decision_note: string | null }>('SELECT status, decision_note FROM approval_request WHERE subject_id = $1::uuid', [id])
    ).rows,
  }))

describe('the phone and a waiting approval request', () => {
  it('approving records the request as APPROVED, not withdrawn', async () => {
    const id = await open()
    await press('[data-quotes-action="approve"]')
    await press('[data-quotes-send-action="confirm"]')
    const after = await stored(id)
    expect(after.quote?.status).toBe('SENT')
    expect(after.requests).toEqual([{ status: 'APPROVED', decision_note: null }])
    expect($('[data-quotes-status="sent"]')?.textContent).toMatch(/QT-\d{4}-\d{4}/)
  })

  it('sending back asks for a reason and records REJECTED for the author', async () => {
    const id = await open()
    expect($('[data-quotes-action="reject"]')?.textContent).toBe('Send back')
    await press('[data-quotes-action="reject"]')
    const reason = '[data-quotes-field="revision-notes"]'
    expect($<HTMLTextAreaElement>(reason)?.value).toBe('')
    await press('[data-quotes-revision-action="save"]')
    expect((await stored(id)).requests[0]?.status).toBe('PENDING')
    await type(reason, 'Price is too low')
    await press('[data-quotes-revision-action="save"]')
    const after = await stored(id)
    expect(after.requests).toEqual([{ status: 'REJECTED', decision_note: 'Price is too low' }])
    expect(after.quote).toMatchObject({ status: 'DRAFT', notes: null })
    expect($('[data-quotes-status="sent-back"]')).not.toBeNull()
    // the author's home lists it (the badge and the mail come from the same stored decision)
    const mine = await listQuotesSentBack(await who.getDb(), sales as never)
    expect(mine.filter((q) => q.quoteId === id)).toMatchObject([{ reason: 'Price is too low' }])
    expect($('[data-quotes-action="reject"]')?.textContent).toBe('Return for Edit')
  })

  it('without a waiting request the note is saved on the draft, as before', async () => {
    const id = await open(false)
    expect($('[data-quotes-action="reject"]')?.textContent).toBe('Return for Edit')
    await press('[data-quotes-action="reject"]')
    await type('[data-quotes-field="revision-notes"]', 'check the price')
    await press('[data-quotes-revision-action="save"]')
    expect((await stored(id)).quote?.notes).toBe('check the price')
    expect(calls).not.toContain('POST /api/merchant/workflows/approvals')
  })
})
