// Batch 42 browser walk: the request page says what still works for an overdue bank transfer, the refund decision mail
// says what the bell says, and the editor names the amount a request needs. Real migrations; only the mail is stubbed.
// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { AiPanel } from '@/app/editor/ai-panel'
import { BuyerPaymentMail } from '@/components/sales/buyer-payment-mail'
import { sendDueNotificationMails } from '@/server/notification-sweep'

describe('what the screens say', () => {
  it.each([
    ['en', 'use Remind'],
    ['zh-CN', '请用“提醒”'],
  ])('%s: a request past its date can still be reminded by bank transfer', (locale, words) => {
    const html = renderToStaticMarkup(
      h(BuyerPaymentMail, { locale, requestId: randomUUID(), initial: { buyerMail: 'sent', canSend: false, blocked: 'request_expired' } }),
    )
    expect(html.replaceAll('&quot;', '"')).toContain(words)
  })

  it('the editor names what a request needs', () => {
    const html = renderToStaticMarkup(
      h(
        NextIntlClientProvider,
        { locale: 'en', timeZone: 'UTC', messages: MESSAGES.en } as never,
        h(AiPanel, {
          data: { content: [], root: {} },
          locale: 'en',
          onReplace() {},
          status: { mode: 'paid', short: 'credits', price: null, needed: { amountMicros: '187200', currency: 'USD' } },
        } as never) as ReactElement,
      ),
    )
    expect(html).toMatch(/needs up to [^<]*0\.1872/)
  })
})

describe('the refund decision mail', () => {
  const owner = { tenantId: randomUUID(), userId: randomUUID() }
  const staff = randomUUID()
  const mails: { to: string[]; subject: string; text: string }[] = []
  let tdb: TestDb

  const asPlatform = (text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [staff])
      return (await tx.query(text, params)).rows
    })

  beforeAll(async () => {
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@mail.neutral-host.test')
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      mails.push(JSON.parse(String(init?.body)))
      return Response.json({ id: `m-${randomUUID()}` })
    })
    tdb = await createTestDb()
    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'b42-s', 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [owner.tenantId],
    )
    await asPlatform(
      `INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, 'o@b42.test', 'O', 'en'), ($2, 's@b42.test', 'S', 'en')`,
      [owner.userId, staff],
    )
    await asPlatform(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'FINANCE_OPS')`, [staff])
    await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [owner.tenantId, owner.userId])
    await asPlatform(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [owner.tenantId])
    await asPlatform(`INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1, 'USD', 'MANUAL', 100000)`, [owner.tenantId])
    await asPlatform(`UPDATE topup SET status = 'CREDITED', bank_reference = 'IN-B42', credited_by = $1`, [staff])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it.each([
    ['APPROVED', /Refund request approved/, /USD 150\.00/],
    ['REJECTED', /Refund request refused/, /Compensation credit only\./],
  ] as const)('%s: says the decision, with the amount or the note for the merchant', async (result, heading, detail) => {
    const id = randomUUID()
    await asPlatform(
      `INSERT INTO refund_request (id, tenant_id, currency, requested_micros, status, requested_by) VALUES ($1, $2, 'USD', 200000000, 'REQUESTED', $3)`,
      [id, owner.tenantId, owner.userId],
    )
    if (result === 'APPROVED')
      await asPlatform(
        `UPDATE refund_request SET status = 'APPROVED', route = 'SAME_NAME_BANK_ACCOUNT', approved_micros = 150000000, fee_minor = 0, payout_minor = 15000, decided_by = $2, decided_at = now() WHERE id = $1`,
        [id, staff],
      )
    else
      await asPlatform(
        `UPDATE refund_request SET status = 'REJECTED', decision_note = 'Compensation credit only.', decided_by = $2, decided_at = now() WHERE id = $1`,
        [id, staff],
      )
    await asPlatform(`SELECT a6_emit($1::uuid, 'refund_request.decided', $2, $3::jsonb, '{}'::text[], $4::uuid)`, [
      owner.tenantId,
      `b42:${result}`,
      JSON.stringify({ request_id: id, result }),
      owner.userId,
    ])
    mails.length = 0
    await sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'))
    const mail = mails.find((m) => heading.test(m.subject))
    expect(mail?.subject).toMatch(heading)
    expect(mail?.text).toMatch(detail)
  })

  it('with a fee kept, names what is transferred and the fee', async () => {
    const id = randomUUID()
    await asPlatform(
      `INSERT INTO refund_request (id, tenant_id, currency, requested_micros, status, requested_by) VALUES ($1, $2, 'USD', 200000000, 'REQUESTED', $3)`,
      [id, owner.tenantId, owner.userId],
    )
    await asPlatform(
      `UPDATE refund_request SET status = 'APPROVED', route = 'SAME_NAME_BANK_ACCOUNT', approved_micros = 150000000, fee_minor = 500, payout_minor = 14500, decided_by = $2, decided_at = now() WHERE id = $1`,
      [id, staff],
    )
    await asPlatform(`SELECT a6_emit($1::uuid, 'refund_request.decided', 'b42:fee', $2::jsonb, '{}'::text[], $3::uuid)`, [
      owner.tenantId,
      JSON.stringify({ request_id: id, result: 'APPROVED' }),
      owner.userId,
    ])
    mails.length = 0
    await sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'))
    const text = mails.find((m) => /Refund request approved/.test(m.subject))?.text
    expect(text).toContain('Fee kept: USD 5.00')
    expect(text).toContain('transfer USD 145.00 to you by hand')
  })
})
