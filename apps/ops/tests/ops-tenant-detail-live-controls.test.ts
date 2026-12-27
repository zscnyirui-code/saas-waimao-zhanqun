// The live tenant page offers only controls that write stored, audited data or open a working page.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'

const TENANT = '0f500000-0000-4000-8000-000000000001'

const takedown = () => ({
  id: '0f500000-0000-4000-8000-000000000009',
  staffId: '0f500000-0000-4000-8000-000000000008',
  tenantId: TENANT,
  actionType: 'SITE_TAKEDOWN',
  status: 'PENDING_REVIEW' as const,
  riskLevel: 'HIGH' as const,
  reviewMode: 'SECOND_PERSON' as const,
  reason: 'takedown drill reason',
  requestedAt: '2026-12-02T00:00:00.000Z',
  effectiveAt: null,
  reviewedBy: null,
  reviewedAt: null,
  reviewNote: null,
})

function renderLive(locale: string, pendingActions: ReturnType<typeof takedown>[] = []) {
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
          pendingActions,
          recentAuditLogs: [],
        },
      },
    }),
  )
}

describe('ops tenant page, connected to the database', () => {
  it('does not offer approval for a takedown, which already ran and has no approval route', () => {
    const html = renderLive('en', [takedown()])
    expect(html).not.toContain('data-review-gate-item')
    expect(html).not.toContain('takedown drill reason')
  })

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

  it('shows account and site status as words in both languages, not stored codes', () => {
    for (const [locale, words] of [
      ['en', ['Active', 'Site online']],
      ['zh-CN', ['正常运营', '站点正常在线']],
    ] as const) {
      const html = renderLive(locale)
      for (const word of words) expect(html).toContain(word)
      expect(html).not.toMatch(/>(ACTIVE|NORMAL)</)
    }
  })

  it('names the staff member behind a freeze request by short code, never the raw UUID', () => {
    const request = { ...takedown(), actionType: 'TENANT_FREEZE' }
    const html = renderLive('en', [request])
    expect(html).toContain('STF-')
    expect(html).not.toContain(request.staffId)
  })
})
