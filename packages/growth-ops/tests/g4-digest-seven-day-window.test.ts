import { expect, it } from 'vitest'
import { createGrowthOpsService } from '../src/index.ts'

it('G4 counts the current UTC date and six preceding dates across a year boundary, without stale or other-tenant activity', () => {
  let instant = '2026-12-29T23:59:59.999Z'
  const service = createGrowthOpsService({ now: () => new Date(instant) })
  const tenantId = 'digest-demo-a'
  const visit = (tenant: string, userAgent: string, socialPostId?: string) =>
    service.recordStorefrontVisit({ tenantId: tenant, pathname: '/catalog', userAgent, ...(socialPostId ? { socialPostId } : {}) })
  const sample = (tenant: string) => {
    visit(tenant, 'Mozilla/5.0', 'demo-post')
    visit(tenant, 'Googlebot', 'demo-post')
    service.recordAttributedInquiry({ tenantId: tenant, socialPostId: 'demo-post' })
  }

  sample(tenantId) // one millisecond before the earliest included UTC date
  instant = '2026-12-30T00:00:00.000Z'
  sample(tenantId)
  instant = '2027-01-05T23:59:59.999Z'
  visit(tenantId, 'Mozilla/5.0')
  visit(tenantId, 'Mozilla/5.0')
  service.recordAttributedInquiry({ tenantId })
  sample('digest-demo-b')

  expect(service.buildWeeklyDigest(tenantId)).toEqual({
    tenantId,
    totalVisits: 3,
    botFilteredCount: 1,
    totalInquiries: 2,
    socialAttributedVisits: 1,
    socialAttributedInquiries: 1,
    conversionRateBps: 6667,
  })

  instant = '2027-01-13T00:00:00.000Z'
  const empty = {
    tenantId,
    totalVisits: 0,
    botFilteredCount: 0,
    totalInquiries: 0,
    socialAttributedVisits: 0,
    socialAttributedInquiries: 0,
    conversionRateBps: 0,
  }
  expect(service.buildWeeklyDigest(tenantId)).toEqual(empty) // expiration needs no incoming event
  visit(tenantId, 'Mozilla/5.0')
  expect(service.buildWeeklyDigest(tenantId)).toEqual({ ...empty, totalVisits: 1 })
})
