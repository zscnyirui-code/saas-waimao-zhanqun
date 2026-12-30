// @vitest-environment happy-dom
// Batch 50: the mail about a buyer's message names the quote, the buyer and what was written; the approve dialog repeats
// freight and payment terms; no label above a time in the reader's zone says UTC.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { ApprovalQueueSection } from '../src/app/automation/approvals/approval-queue-section'
import { ApprovalQuoteFacts } from '../src/app/automation/approvals/approval-quote-facts'
import { AutomationApprovalsWorkbench } from '../src/app/automation/approvals/automation-approvals-workbench'
import approvalsEn from '../src/app/automation/approvals/messages.en.json'
import { PROMPT_EVENTS, sendDueNotificationMails } from '../src/server/notification-sweep.ts'

describe('the mail about a buyer message', () => {
  const tenant = '50000000-0000-4000-8000-000000000001'
  const owner = '50000000-0000-4000-8000-000000000002'
  const company = '50000000-0000-4000-8000-000000000003'
  const contact = '50000000-0000-4000-8000-000000000004'
  const quote = '50000000-0000-4000-8000-000000000005'
  let tdb: TestDb
  const mails: { subject: string; text: string }[] = []
  const sql = (text: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(text)
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    await sql(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${tenant}', 'b50', 'B50', 'B50', 'MY', 'lighting', '1.0', 'ACTIVE')`)
    await sql(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ('${owner}', 'o@b50.test', 'O', 'en')`)
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${tenant}', '${owner}', 'OWNER', 'ACTIVE')`)
    await sql(`INSERT INTO company (id, tenant_id, name) VALUES ('${company}', '${tenant}', 'Roy Imports')`)
    await sql(`INSERT INTO contact (id, tenant_id, company_id, name, email) VALUES ('${contact}', '${tenant}', '${company}', 'Ann <Lee>', 'ann@roy.test')`)
    await sql(`INSERT INTO quote (id, tenant_id, kind, currency, contact_id) VALUES ('${quote}', '${tenant}', 'PROFORMA', 'USD', '${contact}')`)
    await sql(
      `INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ('${tenant}', '${quote}', E'Please change\\nthe port to Hamburg. ${'x'.repeat(400)}')`,
    )
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', 'https://app.example.test')
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      mails.push(JSON.parse(init.body))
      return Response.json({ id: `m${mails.length}` })
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('names the quote number, the buyer, a one-line excerpt and the link', async () => {
    await sql("SELECT a6_queue_mail(id) FROM notification WHERE event_type = 'quote.buyer_message'")
    const worker = createEntryDb(tdb.appDriver, 'worker')
    expect(await sendDueNotificationMails(worker, PROMPT_EVENTS)).toMatchObject({ sent: 1 })
    const text = mails[0]?.text ?? ''
    expect(text).toContain('Further messages within the hour are not e-mailed')
    expect(text).not.toContain('the newest')
    expect(text).toContain('Buyer: Ann <Lee>, Roy Imports')
    expect(text).toContain('Message: Please change the port to Hamburg. xxx')
    expect(text).toContain('…')
    expect(text).not.toContain('x'.repeat(200))
    expect(text).toContain(`https://app.example.test/quotes/editor/${quote}`)
  })

  it('quotes the newest message and says how many, for a buyer known from the inquiry only, without format characters', async () => {
    const inquiry = '50000000-0000-4000-8000-000000000006'
    const second = '50000000-0000-4000-8000-000000000007'
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, message, idempotency_key)
      VALUES ('${inquiry}', '${tenant}', 'EMAIL', 'Bo\u202e Chen', 'Chen\u2066 Trading', 'bo@b50.test', 'hello', 'b50-idem-inquiry-00000001')`)
    await sql(`INSERT INTO quote (id, tenant_id, kind, currency, inquiry_id) VALUES ('${second}', '${tenant}', 'PROFORMA', 'USD', '${inquiry}')`)
    for (const body of ['Hi', 'Please change the port to \u202eRotterdam\u200b and make it 500 pcs \u{1F468}\u200d\u{1F527}'])
      await sql(`INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ('${tenant}', '${second}', '${body}')`)
    await sql("SELECT a6_queue_mail(id) FROM notification WHERE event_type = 'quote.buyer_message'")
    expect(await sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'), PROMPT_EVENTS)).toMatchObject({ sent: 1 })
    const text = mails.at(-1)?.text ?? ''
    expect(text).toContain('Buyer: Bo Chen, Chen Trading')
    expect(text).toContain('2 messages, the newest: Please change the port to Rotterdam and make it 500 pcs \u{1F468}\u200d\u{1F527}')
    expect(text).not.toMatch(/[\u202e\u2066\u200b]/)
  })

  it('never joins two buyers, and draws no line for text with nothing visible in it', async () => {
    const other = '50000000-0000-4000-8000-000000000008'
    const bob = '50000000-0000-4000-8000-000000000009'
    const third = '50000000-0000-4000-8000-000000000010'
    await sql(`INSERT INTO contact (id, tenant_id, name, email) VALUES ('${bob}', '${tenant}', 'Bob', 'bob@b50.test')`)
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, message, idempotency_key)
      VALUES ('${other}', '${tenant}', 'EMAIL', 'Ann', 'Ann Co', 'ann2@b50.test', 'hello', 'b50-idem-inquiry-00000002')`)
    await sql(
      `INSERT INTO quote (id, tenant_id, kind, currency, contact_id, inquiry_id) VALUES ('${third}', '${tenant}', 'PROFORMA', 'USD', '${bob}', '${other}')`,
    )
    await sql(`INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ('${tenant}', '${third}', E'\u200b\u202e\u200d')`)
    await sql("SELECT a6_queue_mail(id) FROM notification WHERE event_type = 'quote.buyer_message'")
    expect(await sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'), PROMPT_EVENTS)).toMatchObject({ sent: 1 })
    const text = mails.at(-1)?.text ?? ''
    expect(text).toContain('Buyer: Bob\n')
    expect(text).not.toContain('Ann')
    expect(text).not.toContain('Message:')
  })
})

it('the approve dialog repeats freight and payment terms', () => {
  const quote = {
    buyer: 'Ann',
    lineCount: 1,
    total: 'USD 1.00',
    freight: 'USD 250.00',
    validUntil: '2027-01-31',
    expired: false,
    paymentTerms: '30% deposit',
    lines: [],
  }
  const html = renderToStaticMarkup(h(ApprovalQuoteFacts, { copy: approvalsEn as never, quote: quote as never, brief: true }))
  expect(html).toContain('USD 250.00')
  expect(html).toContain('30% deposit')
})

it('labels above times in the reader zone do not say UTC', () => {
  const read = (file: string) => readFileSync(join(import.meta.dirname, '../src', file), 'utf8')
  for (const locale of ['en', 'zh-CN']) {
    const review = JSON.parse(read(`components/desktop/fact-review-queue-messages.${locale}.json`))
    const rules = read(`app/inquiries/rules/messages.${locale}.json`)
    const grants = read(`app/marketing/grants/workbench/messages.${locale}.json`)
    const preflight = read(`app/onboarding/preflight/messages.${locale}.json`)
    for (const [text, keys] of [
      [JSON.stringify(review), ['reviewedAtLabel']],
      [rules, ['colReceivedAt', 'colCreatedAt']],
      [grants, ['timeLabel', 'updatedAt', 'submittedAtLabel']],
      [preflight, ['publishedAtLabel']],
    ] as const)
      for (const key of keys) for (const value of text.match(new RegExp(`"${key}": ?"[^"]*"`, 'g')) ?? []) expect(value).not.toContain('UTC')
  }
  expect(read('components/desktop/assigned-inquiries.tsx')).not.toContain('(UTC)')
})

it('the decision receipt shows the time in the reader zone', async () => {
  const zone = process.env.TZ
  process.env.TZ = 'Asia/Shanghai'
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const receipt = { refCode: 'APV-1', decision: 'APPROVED', title: 'Quote', reason: null, persisted: true, decidedAtUtc: '2026-12-30 05:06 UTC' }
  const noop = () => {}
  try {
    await act(async () =>
      root.render(
        h(ApprovalQueueSection, {
          copy: approvalsEn,
          queueState: 'ready',
          visibleApprovals: [],
          totalPendingCount: 0,
          riskFilter: 'ALL',
          categoryFilter: 'ALL',
          referenceNowMs: 0,
          runs: [],
          receipts: [receipt],
          onRiskFilterChange: noop,
          onCategoryFilterChange: noop,
          onResetFilters: noop,
          onRetryLoad: noop,
          onOpenApprove: noop,
          onOpenReject: noop,
        } as never),
      ),
    )
    expect(host.textContent).toContain('2026-12-30 13:06 GMT+8')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    process.env.TZ = zone
  }
})

it('the receipt has the time of the decision, and the countdown moves each minute', async () => {
  const zone = process.env.TZ
  process.env.TZ = 'Asia/Shanghai'
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(new Date('2026-12-30T01:00:00Z'))
  const item = { id: 'a1', title: 'Quote approval', category: 'QUOTE_FOLLOW_UP', riskTier: 'MEDIUM', status: 'PENDING', expiresAt: '2026-12-30T06:00:00Z' }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ status: 'APPROVED' })
    return Response.json(url.includes('/workflows/runs') ? { approvals: [item] } : { grants: [] })
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    await act(async () => root.render(h(AutomationApprovalsWorkbench, { locale: 'en' })))
    const card = () => host.querySelector('[data-approval-card]')?.textContent ?? ''
    const before = card()
    expect(before).not.toBe('')
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(card()).not.toBe(before)
    vi.setSystemTime(new Date('2026-12-30T04:30:00Z'))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-approval-action="open-approve"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('[data-approval-dialog-action="confirm"]')?.click())
    expect(host.textContent).toContain('2026-12-30 12:30 GMT+8')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    process.env.TZ = zone
  }
})
