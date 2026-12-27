// F8-02: a campaign landing page goes live on the buyer site, so the template may not state anything about the merchant.
import { describe, expect, it } from 'vitest'
import { buildCampaignLandingPage } from '@/server/marketing-evidence'

const INVENTED =
  /test files|wiring diagrams|photometric|sample kit|sample assemblies|our engineers|engineering (team|leads)|exhibition team|sales team|Engineered for|Configurable|Reserved line|Priority Production|\bFOB\b|\bCIF\b|batch inspection|validity-bound|pre-booked|we prepare/i

describe('campaign landing templates', () => {
  it.each(['PRODUCT_LAUNCH', 'TRADE_SHOW_BOOTH', 'SEASONAL_PROMO'] as const)('%s states no capability the merchant has not confirmed', (templateKey) => {
    const page = buildCampaignLandingPage({ templateKey, headline: 'Spring offer', campaignName: 'Spring', offerCta: '' })
    const text = JSON.stringify(page)
    expect(text).toContain('Spring offer')
    expect(text).not.toMatch(INVENTED)
  })
})
