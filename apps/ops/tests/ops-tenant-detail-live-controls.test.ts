// The live tenant page offers only controls that write stored, audited data or open a working page.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'

const TENANT = '0f500000-0000-4000-8000-000000000001'

function renderLive(locale: string) {
  return renderToStaticMarkup(
    h(TenantDetailWorkbench, {
      tenantId: TENANT,
      locale,
      wallet: { currency: 'MYR', balanceMinor: '1250' },
      liveDetail: {
        connected: true,
        detail: {
          tenant: {
            tenantId: TENANT,
            slug: 'live-lamp',
            legalName: 'Live Lamp Co.',
            displayNameZh: '灯具',
            country: 'MY',
            trustLevel: 'T0',
            status: 'ACTIVE',
            siteStatus: 'NORMAL',
            industryPack: 'lighting',
            industryPackVersion: '1.0',
            primaryDomain: null,
            inquiries30dCount: 0,
            openAbuseReportCount: 0,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
          edgeRoutes: [],
          pendingActions: [],
          recentAuditLogs: [],
        },
      },
    }),
  )
}

describe('ops tenant page, connected to the database', () => {
  it.each(['en', 'zh-CN'])('offers no unstored control and shows the stored balance (%s)', (locale) => {
    const html = renderLive(locale)
    expect(html).not.toContain('data-ops-action="jit-request"')
    expect(html).not.toContain('data-jit-access-panel')
    expect(html).not.toContain('data-ops-action="ledger-adjust"')
    expect(html).not.toContain('data-review-gate-submit-form')
    expect(html).not.toMatch(/pending connection|待接入/i)
    expect(html).toContain('href="/wallet-metering"')
    expect(html).toContain('MYR 12.50')
    expect(html).toContain('data-ops-action="freeze-toggle"')
    expect(html).toContain('data-ops-action="emergency-offline-toggle"')
  })
})
