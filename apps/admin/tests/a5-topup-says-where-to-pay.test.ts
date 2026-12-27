// The merchant is told where to send a bank transfer, what a credited top-up brought, and every published price.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as notifications } from '@/app/api/notifications/route'
import { GET as summary } from '@/app/api/wallet/summary/route'
import { readInbox } from '@/app/settings/inbox'
import inboxEn from '@/app/settings/inbox.en.json'
import inboxZh from '@/app/settings/inbox.zh-CN.json'
import { parseWalletSummaryApiResponse } from '@/app/wallet/topup/wallet-topup-model'
import { WalletTopupWorkbench } from '@/app/wallet/topup/wallet-topup-workbench'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import en from '@/components/ui/notification-drawer-messages.en.json'
import zhCN from '@/components/ui/notification-drawer-messages.zh-CN.json'
import { parseNotificationsPayload, toNotificationViewItems } from '@/components/ui/notification-drawer-model'
import { sweepNotifications } from '@/server/notification-sweep'
import { loadWalletOverview } from '@/server/wallet-overview'
import { readPublishedRateVersions } from '@/server/wallet-rates'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb, sendResendMail } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn(), sendResendMail: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@platform/adapters', async (original) => ({ ...(await original<object>()), sendResendMail }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/wallet' }))

const uid = (n: number) => `14050000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const STAFF = uid(99)
const TOPUP = uid(31)
const get = async () => (await (await summary(new Request('https://merchant.example.test/api/wallet/summary'))).json()) as Record<string, unknown>

let fx: TestDb
const platform = (text: string) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<Record<string, unknown>>(text)).rows
  })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  fx = await createTestDb({ files: loadMigrations() })
  getDb.mockResolvedValue(createEntryDb(fx.appDriver, 'admin'))
  currentSession.mockResolvedValue(A)
  await platform(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES ('${A.tenantId}', 'pay-a', 'Pay A', '甲', 'MY', 'lighting', '1.0', 'ACTIVE')`)
  await platform(`INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'a@pay.example', 'A'), ('${STAFF}', 's@pay.example', 'S')`)
  await platform(`INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'PLATFORM_ADMIN')`)
  await platform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE')`)
  await platform(`INSERT INTO wallet (tenant_id, currency) VALUES ('${A.tenantId}', 'USD')`)
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await fx?.close()
})

describe('where to send the money', () => {
  it('says nothing about an account while none is stored', async () => {
    const body = await get()
    expect(body).not.toHaveProperty('bankAccountConfigured')
    expect(parseWalletSummaryApiResponse(body)?.bankAccountConfigured).toBe(false)
  })

  it('shows the stored account in full with the merchant’s own remittance code', async () => {
    await platform(`INSERT INTO platform_receiving_account (account_name, bank_name, account_number, swift_bic, currency, updated_by)
      VALUES ('Example Test Company', 'Test Bank', 'TEST0000123456', 'TESTMYKL', 'USD', '${STAFF}')`)
    const body = await get()
    const code = String(body.remittanceCode)
    for (const locale of ['en', 'zh-CN'] as const) {
      const html = renderToStaticMarkup(
        h(WalletTopupWorkbench, { locale, initialSnapshot: parseWalletSummaryApiResponse(body) as never, defaultDialogOpen: true }),
      )
      for (const value of ['Example Test Company', 'Test Bank', 'TEST0000123456', 'TESTMYKL', 'USD', code]) expect(html).toContain(value)
    }
  })
})

describe('a credited top-up', () => {
  it('tells the owner once, with the amount and the new balance, in the dashboard and by mail', async () => {
    await platform(`INSERT INTO topup (id, tenant_id, currency, method, amount_minor) VALUES ('${TOPUP}', '${A.tenantId}', 'USD', 'MANUAL', 12345)`)
    await platform(`UPDATE topup SET status = 'CREDITED', bank_reference = 'BANK-1', credited_by = '${STAFF}' WHERE id = '${TOPUP}'`)
    const rows = parseNotificationsPayload(await (await notifications()).json())
    expect(rows?.items.map((i) => i.eventType)).toEqual(['wallet.topped_up'])
    expect(toNotificationViewItems(rows?.items ?? [], en as never, 'en')[0]?.title).toBe('Top-up received: USD 123.45. New balance: USD 123.45')
    expect(toNotificationViewItems(rows?.items ?? [], zhCN as never, 'zh-CN')[0]?.title).toBe('充值已到账：USD 123.45，当前余额 USD 123.45')

    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('MAIL_FROM', 'no-reply@pay.example')
    sendResendMail.mockResolvedValue({ messageId: 'm-1' })
    await sweepNotifications(createEntryDb(fx.appDriver, 'worker'))
    // in the member's own language (zh-CN unless changed)
    expect(sendResendMail.mock.calls.map((c) => (c[1] as { subject: string }).subject)).toEqual(['充值已到账：USD 123.45，当前余额 USD 123.45'])
  })
})

describe('a sandbox credit', () => {
  it('is never announced as money received', async () => {
    const id = uid(32)
    await platform(`INSERT INTO topup (id, tenant_id, currency, method, amount_minor, provider, provider_payment_id)
      VALUES ('${id}', '${A.tenantId}', 'USD', 'ONLINE', 10000, 'sandbox', 'sbx-1')`)
    await platform(`UPDATE topup SET status = 'CREDITED' WHERE id = '${id}'`)
    const body = await (await notifications()).json()
    const items = parseNotificationsPayload(body)?.items ?? []
    const titles = (messages: unknown, locale: 'en' | 'zh-CN') => toNotificationViewItems(items, messages as never, locale).map((i) => i.title)
    expect(titles(en, 'en')).toContain('SANDBOX test top-up, no real money: USD 100.00. Balance: USD 223.45')
    expect(titles(zhCN, 'zh-CN')).toContain('沙盒测试充值，非真实款项：USD 100.00，当前余额 USD 223.45')

    vi.stubGlobal('fetch', async () => Response.json(body))
    for (const [messages, title] of [
      [inboxEn, 'SANDBOX test top-up, no real money'],
      [inboxZh, '沙盒测试充值，非真实款项'],
    ] as const) {
      const inbox = await readInbox(messages, new AbortController().signal)
      expect((inbox as { title: string }[]).map((r) => r.title).sort()).toEqual([title, messages.events['wallet.topped_up']].sort())
    }
    vi.unstubAllGlobals()
    vi.stubEnv('DATABASE_URL', 'postgres://configured')

    sendResendMail.mockReset().mockResolvedValue({ messageId: 'm-2' })
    await sweepNotifications(createEntryDb(fx.appDriver, 'worker'))
    expect(sendResendMail.mock.calls.map((c) => (c[1] as { subject: string }).subject)).toEqual(['沙盒测试充值，非真实款项：USD 100.00，当前余额 USD 223.45'])
  })
})

describe('published prices', () => {
  it('lists every price of the list in force', async () => {
    const [list] = await platform('INSERT INTO price_list (version, effective_from) VALUES (1, now()) RETURNING id::text AS id')
    await platform(`INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros) VALUES
      ('${list?.id}', 3000, 'THIRD_PARTY', 'x_post', 'COUNT', 'X_POST', 10000, 13000),
      ('${list?.id}', 3000, 'THIRD_PARTY', 'sms:my', 'COUNT', 'SMS', 100000, 130000),
      ('${list?.id}', 3000, 'THIRD_PARTY', 'kyb_check', 'COUNT', 'KYB_CHECK', 500000, 650000)`)
    await platform(`UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = '${STAFF}' WHERE id = '${list?.id}'`)
    const overview = await loadWalletOverview(A)
    expect(overview?.publishedPrices?.map((p) => p.code).sort()).toEqual(['sms:my', 'x_post'])
    const rates = await createEntryDb(fx.appDriver, 'admin').asTenant({ ...A, actor: 'MEMBER' }, (tx) => readPublishedRateVersions(tx))
    const names = rates.flatMap((v) => v.items.map((i) => i.titleEn))
    expect(names).toHaveLength(2)
    expect(names.join()).not.toMatch(/verification/i)
    for (const locale of ['en', 'zh-CN'] as const) {
      const html = renderToStaticMarkup(
        h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, h(OpsWalletWorkbench, { locale, overview: overview ?? undefined })),
      )
      expect(html).toContain('data-published-price="x_post"')
      expect(html).toContain('data-published-price="sms:my"')
      expect(html).toContain('0.013')
    }
  })
})
