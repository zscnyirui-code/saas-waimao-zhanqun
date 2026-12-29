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
    for (const text of ['Kern Licht GmbH', locale === 'en' ? '$3,900.00' : 'US$3,900.00', 'FOB Ningbo', '30% deposit', copy.queue.quote.draftNumber])
      expect(dialog).toContain(text)
  })

  it('refuses an approval of the version that was shown once the draft has changed', async () => {
    const changed = await edit(request(sales, `/api/merchant/quotes/${quoteId}`, { paymentTerms: '100% advance' }, 'PATCH'), params({ quoteId }))
    expect(changed.status).toBe(200)
    const res = await decide(request(owner, `/api/merchant/workflows/approvals/${approvalId}`, { decision: 'APPROVE' }), params({ approvalId }))
    expect(res.status).toBe(409)
    expect((await queued(owner)).approvals.map((a) => a.id)).not.toContain(approvalId)
  })
})
