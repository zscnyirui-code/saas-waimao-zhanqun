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
import { MobileApprovalWorkbench } from '@/components/mobile/mobile-approval-workbench'
import { listQuotesSentBack } from '@/server/quote-approval'
import { renderMerchantQuotePdf } from '@/server/quote-pdf'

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
    expect($('[data-quotes-action="reject"]')?.textContent).toBe('Buyer notes')
  })

  it('on the phone home the text is required and the tag is not', async () => {
    const id = await open()
    await phoneHome()
    await press(onCard(id, 'reject'))
    const send = () => $<HTMLButtonElement>('[data-quote-reject-submit]')
    const hint = () => $('[data-quote-reject-hint]')
    expect($('[data-reject-sheet="quote"]')?.textContent).toContain('What should change (required)')
    expect(send()?.disabled).toBe(true)
    await type('[data-quote-reject-note]', 'Price is too low')
    expect(send()?.disabled, 'no tag needed').toBe(false)
    await type('[data-quote-reject-note]', '')
    // a tag alone is not a reason, and the sheet says what is missing
    await press('[data-quote-reject-reason="price_margin"]')
    expect(send()?.disabled).toBe(true)
    expect(hint()?.textContent).toBe('Write what should change, then send it back.')
    expect(send()?.getAttribute('aria-describedby')).toBe(hint()?.id)
    await type('[data-quote-reject-note]', 'Price is too low')
    expect(hint()).toBeNull()
    await press('[data-quote-reject-submit]')
    expect((await stored(id)).requests).toEqual([{ status: 'REJECTED', decision_note: expect.stringContaining('Price is too low') }])
  })

  it('without a waiting request the note is saved on the draft, as before', async () => {
    const id = await open(false)
    expect($('[data-quotes-action="reject"]')?.textContent).toBe('Buyer notes')
    await press('[data-quotes-action="reject"]')
    await type('[data-quotes-field="revision-notes"]', 'check the price')
    await press('[data-quotes-revision-action="save"]')
    expect((await stored(id)).quote?.notes).toBe('check the price')
    expect(calls).not.toContain('POST /api/merchant/workflows/approvals')
  })
})

const note = async (id: string, text: string) => {
  who.session = owner
  const res = await saveQuote(request(`/api/merchant/quotes/${id}`, 'PATCH', JSON.stringify({ notes: text })), {
    params: Promise.resolve({ quoteId: id }),
  })
  expect(res.status).toBe(200)
}
const phoneHome = async () => {
  await act(async () => root.unmount())
  await act(async () => {
    root = createRoot(host)
    root.render(
      h(MobileApprovalWorkbench, {
        locale: 'en',
        currentPath: '/mobile',
        initialTab: 'quotes',
        autoLoad: true,
        may: { quotes: true, sendQuote: true, facts: false, site: false },
      }),
    )
  })
  await settle()
}
const printed = async (id: string) => {
  const pdf = await renderMerchantQuotePdf(await who.getDb(), owner as never, id, 'quote')
  return Buffer.from(pdf.bytes).toString('latin1')
}
const card = (id: string) => `[data-quote-approval-card="${id}"]`
const onCard = (id: string, action: string) => `button[data-quote-action="${action}"][data-quote-id="${id}"]`

describe('what the phone writes into the notes the buyer reads', () => {
  it('the quote page shows the current note to edit, says who reads it and offers no internal tags', async () => {
    const id = await open(false)
    await note(id, 'Pack in cartons')
    await phoneHome()
    await act(async () => root.unmount())
    await act(async () => {
      root = createRoot(host)
      root.render(h(MobileQuotesView, { locale: 'en', autoLoad: true, canCreate: true, canApprove: true } as never))
    })
    await settle()
    if ($(`[data-quote-select="${id}"]`)) await press(`[data-quote-select="${id}"]`)
    expect($('[data-quotes-saved-note]')?.textContent).toContain('Note printed for the buyer')
    await press('[data-quotes-action="reject"]')
    const box = '[data-quotes-field="revision-notes"]'
    expect($<HTMLTextAreaElement>(box)?.value).toBe('Pack in cartons')
    expect($('[data-quotes-revision-dialog]')?.textContent).toContain('The buyer reads')
    expect($('[data-revision-reason]')).toBeNull()
    await type(box, 'Pack in wooden crates')
    await press('[data-quotes-revision-action="save"]')
    expect((await stored(id)).quote?.notes).toBe('Pack in wooden crates')
    expect(await printed(id)).not.toContain('Pack in cartons')
  })

  it('the phone home shows the printed note and saves only what the merchant typed', async () => {
    const id = await open(false)
    await note(id, 'Pack in cartons')
    await phoneHome()
    expect($(card(id))?.textContent).toContain('Pack in cartons')
    expect($(onCard(id, 'reject'))?.textContent).toBe('Buyer notes')
    await press(onCard(id, 'reject'))
    const box = '[data-quote-reject-note]'
    expect($<HTMLTextAreaElement>(box)?.value).toBe('Pack in cartons')
    expect($<HTMLButtonElement>('[data-quote-reject-submit]')?.disabled, 'nothing changed').toBe(true)
    await type(box, 'Pack in wooden crates')
    await press('[data-quote-reject-submit]')
    expect((await stored(id)).quote?.notes).toBe('Pack in wooden crates')
  })

  it('a quick text is a sentence for the buyer, and never overwrites what is in the box', async () => {
    const id = await open(false)
    await phoneHome()
    await press(onCard(id, 'reject'))
    await press('[data-quote-reject-reason="price_margin"]')
    expect($<HTMLTextAreaElement>('[data-quote-reject-note]')?.value).toBe('Prices are being recalculated.')
    await press('[data-quote-reject-reason="payment_terms"]')
    await press('[data-quote-reject-submit]')
    expect((await stored(id)).quote?.notes).toBe('Prices are being recalculated.')
  })

  it('a typed reason does not become the printed note when the request is gone meanwhile', async () => {
    const id = await open()
    await press('[data-quotes-action="reject"]')
    const box = '[data-quotes-field="revision-notes"]'
    await type(box, 'margin too thin, ask the boss')
    // the author saves their own draft again, which withdraws the request
    who.session = sales
    await saveQuote(request(`/api/merchant/quotes/${id}`, 'PATCH', JSON.stringify({ notes: 'Pack in cartons' })), {
      params: Promise.resolve({ quoteId: id }),
    })
    who.session = owner
    await press('[data-quotes-revision-action="save"]')
    expect((await stored(id)).requests[0]?.status).not.toBe('PENDING')
    expect($<HTMLTextAreaElement>(box)?.value).toBe('Pack in cartons')
    await press('[data-quotes-revision-action="save"]')
    expect((await stored(id)).quote?.notes).toBe('Pack in cartons')
  })

  it('a send-back from a card that is out of date rejects nothing and reads the quote again', async () => {
    const id = await open()
    await phoneHome()
    who.session = sales
    const changed = await saveQuote(
      request(`/api/merchant/quotes/${id}`, 'PATCH', JSON.stringify({ lines: [{ description: 'Lamp', quantity: '1', unit: 'pcs', unitPriceMinor: '2500' }] })),
      { params: Promise.resolve({ quoteId: id }) },
    )
    expect(changed.status).toBe(200)
    expect((await submit(request(`/api/merchant/quotes/${id}/submit-approval`, 'POST', '{}'), { params: Promise.resolve({ quoteId: id }) })).status).toBe(200)
    who.session = owner
    await press(onCard(id, 'reject'))
    await press('[data-quote-reject-reason="price_margin"]')
    await type('[data-quote-reject-note]', 'Check the amount')
    await press('[data-quote-reject-submit]')
    expect((await stored(id)).requests.map((r) => r.status)).not.toContain('REJECTED')
    expect($(`[data-quote-error="${id}"]`)).not.toBeNull()
    expect($(card(id))?.textContent).toContain('25.00')
    // the reason is still there, and the card now shows the new amount: the next press sends it back
    await press('[data-quote-reject-submit]')
    expect((await stored(id)).requests.map((r) => r.status)).toContain('REJECTED')
  })

  it('a quote that was sent back says so: no approve card, not counted as pending', async () => {
    const id = await open()
    const [request1] = (await (
      await readQuote(request(`/api/merchant/quotes/${id}`), { params: Promise.resolve({ quoteId: id }) })
    )
      .json()
      .then((body: { approval?: { approvalId?: string } }) => [body.approval?.approvalId])) as string[]
    expect(
      (
        await decide(request(`/api/merchant/workflows/approvals/${request1}`, 'POST', JSON.stringify({ decision: 'REJECT', reason: 'too cheap' })), {
          params: Promise.resolve({ approvalId: String(request1) }),
        })
      ).status,
    ).toBe(200)
    await phoneHome()
    expect($(card(id))?.textContent).toContain('Sent back')
    expect($(card(id))?.textContent).toContain('too cheap')
    expect($(onCard(id, 'approve'))).toBeNull()

    await act(async () => root.unmount())
    await act(async () => {
      root = createRoot(host)
      root.render(h(MobileQuotesView, { locale: 'en', autoLoad: true, canCreate: true, canApprove: true } as never))
    })
    await settle()
    await press(`[data-quote-select="${id}"]`)
    expect($(`[data-quotes-detail="${id}"]`)?.textContent).toContain('Sent back')
    expect($(`[data-quotes-detail="${id}"]`)?.textContent).toContain('too cheap')
    expect($('[data-quotes-action="approve"]')).toBeNull()
    const listed = (await (await listQuotes(request('/api/merchant/quotes'))).json()) as { quotes: { id: string; sentBackReason?: string }[] }
    expect(listed.quotes.find((q) => q.id === id)?.sentBackReason).toBe('too cheap')
    const waiting = (await (await listQuotes(request('/api/merchant/quotes'))).json()) as { quotes: { status: string; sentBack?: boolean }[] }
    const drafts = waiting.quotes.filter((q) => q.status === 'DRAFT' && !q.sentBack).length
    expect($('[data-quotes-count]')?.textContent).toBe(drafts > 0 ? `${drafts} pending` : 'Approval queue')
  })
})

const elsewhere = 'Saved in the other window'
const stale = '[data-note-stored]'
const openNotes = async (screen: 'quotes' | 'home') => {
  const id = await open(false)
  await note(id, 'Pack in cartons')
  if (screen === 'home') await phoneHome()
  else {
    await act(async () => root.unmount())
    await act(async () => {
      root = createRoot(host)
      root.render(h(MobileQuotesView, { locale: 'en', autoLoad: true, canCreate: true, canApprove: true } as never))
    })
    await settle()
    if ($(`[data-quote-select="${id}"]`)) await press(`[data-quote-select="${id}"]`)
  }
  await press(screen === 'home' ? onCard(id, 'reject') : '[data-quotes-action="reject"]')
  return id
}
const screens = {
  quotes: { box: '[data-quotes-field="revision-notes"]', save: '[data-quotes-revision-action="save"]' },
  home: { box: '[data-quote-reject-note]', save: '[data-quote-reject-submit]' },
} as const

describe('a buyer note saved meanwhile elsewhere', () => {
  for (const screen of ['quotes', 'home'] as const) {
    const { box, save } = screens[screen]
    it(`${screen}: is not replaced silently; the stored note is shown and the next press decides`, async () => {
      const id = await openNotes(screen)
      await new Promise((resolve) => setTimeout(resolve, 5))
      await note(id, elsewhere)
      await type(box, 'My own text')
      await press(save)
      expect((await stored(id)).quote?.notes).toBe(elsewhere)
      expect($(stale)?.textContent).toContain(elsewhere)
      expect($<HTMLTextAreaElement>(box)?.value).toBe('My own text')
      expect(document.body.textContent).toContain('Not saved: this quote was changed')
      expect(document.body.textContent).not.toContain('Not issued')
      await press(save)
      expect((await stored(id)).quote?.notes).toBe('My own text')
    })

    it(`${screen}: nothing is saved when the quote cannot be read`, async () => {
      const id = await openNotes(screen)
      await note(id, elsewhere)
      await type(box, 'My own text')
      vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) =>
        String(input).includes(`/api/merchant/quotes/${id}`) && (init?.method ?? 'GET') === 'GET' ? Response.json({}, { status: 500 }) : route(input, init),
      )
      await press(save)
      expect((await stored(id)).quote?.notes).toBe(elsewhere)
      expect($<HTMLTextAreaElement>(box)?.value).toBe('My own text')
    })
  }
})
