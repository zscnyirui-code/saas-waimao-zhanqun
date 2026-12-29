// Batch 50: the mail about a buyer's message names the quote, the buyer and what was written; the approve dialog repeats
// freight and payment terms; no label above a time in the reader's zone says UTC.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { ApprovalQuoteFacts } from '../src/app/automation/approvals/approval-quote-facts'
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
    expect(text).toContain('Buyer: Ann <Lee>, Roy Imports')
    expect(text).toContain('Message: Please change the port to Hamburg. xxx')
    expect(text).toContain('…')
    expect(text).not.toContain('x'.repeat(200))
    expect(text).toContain(`https://app.example.test/quotes/editor/${quote}`)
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
