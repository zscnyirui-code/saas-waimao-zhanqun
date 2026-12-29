// A workspace that has not chosen a wallet currency is shown none, and no form that would save a limit in one.
import { NextIntlClientProvider } from 'next-intl'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => env.locale,
  getTranslations: async () => (key: string) => key,
  getRequestConfig: (factory: unknown) => factory,
}))
// the shell is the same on every page and reads far more than this test is about
vi.mock('@/components/app-shell', () => ({ AppShell: (p: { children: unknown }) => p.children }))

import BillingPage from '@/app/wallet/billing/page'
import BudgetInvoicePage from '@/app/wallet/budget-invoice/page'
import BudgetOverrunPage from '@/app/wallet/budget-overrun/page'
import CostCapPage from '@/app/wallet/cost-cap/page'

describe('b49 wallet pages before a currency is chosen', () => {
  let tdb: TestDb
  const one = (sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return String((await tx.query<{ id: string }>(sql, params)).rows[0]?.id)
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('b49w', 'b49w', 'b49w', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const userId = await one("INSERT INTO user_account (email, display_name) VALUES ('o@b49w.test', 'o') RETURNING id")
    await one("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE') RETURNING id", [tenantId, userId])
    env.session = { tenantId, userId }
    vi.stubEnv('DATABASE_URL', 'postgres://b49.invalid/b49')
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const text = async (page: () => Promise<unknown>) => {
    const html = renderToStaticMarkup(
      createElement(NextIntlClientProvider, { locale: env.locale, messages: {}, timeZone: 'UTC' } as never, (await page()) as ReactElement),
    )
    return { html, words: html.replace(/<[^>]+>/g, ' ') }
  }
  const CURRENCY = /USD|CNY|MYR|SGD|VND|¥|人民币|US\$/

  it.each(['en', 'zh-CN'])('%s: the billing page shows zeros without a currency', async (locale) => {
    env.locale = locale
    const { words } = await text(BillingPage)
    expect(words).toContain('0.00')
    expect(words).not.toMatch(CURRENCY)
  })

  it.each([
    ['budget-invoice', BudgetInvoicePage],
    ['budget-overrun', BudgetOverrunPage],
    ['cost-cap', CostCapPage],
  ] as const)('%s: says the wallet is not open and links to the top-up page', async (_name, page) => {
    for (const locale of ['en', 'zh-CN']) {
      env.locale = locale
      const { html, words } = await text(page as () => Promise<unknown>)
      expect(html).toContain('data-wallet-not-opened')
      expect(html).toContain('href="/wallet/topup"')
      expect(html).not.toContain('<form')
      expect(words).not.toMatch(CURRENCY)
      expect(words).not.toContain('0.00')
    }
  })
})
