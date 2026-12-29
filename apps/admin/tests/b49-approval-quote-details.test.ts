// Batch 49: the approval card and dialog show what would be issued. Real handlers and migrations.
import { randomUUID } from 'node:crypto'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => who.locale }))
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))

import { PATCH as edit } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as submit } from '@/app/api/merchant/quotes/[quoteId]/submit-approval/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { POST as decide } from '@/app/api/merchant/workflows/approvals/[approvalId]/route'
import { GET as queue } from '@/app/api/merchant/workflows/runs/route'
import { ApprovalDecisionDialog } from '@/app/automation/approvals/approval-decision-dialog'
import { parseApprovalsWorkspacePayload } from '@/app/automation/approvals/automation-approvals-model'
import { AutomationApprovalsWorkbench } from '@/app/automation/approvals/automation-approvals-workbench'
import en from '@/app/automation/approvals/messages.en.json'
import zhCN from '@/app/automation/approvals/messages.zh-CN.json'
import { mergeContacts } from '@/server/contact-merge'
import { listQuotesSentBack } from '@/server/quote-approval'

const ORIGIN = 'https://admin.neutral-host.test'
type Member = { tenantId: string; userId: string }
let testDb: TestDb
let owner: Member
let sales: Member
let other: Member
let quoteId = ''
let approvalId = ''

const provision = (email: string, slug: string) =>
  testDb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>('SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, $5, NULL)', [
      email,
      slug,
      slug,
      'lighting',
      'en',
    ])
    const row = res.rows[0] as { out_tenant_id: string; out_user_id: string }
    return { tenantId: row.out_tenant_id, userId: row.out_user_id }
  })

const request = (as: Member, path: string, body: unknown, method = 'POST') => {
  who.session = as
  return new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) })
const queued = async (as: Member) => {
  who.session = as
  return (await (await queue()).json()) as { approvals: Array<Record<string, unknown>> }
}

beforeAll(async () => {
  testDb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(testDb.appDriver, 'admin'))
  owner = await provision('owner@b49.example', 'b49-a')
  other = await provision('owner-b@b49.example', 'b49-b')
  sales = { tenantId: owner.tenantId, userId: randomUUID() }
  const inquiryId = randomUUID()
  await testDb.db.asPlatform({ staffId: randomUUID(), reason: 'test data' }, async (tx) => {
    await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [sales.userId, 'li@b49.example'])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [owner.tenantId, sales.userId])
    await tx.query(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, message)
       VALUES ($1, $2, 'EMAIL', 'Anna Kern', 'Kern Licht GmbH', 'anna@kern.example', 'Please quote')`,
      [inquiryId, owner.tenantId],
    )
  })
  const created = await createQuote(
    request(sales, '/api/merchant/quotes', {
      currency: 'USD',
      locale: 'en',
      inquiryId,
      incoterm: 'FOB',
      incotermPlace: 'Ningbo',
      paymentTerms: '30% deposit, 70% before shipment',
      lines: ['Floodlight 50W', 'Floodlight 100W', 'Bracket', 'Driver'].map((description) => ({
        description,
        quantity: '100',
        unit: 'pcs',
        unitPriceMinor: '975',
      })),
    }),
  )
  if (created.status >= 300) throw new Error(`create ${created.status} ${await created.text()}`)
  quoteId = ((await created.json()) as { quote: { id: string } }).quote.id
  const sent = await submit(request(sales, `/api/merchant/quotes/${quoteId}/submit-approval`, {}), params({ quoteId }))
  approvalId = ((await sent.json()) as { approvalId: string }).approvalId
}, 120_000)

afterAll(async () => {
  await testDb.close()
})

describe('batch 49: what an approver sees', () => {
  it('gives a member who may send quotes the buyer, items, total and terms of the draft', async () => {
    const item = (await queued(owner)).approvals.find((a) => a.id === approvalId)
    expect(item).toMatchObject({
      affectedTargetSummary: 'Quote',
      requestedBy: 'li@b49.example',
      quote: {
        href: `/quotes/editor/${quoteId}`,
        number: null,
        buyer: 'Kern Licht GmbH · Anna Kern',
        lineCount: 4,
        total: '$3,900.00',
        term: 'FOB Ningbo',
        validUntil: null,
        paymentTerms: '30% deposit, 70% before shipment',
      },
    })
    const lines = (item?.quote as { lines: string[] }).lines
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('Floodlight 50W · 100 pcs × $9.75 = $975.00')
  })

  it('gives nothing to the submitter without the send permission or to another workspace', async () => {
    expect(JSON.stringify(await queued(sales))).not.toContain('Kern Licht')
    expect(JSON.stringify(await queued(other))).not.toContain('Kern Licht')
  })

  it.each([
    ['en', en, 'Submitted by'],
    ['zh-CN', zhCN, '提交人'],
  ] as const)('shows it on the card and shortly in the dialog (%s), with the queue first', async (locale, copy, submittedBy) => {
    who.locale = locale
    const payload = await queued(owner)
    who.locale = 'en'
    const html = renderToStaticMarkup(h(AutomationApprovalsWorkbench, { locale, initialSnapshot: payload }))
    for (const text of ['Kern Licht GmbH', 'Floodlight 50W', 'FOB Ningbo', '30% deposit', copy.queue.quote.draftNumber, copy.queue.quote.validityDefault])
      expect(html).toContain(text)
    expect(html).toContain(`href="/quotes/editor/${quoteId}"`)
    expect(html).toContain(copy.queue.quote.more.replace('{count}', '1'))
    expect(html).toContain(`${submittedBy}: li@b49.example`)
    expect(html).not.toContain('QUOTE_FOLLOW_UP:')
    expect(html.indexOf('data-approvals-section="pending-queue"')).toBeLessThan(html.indexOf('data-approvals-section="autonomy-summary"'))
    expect(html).toMatch(/<details[^>]*data-autonomy-levels/)
    expect(html).not.toMatch(/<details[^>]*data-autonomy-levels[^>]*\sopen/)

    const target = parseApprovalsWorkspacePayload({ workflowsPayload: payload, grantsPayload: {} }).snapshot.approvals[0] ?? null
    const dialog = renderToStaticMarkup(
      h(ApprovalDecisionDialog, {
        copy,
        open: true,
        mode: 'APPROVE',
        target,
        submitting: false,
        submitError: null,
        onCancel: () => {},
        onConfirm: () => {},
      }),
    )
    for (const text of [
      'Kern Licht GmbH',
      copy.queue.quote.itemCount.replace('{count}', '4'),
      locale === 'en' ? '$3,900.00' : 'US$3,900.00',
      copy.queue.quote.validityDefault,
    ])
      expect(dialog).toContain(text)
    for (const text of ['FOB Ningbo', '30% deposit', copy.queue.quote.draftNumber]) expect(dialog).not.toContain(text)
  })

  it('gives lead time, notes and freight apart from the items, the version replaced, and a passed validity date', async () => {
    const made = await createQuote(
      request(sales, '/api/merchant/quotes', {
        currency: 'USD',
        locale: 'en',
        leadTime: '25 days',
        notes: 'Packed four to a carton',
        lines: [
          { description: 'Floodlight', quantity: '10', unitPriceMinor: '100' },
          { kind: 'SHIPPING', description: 'Sea freight', quantity: '1', unitPriceMinor: '500' },
        ],
      }),
    )
    expect(made.status).toBeLessThan(300)
    const id = ((await made.json()) as { quote: { id: string } }).quote.id
    const sent = await submit(request(sales, `/api/merchant/quotes/${id}/submit-approval`, {}), params({ quoteId: id }))
    const request2 = ((await sent.json()) as { approvalId: string }).approvalId
    const shown = async () => (await queued(owner)).approvals.find((a) => a.id === request2)?.quote as Record<string, unknown>
    expect(await shown()).toMatchObject({ leadTime: '25 days', notes: 'Packed four to a carton', lineCount: 1, freight: '$5.00', replaces: null })
    expect((await shown()).lines).toHaveLength(1)
    const html = renderToStaticMarkup(h(AutomationApprovalsWorkbench, { locale: 'en', initialSnapshot: await queued(owner) }))
    for (const text of ['25 days', 'Packed four to a carton', '$5.00']) expect(html).toContain(text)

    // issued, revised, and the revision's date passed while it waited
    expect(
      (await decide(request(owner, `/api/merchant/workflows/approvals/${request2}`, { decision: 'APPROVE' }), params({ approvalId: request2 }))).status,
    ).toBe(200)
    const [next] = await testDb.db.asPlatform({ staffId: randomUUID(), reason: 'test data' }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO quote (tenant_id, kind, currency, locale, number_year, number_seq, revision, revises_quote_id, valid_until, created_by)
         SELECT tenant_id, kind, currency, locale, number_year, number_seq, 2, id, now() - interval '1 day', $2::uuid FROM quote WHERE id = $1::uuid
         RETURNING id::text AS id`,
        [id, sales.userId],
      )
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, description, quantity, unit_price_minor, price_source)
         VALUES ($1, $2::uuid, 0, 'Floodlight', 10, 100, 'MANUAL')`,
        [owner.tenantId, res.rows[0]?.id],
      )
      return res.rows
    })
    const nextId = String(next?.id)
    const again = await submit(request(sales, `/api/merchant/quotes/${nextId}/submit-approval`, {}), params({ quoteId: nextId }))
    const request3 = ((await again.json()) as { approvalId: string }).approvalId
    const item = (await queued(owner)).approvals.find((a) => a.id === request3)?.quote
    expect(item).toMatchObject({ replaces: 1, expired: true })
    const card = renderToStaticMarkup(h(AutomationApprovalsWorkbench, { locale: 'en', initialSnapshot: await queued(owner) }))
    expect(card).toContain(en.queue.quote.replaces.replace('{version}', '1'))
    expect(card).toContain(en.queue.quote.expired)
    const refused = await decide(request(owner, `/api/merchant/workflows/approvals/${request3}`, { decision: 'APPROVE' }), params({ approvalId: request3 }))
    expect(refused.status).toBe(422)
    expect(await refused.json()).toMatchObject({ reason: 'expired_validity' })
  })

  it('withdraws a waiting request when the customer is merged, says why, and takes a new one', async () => {
    const [survivor, merged] = [randomUUID(), randomUUID()]
    await testDb.db.asPlatform({ staffId: randomUUID(), reason: 'test data' }, async (tx) => {
      for (const [id, email] of [
        [survivor, 'keep@b49.example'],
        [merged, 'gone@b49.example'],
      ])
        await tx.query('INSERT INTO contact (id, tenant_id, name, email, created_by) VALUES ($1, $2, $3, $3, $4)', [id, owner.tenantId, email, owner.userId])
    })
    const made = await createQuote(
      request(sales, '/api/merchant/quotes', {
        currency: 'USD',
        locale: 'en',
        contactId: merged,
        lines: [{ description: 'Floodlight', quantity: '1', unitPriceMinor: '100' }],
      }),
    )
    const id = ((await made.json()) as { quote: { id: string } }).quote.id
    const submitIt = async () =>
      ((await (await submit(request(sales, `/api/merchant/quotes/${id}/submit-approval`, {}), params({ quoteId: id }))).json()) as { approvalId: string })
        .approvalId
    const first = await submitIt()
    const db = await who.getDb()
    expect(await mergeContacts(db, owner, survivor, merged)).toMatchObject({ outcome: 'merged', quotes: 1 })
    expect((await queued(owner)).approvals.map((a) => a.id)).not.toContain(first)
    const back = await listQuotesSentBack(db, sales)
    expect(back.find((q) => q.quoteId === id)?.reason).toContain('customer record was merged')
    const second = await submitIt()
    expect(second).not.toBe(first)
    expect((await decide(request(owner, `/api/merchant/workflows/approvals/${second}`, { decision: 'APPROVE' }), params({ approvalId: second }))).status).toBe(
      200,
    )
  })

  it('refuses an approval of the version that was shown once the draft has changed', async () => {
    const changed = await edit(request(sales, `/api/merchant/quotes/${quoteId}`, { paymentTerms: '100% advance' }, 'PATCH'), params({ quoteId }))
    expect(changed.status).toBe(200)
    const res = await decide(request(owner, `/api/merchant/workflows/approvals/${approvalId}`, { decision: 'APPROVE' }), params({ approvalId }))
    expect(res.status).toBe(409)
    expect((await queued(owner)).approvals.map((a) => a.id)).not.toContain(approvalId)
  })
})
