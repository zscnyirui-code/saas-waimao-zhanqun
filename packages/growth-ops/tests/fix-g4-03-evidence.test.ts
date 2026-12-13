// G4-03: do not invent advice when a tenant's observed funnel does not support it.
import { describe, expect, it } from 'vitest'
import { createGrowthCalendarAndAnalyticsPro } from '../src/index.ts'

const dayIso = '2026-12-07'
const form = 'OPTIMIZE_INQUIRY_FORM_FRICTION'
const quotes = 'ACCELERATE_QUOTE_CONVERSION'
const market = 'DOUBLE_DOWN_TOP_BUYER_MARKET'

describe.each(['zh-CN', 'en'] as const)('G4-03 evidence-gated advice (%s)', (locale) => {
  function setup() {
    const service = createGrowthCalendarAndAnalyticsPro()
    const report = (tenantId: string) => service.generateActionableWeeklyReport({ tenantId, dayIso, locale })
    const visit = (tenantId: string, countryCode: string) =>
      service.recordPrivacyDailySaltPageview({
        tenantId,
        dayIso,
        rawVisitorIp: '192.0.2.42',
        userAgent: 'Mozilla/5.0 Firefox/128.0',
        pathname: '/products/sample',
        countryCode,
      })
    return { service, report, visit }
  }

  it('does not fabricate recommendations for an empty tenant or unsegmented page views', () => {
    const { service, report } = setup()
    service.recordFunnelStep('unsegmented', 'SITE_VISIT', 7)
    service.recordFunnelStep('unsegmented', 'PRODUCT_VIEW', 3)
    expect(report('no-data').recommendations).toEqual([])
    expect(report('unsegmented').recommendations).toEqual([])
  })

  it('stops suggesting improvements as soon as each corresponding gap closes', () => {
    const { service, report } = setup()
    const codes = () => report('sample').recommendations.map((r) => r.code).sort()
    service.recordFunnelStep('sample', 'INQUIRY_FORM_START', 2)
    expect(codes()).toEqual([form])
    service.recordFunnelStep('sample', 'INQUIRY_SUBMITTED', 2)
    expect(codes()).toEqual([quotes])
    service.recordFunnelStep('sample', 'QUOTE_SENT', 3)
    expect(codes()).toEqual([])
  })

  it('uses only the observed tenant and market, and gives up to three evidenced actions', () => {
    const { service, report, visit } = setup()
    visit('other', 'JP')
    expect(report('sample').recommendations).toEqual([])
    visit('sample', 'DE')
    const byMarket = report('sample').recommendations
    expect(byMarket.map((r) => r.code)).toEqual([market])
    expect(byMarket[0]?.dataEvidence).toContain('DE')
    service.recordFunnelStep('sample', 'INQUIRY_FORM_START', 5)
    service.recordFunnelStep('sample', 'INQUIRY_SUBMITTED', 3)
    service.recordFunnelStep('sample', 'QUOTE_SENT', 1)
    const rich = report('sample').recommendations
    expect(rich.map((r) => r.code).sort()).toEqual([form, quotes, market].sort())
    expect(rich.find((r) => r.code === form)?.dataEvidence).toMatch(/5.*3/)
    expect(rich.find((r) => r.code === quotes)?.dataEvidence).toMatch(/3.*1/)
    for (const row of rich) {
      expect(row.actionText.trim()).not.toBe('')
      expect(row.dataEvidence).not.toContain('JP')
    }
  })
})
