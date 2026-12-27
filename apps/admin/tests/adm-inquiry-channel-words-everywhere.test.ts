// @vitest-environment happy-dom
// Inbox buyer panel, dashboard, reply studio and customer detail name a channel or source in words, never as the stored code.
import { MESSAGES } from '@platform/i18n'
import { createTranslator } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import HomePage from '@/app/page'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { contactSourceLabel } from '@/lib/inquiry-channel-label'

const ctx = vi.hoisted(() => ({ locale: 'en' as 'en' | 'zh-CN' }))
const INQUIRY = '44000000-0000-4000-8000-000000000001'
vi.mock('@/server/session', () => ({ requireSession: async () => ({ tenantId: 't', userId: 'u' }) }))
vi.mock('@/server/db', () => ({
  getDb: async () => ({ roles: ['app_auth'], asAuth: async (_c: unknown, work: (tx: unknown) => unknown) => work({ query: async () => ({ rows: [] }) }) }),
}))
vi.mock('@/server/material-gaps', () => ({ loadMaterialGaps: async () => [] }))
vi.mock('@/server/merchant-enforcement', () => ({ loadMerchantEnforcement: async () => ({ actions: [] }) }))
vi.mock('@/server/home-dashboard-pg', () => ({
  canQueryAdminTenantBusinessData: () => true,
  loadAdminHomeLiveSnapshot: async () => ({
    site: { liveReleaseCount: 0, productCount: 0 },
    stats: { inquiries7d: 0, quotedCount: 0, totalInquiries: 1, visitors7d: 0 },
    automation: { activeGrantsCount: 0, socialAccountsCount: 0 },
    todos: { unrepliedInquiries: 0, factsToConfirm: 0, postsToConfirm: 0, qaFailures: 0, expiring: 0 },
    recentInquiries: [{ id: INQUIRY, subject: 'S', buyerName: 'B', buyerCompany: null, buyerCountry: null, channel: 'WEB_FORM' }],
  }),
}))
vi.mock('next-intl/server', () => ({
  getRequestConfig: (fn: unknown) => fn,
  getLocale: async () => ctx.locale,
  getTranslations: async () => createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale] }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/' }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe.each([
  ['en', 'Web form', 'Source', 'Inquiry'],
  ['zh-CN', '网站表单', '来源', '询盘'],
] as const)('%s', (locale, words, sourceField, contactWords) => {
  it('inbox buyer panel', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).endsWith('/api/merchant/inquiries')
          ? Response.json({
              items: [{ id: INQUIRY, buyerName: 'B', status: 'NEW', channel: 'WEB_FORM', receivedAtIso: '2026-12-14T08:15:00.000Z', messagePreview: 'm' }],
              total: 1,
              page: 1,
              pageSize: 20,
            })
          : new Response('{}', { status: 404 }),
      ),
    )
    await act(async () => root.render(h(SalesInquiriesDesktop, { locale, escalationHref: '/x', escalationLabel: 'x', autoLoad: true, liveEnabled: true })))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    await act(async () => document.querySelector<HTMLButtonElement>('[data-action="open-inquiry-studio"]')?.click())
    expect(document.body.textContent).toContain(`${sourceField}${words}`)
    expect(document.body.textContent).not.toContain('WEB_FORM')
  })

  it('dashboard pill', async () => {
    ctx.locale = locale
    const page = await HomePage()
    const html = renderToStaticMarkup(page.props.children)
    expect(html).toContain(words)
    expect(html).not.toContain('WEB_FORM')
  })

  it('reply studio', () => {
    const html = renderToStaticMarkup(
      h(InquiryStudioWorkbench, {
        locale,
        initialSnapshot: {
          actorRole: 'admin',
          channelConfigured: true,
          initialSelectedInquiryId: INQUIRY,
          inquiries: [{ id: INQUIRY, status: 'NEW', isMine: true, message: 'hi', channel: 'WEB_FORM' }],
        },
      }),
    )
    expect(html).toContain(words)
    expect(html).not.toContain('WEB_FORM')
  })

  it('customer detail source', async () => {
    const row = {
      id: 'c1',
      company: 'Acme',
      contact: 'B',
      email: '—',
      country: '—',
      domain: '—',
      inquiriesCount: 1,
      revenueAmount: 0,
      revenueDisplay: '—',
      lastInteraction: '2026-12-14',
      stage: 'lead',
      tag: '—',
      source: 'INQUIRY',
      owner: '—',
    }
    await act(async () =>
      root.render(
        h(SalesCustomersDesktop, {
          locale,
          items: [row as never],
          importHref: '/customers/import',
          importLabel: 'i',
          followUpsHref: '/x',
          followUpsLabel: 'f',
        }),
      ),
    )
    await act(async () => document.querySelector<HTMLElement>('[data-action="open-customer-detail"]')?.click())
    expect(document.body.textContent).toContain(contactWords)
    expect(document.body.textContent).not.toContain('INQUIRY')
  })

  it('keeps a source the merchant typed', () => {
    expect(contactSourceLabel('Canton Fair 2026', locale)).toBe('Canton Fair 2026')
  })
})
