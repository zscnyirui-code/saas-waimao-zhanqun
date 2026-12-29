// @vitest-environment happy-dom
// Batch 45: no page may issue a price the approver did not see, or go around a waiting approval request.
// Pages and routes run against the real database.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { MobileApprovalWorkbench } from '@/components/mobile/mobile-approval-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
let owner: { tenantId: string; userId: string }
let sales: { tenantId: string; userId: string }
let finance: { tenantId: string; userId: string }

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
  if (!id) return method === 'POST' ? createQuote(req) : listQuotes(req)
  const params = { params: Promise.resolve({ quoteId: id }) }
  if (action === 'send') return send(req, params)
  if (action === 'submit-approval') return submit(req, params)
  return method === 'PATCH' ? saveQuote(req, params) : readQuote(req, params)
}

beforeAll(async () => {
  vi.stubEnv('APP_BASE_URL', ORIGIN)
  tdb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  owner = await tdb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>(
      "SELECT * FROM a1_self_service_provision_workspace('owner@guard.example', 'guard-a', 'guard-a', 'lighting', 'en', NULL)",
    )
    return { tenantId: String(res.rows[0]?.out_tenant_id), userId: String(res.rows[0]?.out_user_id) }
  })
  sales = { tenantId: owner.tenantId, userId: '45100000-0000-4000-8000-0000000000b1' }
  finance = { tenantId: owner.tenantId, userId: '45100000-0000-4000-8000-0000000000b3' }
  await tdb.db.asPlatform({ staffId: '45100000-0000-4000-8000-0000000000b2', reason: 'test member' }, async (tx) => {
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'sales@guard.example', 'sales')", [sales.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [owner.tenantId, sales.userId])
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'finance@guard.example', 'finance')", [finance.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'FINANCE', 'ACTIVE')", [owner.tenantId, finance.userId])
  })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

let root: Root | null = null
let host: HTMLElement
let hold: Promise<void> | null = null
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    if (hold && !init?.method?.startsWith('P') && /\/api\/merchant\/quotes\/[^/?]+$/.test(String(input))) await hold
    return route(input, init)
  })
  who.session = owner
  hold = null
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host.remove()
  vi.unstubAllGlobals()
  calls.length = 0
})

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 200)))
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)
const press = async (selector: string) => {
  expect($(selector), selector).not.toBeNull()
  await act(async () => $<HTMLButtonElement>(selector)?.click())
  await settle()
}
const type = async (selector: string, value: string) => {
  const el = $<HTMLTextAreaElement>(selector)
  if (!el) throw new Error(`no field ${selector}`)
  const proto =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
const mount = async (node: ReactNode) => {
  await act(async () => root?.render(node))
  await settle()
}

const call = async (session: typeof owner, path: string, method = 'GET', body?: unknown) => {
  who.session = session
  const res = await route(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  who.session = owner
  return { status: res.status, body: (await res.json()) as Record<string, never> }
}
const read = async (id: string) =>
  (await call(owner, `/api/merchant/quotes/${id}`)).body as unknown as {
    quote: { updatedAtIso?: string; status: string }
    approval: { approvalId: string | null }
  }
const line = (price: string) => ({ description: 'LED panel', quantity: '10', unit: 'pcs', unitPriceMinor: price })
const draft = async (validUntil?: string) => {
  const res = await call(owner, '/api/merchant/quotes', 'POST', { currency: 'USD', lines: [line('2400')], ...(validUntil ? { validUntil } : {}) })
  expect(res.status).toBe(201)
  return (res.body as unknown as { quote: { id: string } }).quote.id
}
const ask = async (id: string) => expect((await call(sales, `/api/merchant/quotes/${id}/submit-approval`, 'POST', {})).status).toBe(200)
const edit = async (id: string, price: string) => expect((await call(owner, `/api/merchant/quotes/${id}`, 'PATCH', { lines: [line(price)] })).status).toBe(200)
const requests = async (id: string) =>
  tdb.db.asTenant(
    { ...owner, actor: 'MEMBER', readOnly: true },
    async (tx) =>
      (
        await tx.query<{ status: string; decision_note: string | null; decided_by: string | null }>(
          'SELECT status, decision_note, decided_by::text AS decided_by FROM approval_request WHERE subject_id = $1::uuid ORDER BY created_at',
          [id],
        )
      ).rows,
  )

describe('issuing around a waiting request', () => {
  it('refuses a send that does not say what was seen', async () => {
    const id = await draft()
    await ask(id)
    expect((await call(owner, `/api/merchant/quotes/${id}/send`, 'POST', {})).status).toBe(409)
    expect((await read(id)).quote.status).toBe('DRAFT')
    expect((await requests(id)).map((r) => r.status)).toEqual(['PENDING'])
  })

  it('records the request as approved, by the sender, when what was seen is current', async () => {
    const id = await draft()
    await ask(id)
    const seen = (await read(id)).quote.updatedAtIso
    expect(seen).toBeTruthy()
    expect((await call(owner, `/api/merchant/quotes/${id}/send`, 'POST', { expectedUpdatedAt: seen })).status).toBe(200)
    expect(await requests(id)).toEqual([{ status: 'APPROVED', decision_note: null, decided_by: owner.userId }])
    const audit = await tdb.db.asTenant(
      { ...owner, actor: 'MEMBER', readOnly: true },
      async (tx) => (await tx.query<{ action: string }>("SELECT action FROM audit_log WHERE metadata->>'quoteId' = $1 ORDER BY action", [id])).rows,
    )
    expect(audit.map((r) => r.action)).toContain('approval.approved')
  })

  it('the approver is told the true reason when the validity date has passed', async () => {
    const id = await draft(new Date(Date.now() + 1500).toISOString())
    await ask(id)
    const approvalId = (await read(id)).approval.approvalId
    await new Promise((resolve) => setTimeout(resolve, 1700))
    const res = await call(owner, `/api/merchant/workflows/approvals/${approvalId}`, 'POST', { decision: 'APPROVE' })
    expect(res.body).toMatchObject({ reason: 'expired_validity' })
  })
})

const card = (id: string, action: string) => `[data-quote-action="${action}"][data-quote-id="${id}"]`
const workbench = () => mount(h(MobileApprovalWorkbench, { locale: 'en', initialTab: 'quotes', autoLoad: true }))

describe('/mobile and /mobile/approvals', () => {
  it('approving a waiting quote records the approval', async () => {
    const id = await draft()
    await ask(id)
    await workbench()
    await press(card(id, 'approve'))
    expect((await read(id)).quote.status).toBe('SENT')
    expect((await requests(id)).map((r) => r.status)).toEqual(['APPROVED'])
  })

  it('does not issue a price changed after the list was shown, says so and reloads', async () => {
    const id = await draft()
    await workbench()
    await edit(id, '9900')
    await press(card(id, 'approve'))
    expect((await read(id)).quote.status).toBe('DRAFT')
    expect($(`[data-quote-error="${id}"]`)?.textContent).toMatch(/changed/i)
    expect($(`[data-quote-approval-card="${id}"]`)?.textContent).toContain('990')
    await press(card(id, 'approve'))
    expect((await read(id)).quote.status).toBe('SENT')
  })

  it('returning a waiting quote records REJECTED with the reason', async () => {
    const id = await draft()
    await ask(id)
    await workbench()
    await press(card(id, 'reject'))
    await press('[data-quote-reject-reason]')
    await type('[data-quote-reject-note]', 'too cheap')
    await press('[data-quote-reject-submit]')
    const [request] = await requests(id)
    expect(request?.status).toBe('REJECTED')
    expect(request?.decision_note).toContain('too cheap')
    expect(document.body.textContent).toContain('sent back to its author')
    expect(document.body.textContent).not.toContain('were saved to the quote draft')
  })
})

describe('/quotes', () => {
  const open = async () => {
    const list = await call(owner, '/api/merchant/quotes')
    await mount(
      h(SalesQuotesDesktop, { locale: 'en', showBreadcrumb: false, liveEnabled: true, initialSnapshot: list.body as unknown as MerchantQuotesSnapshotView }),
    )
    const button = (text: string, scope: ParentNode) => Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
    await act(async () => button('New quote', host.querySelector('header') ?? host)?.click())
    const field = (name: string) => `[data-quote-line-field="${name}"]`
    const currency = Array.from(document.querySelectorAll('select')).find((el) => Array.from(el.options).some((o) => o.value === 'USD'))
    currency?.setAttribute('data-test-currency', '')
    await type('[data-test-currency]', 'USD')
    await type(field('description'), 'LED panel')
    await type(field('quantity'), '10')
    await type(field('unitPriceMinor'), '2400')
    await press('[data-quote-live-action="save-draft"]')
    const rows = await tdb.db.asTenant(
      { ...owner, actor: 'MEMBER', readOnly: true },
      async (tx) => (await tx.query<{ id: string }>('SELECT id::text AS id FROM quote ORDER BY created_at DESC LIMIT 1')).rows,
    )
    return rows[0]?.id as string
  }

  it('sending the saved draft records the approval asked for meanwhile', async () => {
    const id = await open()
    await ask(id)
    await press('[data-quote-live-action="approve-send"]')
    expect((await read(id)).quote.status).toBe('SENT')
    expect((await requests(id)).map((r) => r.status)).toEqual(['APPROVED'])
  })

  it('does not issue a draft changed elsewhere, says so and reloads', async () => {
    const id = await open()
    await edit(id, '9900')
    await press('[data-quote-live-action="approve-send"]')
    expect((await read(id)).quote.status).toBe('DRAFT')
    expect(document.body.textContent).toContain('changed after you opened it')
    expect($('[data-quote-live-action="approve-send"]')).toBeNull()
  })
})

describe('/mobile/quotes', () => {
  it('a second tap while the quote is being read again does not send around the request', async () => {
    const id = await draft()
    await ask(id)
    await mount(h(MobileQuotesView, { locale: 'en', autoLoad: true }))
    const inQueue = `[data-quote-select="${id}"]`
    if ($(inQueue)) await press(inQueue)
    await press('[data-quotes-action="approve"]')
    // the author changes the price and asks again: the request on screen is gone
    await edit(id, '9900')
    await ask(id)
    let release = () => {}
    hold = new Promise((resolve) => {
      release = resolve
    })
    await press('[data-quotes-send-action="confirm"]')
    await act(async () => $<HTMLButtonElement>('[data-quotes-send-action="confirm"]')?.click())
    await settle()
    expect(calls).not.toContain(`POST /api/merchant/quotes/${id}/send`)
    release()
    await settle()
    expect((await read(id)).quote.status).toBe('DRAFT')
    expect(document.body.textContent).toContain('changed after you opened it')
  })
})

const noteOf = async (id: string) =>
  tdb.db.asTenant(
    { ...owner, actor: 'MEMBER', readOnly: true },
    async (tx) => (await tx.query<{ notes: string | null }>('SELECT notes FROM quote WHERE id = $1::uuid', [id])).rows[0]?.notes ?? null,
  )
const statuses = async (id: string) => (await requests(id)).map((r) => r.status)
const openOnPhone = async (props: { canApprove?: boolean } = {}) => {
  await mount(h(MobileQuotesView, { locale: 'en', autoLoad: true, ...props }))
  await settle()
}
const writeNote = async (text: string) => {
  await press('[data-quotes-action="reject"]')
  await type('[data-quotes-field="revision-notes"]', text)
  await press('[data-quotes-revision-action="save"]')
}

describe('a note must not withdraw somebody else’s waiting request', () => {
  it('a body with only notes is refused and changes nothing, for every other member', async () => {
    const id = await draft()
    await ask(id)
    for (const member of [owner, finance]) {
      const res = await call(member, `/api/merchant/quotes/${id}`, 'PATCH', { notes: 'no' })
      expect([res.status, res.body]).toEqual([409, expect.objectContaining({ reason: 'approval_waiting' })])
    }
    expect(await noteOf(id)).toBeNull()
    expect(await statuses(id)).toEqual(['PENDING'])
    // the author may still write on their own draft, as before
    expect((await call(sales, `/api/merchant/quotes/${id}`, 'PATCH', { notes: 'mine' })).status).toBe(200)
  })

  it('/mobile/quotes: a request that arrived after opening keeps the typed reason and can then be returned', async () => {
    const id = await draft()
    expect((await call(owner, `/api/merchant/quotes/${id}`, 'PATCH', { notes: 'earlier' })).status).toBe(200)
    await openOnPhone()
    await ask(id)
    await writeNote('price too low')
    expect(await statuses(id)).toEqual(['PENDING'])
    expect(document.body.textContent).toContain('waiting for approval')
    expect($<HTMLTextAreaElement>('[data-quotes-field="revision-notes"]')?.value).toBe('price too low')
    await press('[data-quotes-revision-action="save"]')
    expect(await requests(id)).toMatchObject([{ status: 'REJECTED', decision_note: 'price too low' }])
  })

  it('/mobile/quotes: a role that may not decide is offered no Return for a waiting quote', async () => {
    const id = await draft()
    await ask(id)
    who.session = finance
    await openOnPhone({ canApprove: false })
    expect($(`[data-quotes-action="reject"]`)).toBeNull()
  })

  it('/mobile/approvals: the same role gets none, and one that asks later is not withdrawn', async () => {
    const may = { quotes: true, sendQuote: false, facts: false, site: false }
    const waiting = await draft()
    await ask(waiting)
    const later = await draft()
    who.session = finance
    await mount(h(MobileApprovalWorkbench, { locale: 'en', initialTab: 'quotes', autoLoad: true, may }))
    expect($(card(waiting, 'reject'))).toBeNull()
    who.session = owner
    await ask(later)
    who.session = finance
    await press(card(later, 'reject'))
    await press('[data-quote-reject-reason]')
    await type('[data-quote-reject-note]', 'keep me')
    await press('[data-quote-reject-submit]')
    expect(await statuses(later)).toEqual(['PENDING'])
    expect($('[data-reject-sheet="quote"]')?.textContent).toContain('waiting for approval')
    expect($<HTMLTextAreaElement>('[data-quote-reject-note]')?.value).toBe('keep me')
    expect($(card(later, 'reject'))).toBeNull()
  })

  it('/mobile/quotes: saving a note reads the lines again with the total', async () => {
    const id = await draft()
    await openOnPhone()
    await edit(id, '9900')
    await writeNote('check')
    expect($('[data-quote-line]')?.textContent).toContain('990.00')
  })

  it('/mobile/approvals: opened lines are closed when the list is read again', async () => {
    const id = await draft()
    await workbench()
    await press(card(id, 'inspect'))
    expect($(`[data-quote-lines="${id}"]`)).not.toBeNull()
    await edit(id, '9900')
    await press(card(id, 'reject'))
    await press('[data-quote-reject-reason]')
    await press('[data-quote-reject-submit]')
    expect($(`[data-quote-approval-card="${id}"]`)?.textContent).toContain('990')
    expect($(`[data-quote-lines="${id}"]`)).toBeNull()
  })
})
