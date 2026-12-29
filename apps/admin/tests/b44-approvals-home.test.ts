// @vitest-environment node
// Batch 44: a submitted quote is seen by whoever may approve it (home, list, editor, mail within a minute), and home
// shows a role only what it can use. Real handlers, migrations and `admin` entry.
import { randomUUID } from 'node:crypto'
import { MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', async (original) => ({
  ...(await original<object>()),
  getLocale: async () => 'en',
  getTranslations: async () => createTranslator({ locale: 'en', messages: MESSAGES.en }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { GET as readQuote } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as submit } from '@/app/api/merchant/quotes/[quoteId]/submit-approval/route'
import { POST as createQuote, GET as listQuotes } from '@/app/api/merchant/quotes/route'
import HomePage from '@/app/page'
import { MINUTE_EVENTS, sendDueNotificationMails } from '@/server/notification-sweep'
import { decideQuoteApproval } from '@/server/quote-approval'

const ORIGIN = 'https://admin.neutral-host.test'
type Member = { tenantId: string; userId: string }
let tdb: TestDb
const members = {} as Record<'owner' | 'sales' | 'finance' | 'viewer' | 'editor', Member>
const mails: { to: string[]; subject: string; text: string }[] = []
let quoteId = ''

const platform = <T>(work: (tx: Parameters<Parameters<TestDb['db']['asPlatform']>[1]>[0]) => Promise<T>) =>
  tdb.db.asPlatform({ staffId: randomUUID(), reason: 'test' }, work)
const as = (member: Member) => {
  who.session = member
}
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const params = <T>(p: T) => ({ params: Promise.resolve(p) })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('APP_BASE_URL', ORIGIN)
  vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
  vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@mail.neutral-host.test')
  vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
    mails.push(JSON.parse(String(init?.body)))
    return Response.json({ id: `m-${randomUUID()}` })
  })
  tdb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  const owner = await tdb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>('SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, $5, NULL)', [
      'owner@b44.example',
      'b44-a',
      'b44-a',
      'lighting',
      'en',
    ])
    const row = res.rows[0] as { out_tenant_id: string; out_user_id: string }
    return { tenantId: row.out_tenant_id, userId: row.out_user_id }
  })
  members.owner = owner
  for (const role of ['sales', 'finance', 'viewer', 'editor'] as const) {
    const userId = randomUUID()
    await platform(async (tx) => {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [userId, `${role}@b44.example`, `Member ${role}`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [owner.tenantId, userId, role.toUpperCase()])
    })
    members[role] = { tenantId: owner.tenantId, userId }
  }
  as(members.sales)
  const created = await createQuote(
    post('/api/merchant/quotes', { currency: 'USD', locale: 'en', lines: [{ description: 'Lamp', quantity: '7', unit: 'pcs', unitPriceMinor: '1000' }] }),
  )
  quoteId = ((await created.json()) as { quote: { id: string } }).quote.id
  expect((await submit(post(`/api/merchant/quotes/${quoteId}/submit-approval`, {}), params({ quoteId }))).status).toBe(200)
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
})

const home = async (member: Member) => {
  as(member)
  const page = await HomePage()
  return renderToStaticMarkup(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never, page.props.children))
}
const cards = (html: string) => [...html.matchAll(/data-worklist-card="(\w+)"/g)].map((m) => m[1])
const links = (html: string) => new Set([...html.matchAll(/href="([^"?]*)/g)].map((m) => m[1]))

describe('a quote waiting for approval', () => {
  it('is on the approver’s home with a way to it, and not on the author’s', async () => {
    const owner = await home(members.owner)
    expect(owner).toContain('data-quotes-to-approve')
    expect(owner).toContain(`/quotes/editor/${quoteId}`)
    expect(owner).toContain('Member sales')
    for (const nobody of [members.sales, members.finance, members.viewer]) expect(await home(nobody)).not.toContain('data-quotes-to-approve')
  })

  it('is marked in the list, for the author and the approver', async () => {
    for (const member of [members.owner, members.sales]) {
      as(member)
      const body = (await (await listQuotes(new Request(`${ORIGIN}/api/merchant/quotes`))).json()) as { quotes: { id: string; awaitingApproval?: boolean }[] }
      expect(body.quotes.find((q) => q.id === quoteId)?.awaitingApproval).toBe(true)
    }
  })

  it('can be decided from the editor by an approver only', async () => {
    const view = async (member: Member) => {
      as(member)
      const res = await readQuote(new Request(`${ORIGIN}/api/merchant/quotes/${quoteId}`), params({ quoteId }))
      return ((await res.json()) as { approval: Record<string, unknown> }).approval
    }
    expect(await view(members.owner)).toMatchObject({ state: 'PENDING', canDecide: true, approvalId: expect.any(String), requestedBy: 'Member sales' })
    const author = await view(members.sales)
    expect(author).toMatchObject({ state: 'PENDING' })
    expect(author).not.toHaveProperty('canDecide')
  })

  it('reaches the approver by mail within a minute, linking to the quote', async () => {
    await sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'), MINUTE_EVENTS)
    const mail = mails.filter((m) => m.to.includes('owner@b44.example'))
    expect(mail).toHaveLength(1)
    expect(mail[0]?.text).toContain(`/quotes/editor/${quoteId}`)
  })
})

describe('home shows a role what it can use', () => {
  it.each([
    ['owner', ['inquiries', 'quotes', 'facts', 'site', 'marketing']],
    ['sales', ['inquiries', 'quotes']],
    ['finance', ['inquiries', 'quotes']],
    ['viewer', ['inquiries', 'facts', 'site']],
    ['editor', ['facts', 'site']],
  ] as const)('%s', async (role, expected) => {
    const html = await home(members[role])
    expect(cards(html)).toEqual([...expected])
    const has = (card: string) => (expected as readonly string[]).includes(card)
    for (const [card, href] of [
      ['inquiries', '/inquiries'],
      ['facts', '/facts'],
      ['site', '/site/releases'],
      ['quotes', '/quotes'],
      ['marketing', '/marketing/accounts'],
    ] as const)
      expect(links(html).has(href), href).toBe(has(card))
    expect(links(html).has('/site')).toBe(has('site'))
  })
})

// last: it fills the workspace with waiting quotes
describe('more waiting quotes than the home box holds', () => {
  const list = async (query: string) => {
    as(members.owner)
    return (await (await listQuotes(new Request(`${ORIGIN}/api/merchant/quotes${query}`))).json()) as {
      quotes: { awaitingApproval?: boolean }[]
      quoteTotal: number
      awaitingApprovalTotal?: number
    }
  }
  const draft = async () => {
    const created = await createQuote(
      post('/api/merchant/quotes', { currency: 'USD', locale: 'en', lines: [{ description: 'Lamp', quantity: '1', unit: 'pcs', unitPriceMinor: '1000' }] }),
    )
    return ((await created.json()) as { quote: { id: string } }).quote.id
  }

  it('says how many there are, links to the filter, and the filter holds all of them', async () => {
    expect(await home(members.owner)).not.toContain('status=waiting')
    as(members.sales)
    for (let i = 0; i < 20; i++) {
      const id = await draft()
      expect((await submit(post(`/api/merchant/quotes/${id}/submit-approval`, {}), params({ quoteId: id }))).status).toBe(200)
    }
    await draft()

    const owner = await home(members.owner)
    expect(owner).toContain('The oldest 20 of 21 are shown.')
    expect(owner).toContain('href="/quotes?status=waiting"')

    const all = await list('')
    expect(all).toMatchObject({ quoteTotal: 22, awaitingApprovalTotal: 21 })
    const waiting = await list('?status=waiting')
    expect(waiting.quoteTotal).toBe(21)
    expect(waiting.quotes.length).toBe(Math.min(21, all.quotes.length))
    expect(waiting.quotes.every((q) => q.awaitingApproval)).toBe(true)
  }, 60_000)
})

// Batch 45: what was sent back is on its author's home, with the reason.
describe('a quote sent back', () => {
  it('is on the author’s home only', async () => {
    as(members.sales)
    const made = await createQuote(
      post('/api/merchant/quotes', { currency: 'USD', locale: 'en', lines: [{ description: 'Desk', quantity: '1', unitPriceMinor: '900' }] }),
    )
    const id = ((await made.json()) as { quote: { id: string } }).quote.id
    expect((await submit(post(`/api/merchant/quotes/${id}/submit-approval`, {}), params({ quoteId: id }))).status).toBe(200)
    const db = await who.getDb()
    as(members.owner)
    const read = await readQuote(new Request(`${ORIGIN}/api/merchant/quotes/${id}`), params({ quoteId: id }))
    const { approval } = (await read.json()) as { approval: { approvalId: string } }
    await decideQuoteApproval(db, members.owner as never, approval.approvalId, 'REJECT', 'Too cheap for a desk')
    const sales = await home(members.sales)
    expect(sales).toContain('data-quotes-sent-back')
    expect(sales).toContain('Too cheap for a desk')
    expect(sales).toContain(`/quotes/editor/${id}`)
    for (const other of [members.owner, members.finance, members.viewer]) expect(await home(other)).not.toContain('data-quotes-sent-back')
  })
})
