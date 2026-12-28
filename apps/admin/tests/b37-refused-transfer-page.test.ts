// A bank transfer staff refused: the merchant's transfer page shows the outcome with the note, to that merchant only (real migrations).
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), sendResendMail: vi.fn(), session: null as null | { tenantId: string; userId: string } }))
vi.mock('@platform/adapters', async (original) => ({ ...(await original<object>()), sendResendMail: browser.sendResendMail }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/wallet/transfer' }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getRequestConfig: (config: unknown) => config }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { GET as notifications } from '@/app/api/notifications/route'
import { GET as topups } from '@/app/api/wallet/topups/route'
import TransferPage from '@/app/wallet/transfer/page'
import en from '@/components/ui/notification-drawer-messages.en.json'
import zhCN from '@/components/ui/notification-drawer-messages.zh-CN.json'
import { parseNotificationsPayload, toNotificationViewItems } from '@/components/ui/notification-drawer-model'
import { sweepNotifications } from '@/server/notification-sweep'

const uid = (n: number) => `f1437000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, STAFF, OTHER] = [uid(1), uid(2), uid(3), uid(4)]

describe('refused bank transfer on the transfer page', () => {
  let tdb: TestDb
  const page = async () => renderToStaticMarkup((await TransferPage()) as never)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    browser.session = { tenantId: TENANT, userId: OWNER }
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'two workspaces and a refused transfer for a test' }, async (tx) => {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@example.test', 'o'), ($2, 's@example.test', 's')`, [OWNER, STAFF])
      for (const [id, slug] of [
        [TENANT, 'refused-a'],
        [OTHER, 'refused-b'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           SELECT $1, $2, $2, $2, 'MY', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
          [id, slug],
        )
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [id, OWNER])
        await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [id])
      }
      await tx.query(`INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1, 'USD', 'MANUAL', 12345)`, [TENANT])
      await tx.query(`UPDATE topup SET status = 'FAILED', refusal_note = 'No money arrived for this slip.'`)
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('shows the amount and the note, and nothing to another merchant', async () => {
    const html = await page()
    expect(html).toContain('data-refused-transfer')
    expect(html).toContain('123.45')
    expect(html).toContain('No money arrived for this slip.')
    expect(html).toContain('You can submit a new transfer below')
    browser.session = { tenantId: OTHER, userId: OWNER }
    const other = await page()
    expect(other).not.toContain('data-refused-transfer')
    expect(other).not.toContain('No money arrived')
  })

  it('tells the merchant once in the app, with the note only, and the top-up list carries the note', async () => {
    browser.session = { tenantId: TENANT, userId: OWNER }
    const items = parseNotificationsPayload(await (await notifications()).json())?.items ?? []
    expect(items.map((i) => i.eventType)).toEqual(['wallet.topup_refused'])
    for (const [messages, locale, title] of [
      [en, 'en', 'Bank transfer not accepted'],
      [zhCN, 'zh-CN', '银行转账未通过'],
    ] as const) {
      expect(toNotificationViewItems(items, messages as never, locale)[0]).toMatchObject({ title, body: 'No money arrived for this slip.' })
    }
    const listed = (await (await topups(new Request('http://admin.test/api/wallet/topups'))).json()) as {
      items: { status: string; refusalNote?: string | null }[]
    }
    expect(listed.items).toEqual([expect.objectContaining({ status: 'FAILED', refusalNote: 'No money arrived for this slip.' })])
    browser.session = { tenantId: OTHER, userId: OWNER }
    expect(parseNotificationsPayload(await (await notifications()).json())?.items).toEqual([])
  })

  it('mails the note and the address of the transfer page, never an internal reason', async () => {
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('MAIL_FROM', 'no-reply@pay.example')
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', 'https://admin.example.test')
    browser.sendResendMail.mockResolvedValue({ messageId: 'm-refused' })
    await sweepNotifications(createEntryDb(tdb.appDriver, 'worker'))
    const sent = browser.sendResendMail.mock.calls.map((call) => call[1] as { subject: string; text: string })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.subject).toBe('银行转账未通过')
    expect(sent[0]?.text).toContain('No money arrived for this slip.\nhttps://admin.example.test/wallet/transfer\n')
  })
})
