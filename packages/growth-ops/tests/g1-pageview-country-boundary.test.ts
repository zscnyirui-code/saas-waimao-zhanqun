import { describe, expect, it } from 'vitest'
import { createGrowthCalendarAndAnalyticsPro } from '../src/index.ts'

const dayIso = '2026-01-07'
const base = { dayIso, pathname: '/catalog', rawVisitorIp: '192.0.2.7', userAgent: 'Mozilla/5.0 Firefox/132.0' }
const fresh = () => createGrowthCalendarAndAnalyticsPro()

describe('G1-03 country-only pageview accounting through the public analytics service', () => {
  it('merges case and whitespace variants, accepting syntactically valid codes without guessing a country', () => {
    const p = fresh()
    for (const countryCode of [' us ', 'uS', 'US', 'zz']) p.recordPrivacyDailySaltPageview({ ...base, tenantId: 'synthetic-a', countryCode })
    const r = p.getSevenStepFunnelReport('synthetic-a', dayIso)
    expect(r.topCountries).toEqual([{ country: 'US', visits: 3 }, { country: 'ZZ', visits: 1 }])
    expect(r.countsByStep.SITE_VISIT).toBe(4)
    expect(r.uniqueVisitorsToday).toBe(1)
  })

  it.each(['', '   ', 'USA', 'U1', 'München', '198.51.100.5', 'name@example.invalid', 'ＣＮ', 'ß', 'ſs', 'a\nb'])(
    'keeps a visit but no country for %j', countryCode => {
      const p = fresh()
      const result = p.recordPrivacyDailySaltPageview({ ...base, tenantId: 'synthetic-a', countryCode })
      expect(result).toMatchObject({ counted: true, isNewUniqueVisitorToday: true })
      const r = p.getSevenStepFunnelReport('synthetic-a', dayIso)
      expect(r.topCountries).toEqual([])
      expect(r.countsByStep.SITE_VISIT).toBe(1)
      expect(r.uniqueVisitorsToday).toBe(1)
    },
  )

  it('isolates tenants and does not introduce bot pageviews into country or UV counts', () => {
    const p = fresh()
    p.recordPrivacyDailySaltPageview({ ...base, tenantId: 'synthetic-a', countryCode: 'DE' })
    expect(p.recordPrivacyDailySaltPageview({ ...base, tenantId: 'synthetic-a', userAgent: 'Googlebot/2.1', countryCode: 'GB' }).counted).toBe(false)
    p.recordPrivacyDailySaltPageview({ ...base, tenantId: 'synthetic-b', countryCode: 'Singapore' })
    expect(p.getSevenStepFunnelReport('synthetic-a', dayIso)).toMatchObject({ countsByStep: { SITE_VISIT: 1 }, uniqueVisitorsToday: 1, topCountries: [{ country: 'DE', visits: 1 }] })
    expect(p.getSevenStepFunnelReport('synthetic-b', dayIso)).toMatchObject({ countsByStep: { SITE_VISIT: 1 }, uniqueVisitorsToday: 1, topCountries: [] })
  })
})
