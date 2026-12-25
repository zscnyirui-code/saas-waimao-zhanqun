// The merchant reads platform names, never the stored codes: social accounts, campaign posts and the self-check report.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/server/session', () => ({ requireSession: async () => ({ tenantId: 't', userId: 'u', role: 'OWNER' }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/link', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/server/db', () => ({ getDb: async () => ({}) }))
vi.mock('@/server/social-accounts-pg', () => ({
  listSocialAccounts: async () => [{ id: 's1', platform: 'LINKEDIN', displayName: 'Acme page', status: 'PENDING' }],
}))
vi.mock('@/server/r3-marketing-store', () => ({
  loadF8CampaignsWorkspace: async () => [
    {
      id: 'c1',
      campaignName: 'Launch',
      channel: 'SOCIAL',
      templateKey: 'PRODUCT_LAUNCH',
      trackingUrl: '/lp/x',
      socialBundle: [{ platform: 'FACEBOOK', copy: 'Copy', trackingUrl: '/lp/x' }],
      landingSlug: 'x',
      headline: 'h',
      offerCta: 'c',
      utmSource: 's',
      utmMedium: 'm',
      utmCampaign: 'u',
      budgetMinor: 0,
      currency: 'USD',
      targetInquiries: 10,
      inquiriesCount: 0,
      visitsCount: 0,
      status: 'DRAFT',
    },
  ],
}))

import messages from '@/app/help/diagnostics/messages.en.json'
import { SelfCheckReport } from '@/app/help/diagnostics/self-check-report'
import MarketingAccountsPage from '@/app/marketing/accounts/page'
import MarketingCampaignsPage from '@/app/marketing/campaigns/page'

const render = (node: ReactNode) => renderToStaticMarkup(createElement('div', null, node))

describe('platform names', () => {
  it('social accounts page', async () => {
    const html = render(await MarketingAccountsPage())
    expect(html).toContain('>LinkedIn<')
    expect(html).not.toContain('LINKEDIN')
  })

  it('campaign social posts', async () => {
    const html = render(await MarketingCampaignsPage({ searchParams: Promise.resolve({}) }))
    expect(html).toContain('>Facebook<')
    expect(html).not.toContain('>FACEBOOK<')
  })

  it('self-check report', () => {
    const initial = {
      checkedAt: '2026-01-01T00:00:00Z',
      domains: [],
      form: { result: 'NO_LIVE_SITE' as const, hostname: null, httpStatus: null, botCheck: null, mailConfigured: false },
      social: [{ platform: 'TIKTOK', status: 'ACTIVE', paused: false }],
      payment: { providers: [], bankAccounts: { active: 0, pending: 0 }, paymentLinks: 0, sandbox: false },
    }
    const html = render(createElement(SelfCheckReport, { copy: messages.selfCheck, initial }))
    expect(html).toContain('TikTok')
    expect(html).not.toContain('TIKTOK')
  })
})
