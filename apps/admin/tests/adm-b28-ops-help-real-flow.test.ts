// @vitest-environment happy-dom
// Faults from the batch 28 walk: two ticket references, help articles shown as raw Markdown, a vague notice button,
// a domain log that forgot what happened and a budget shown as 0.00 when none is set. Real migrations.
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: null as null | { tenantId: string; userId: string } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/wallet' }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getRequestConfig: (config: unknown) => config,
  getTranslations: async () => (key: string) => key,
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { NextRequest } from 'next/server'
import { GET as readDomains } from '@/app/api/site/domains/route'
import { GET as readTicket } from '@/app/api/support/tickets/[ticketId]/status/route'
import { formatTicketReferenceCode } from '@/app/help/help-changelog-support-model'
import { SiteDomainsWorkbench } from '@/app/site/domains/domains-workbench'
import BudgetInvoicePage from '@/app/wallet/budget-invoice/page'
import { renderGuideMarkdownLines } from '@/components/ui/help-drawer'
import en from '@/components/ui/notification-drawer-messages.en.json'
import zh from '@/components/ui/notification-drawer-messages.zh-CN.json'
import { toNotificationViewItems } from '@/components/ui/notification-drawer-model'
import { proxy } from '@/proxy'
import { listPublishedChangelog } from '@/server/changelog'

const uid = (n: number) => `f0280000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B] = [uid(1), uid(2), uid(3), uid(4)]
const TICKET = '8e055506-0000-4000-8000-05bab64dc0de'

describe('ops and help walk faults', () => {
  let tdb: TestDb

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SITE_DOMAIN_LIVE_DNS_PROBE', '0')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true), set_config('app.access_reason', 'seed a test', true)`)
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'a@shop.test', 'a'), ($2, 'b@shop.test', 'b')`, [OWNER_A, OWNER_B])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'b28-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE'), ($2, 'b28-b', 'B Co', 'B Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($3, $4, 'OWNER', 'ACTIVE')`, [
        TENANT_A,
        OWNER_A,
        TENANT_B,
        OWNER_B,
      ])
      await tx.query(
        `INSERT INTO ticket (id, tenant_id, category, priority, subject, source, opened_by)
         VALUES ($1, $2, 'GENERAL', 'NORMAL', 'Domain question', 'ADMIN', $3)`,
        [TICKET, TENANT_A, OWNER_A],
      )
      for (const [tenant, user, action, host] of [
        [TENANT_A, OWNER_A, 'domain.bind', 'shop.a-co.test'],
        [TENANT_A, OWNER_A, 'domain.verify', 'shop.a-co.test'],
        [TENANT_A, OWNER_A, 'domain.unbind', 'shop.a-co.test'],
        [TENANT_B, OWNER_B, 'domain.bind', 'shop.b-co.test'],
      ]) {
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1, 'USER', $2, $3, 'SITE_DOMAIN', $4, $5::jsonb)`,
          [tenant, user, action, uid(9), JSON.stringify({ hostname: host, ...(action === 'domain.verify' ? { verificationState: 'ACTIVE' } : {}) })],
        )
      }
    })
    browser.session = { tenantId: TENANT_A, userId: OWNER_A }
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('gives a ticket one reference and still looks up the earlier ones', async () => {
    expect(formatTicketReferenceCode(TICKET, 1)).toBe('TKT-4DC0DE')
    for (const ref of ['TKT-4DC0DE', 'TKT-01-4DC0DE']) {
      const res = await readTicket(new Request(`http://admin.test/api/support/tickets/${ref}/status`), { params: Promise.resolve({ ticketId: ref }) })
      expect(res.status, ref).toBe(200)
    }
  })

  it('renders an article as formatted text', () => {
    const html = renderToStaticMarkup(
      createElement('div', null, renderGuideMarkdownLines('## Open the inbox\nChoose **Inquiries**.\n- [help](/help)\n[x](javascript:alert(1))')),
    )
    expect(html).toMatch(/<h4[^>]*>Open the inbox<\/h4>/)
    expect(html).toMatch(/<strong[^>]*>Inquiries<\/strong>/)
    expect(html).toMatch(/<li><a[^>]*href="\/help"[^>]*>help<\/a><\/li>/)
    expect(html).not.toMatch(/##|\*\*|javascript:/)
  })

  it('names what the announcement button opens', () => {
    const item = { id: uid(20), eventType: 'announcement.published', createdAt: '2026-12-15T08:00:00.000Z', readAt: null }
    for (const [locale, copy, label] of [
      ['en', en, 'Open changelog'],
      ['zh-CN', zh, '打开更新日志'],
    ] as const) {
      const [view] = toNotificationViewItems([item], copy as never, locale)
      expect(view?.destinationLabel).toBe(label)
      expect(view?.targetHref).toBe('/settings#changelog-heading')
    }
  })

  it('lists the announcements this member received in the changelog the button opens', async () => {
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true), set_config('app.access_reason', 'seed a test', true)`)
      for (const [tenant, user, title] of [
        [TENANT_A, OWNER_A, 'Planned maintenance'],
        [TENANT_B, OWNER_B, 'Only for B'],
      ]) {
        await tx.query(
          `INSERT INTO notification (tenant_id, user_id, template_key, event_type, dedupe_key, payload)
           VALUES ($1, $2, 'announcement.published', 'announcement.published', 'announcement:x', $3::jsonb)`,
          [tenant, user, JSON.stringify({ title: { en: title, 'zh-CN': '计划维护' }, body: { en: 'Sunday 02:00 UTC', 'zh-CN': '周日' } })],
        )
      }
    })
    const items = await listPublishedChangelog(tdb.db, { tenantId: TENANT_A, userId: OWNER_A } as never, 'en')
    expect(items).toMatchObject([{ title: 'Planned maintenance', bodyMd: 'Sunday 02:00 UTC' }])
    expect(items[0]?.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  })

  it('serves help screenshots to visitors, and nothing else without a session', async () => {
    const open = async (path: string) => (await proxy(new NextRequest(`http://admin.test${path}`))).status
    expect(await open('/help-images/domain-en.jpg')).toBe(200)
    expect(await open('/help')).toBe(307)
  })

  it('keeps the stored domain events after a reload, for this workspace only', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string) =>
      url === '/api/site/domains' ? readDomains(new Request(`http://admin.test${url}`)) : Response.json({ code: 'not_found' }, { status: 404 }),
    )
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => root.render(createElement(SiteDomainsWorkbench, { locale: 'en', viewerIsOwner: false })))
      await vi.waitFor(async () => {
        await act(async () => {})
        expect(host.textContent).toContain('shop.a-co.test')
      }, 10_000)
      const lines = [...host.querySelectorAll('li')].filter((li) => li.textContent?.includes('shop.a-co.test'))
      expect(lines).toHaveLength(3)
      expect(host.textContent).not.toContain('shop.b-co.test')
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  }, 60_000)

  it('says the budget is not configured instead of 0.00 and 80 percent', async () => {
    // the budget card exists once a wallet currency is chosen (b49-no-wallet covers the time before)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD') ON CONFLICT DO NOTHING`, [TENANT_A])
    })
    const html = renderToStaticMarkup((await BudgetInvoicePage()) as never)
    const card = new DOMParser().parseFromString(html, 'text/html')
    const metric = card.querySelector('[data-wallet-metric="monthly-budget"]')
    expect(metric?.textContent).toBe('Not configured')
    expect(metric?.parentElement?.textContent).not.toContain('80%')
    const rows = [...card.querySelectorAll('[data-card="monthly-budget"] dd')].slice(0, 2).map((row) => row.textContent)
    expect(rows).toEqual(['Not configured', 'Not configured'])
  })
})
