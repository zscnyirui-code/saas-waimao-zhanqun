// No payment provider is connected: a quote can carry the merchant's bank details or payment link,
// and the merchant records receipt by hand. Public copy must not claim provider collection or automatic paid status.
import { describe, expect, it } from 'vitest'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'

describe.each([
  [
    'en',
    en,
    /direct (Airwallex|PSP)|direct merchant PSP|direct PSP|direct collection|direct settlement|licensed payment providers|You connect your own|collect funds directly/i,
    /by hand/,
    /No payment provider is connected/,
  ],
  ['zh-CN', zh, /直连收款|直连支付机构|持牌支付机构直接付款|账号直连/, /手工/, /没有接通任何支付机构/],
] as const)('buyer payments (%s)', (_locale, messages, overclaim, byHand, noProvider) => {
  const { features, pricing, rates } = messages.pages

  it.each([
    ['home', JSON.stringify([messages.trust, messages.outcomes])],
    ['features', JSON.stringify(features)],
    ['pricing', JSON.stringify(pricing)],
    ['rates', JSON.stringify(rates)],
  ])('%s claims no provider collection', (_name, text) => {
    expect(text).not.toMatch(overclaim)
  })

  it('says receipt is recorded by hand and no provider is connected', () => {
    expect(features.stage4Body).toMatch(byHand)
    expect(features.stage4Body).toMatch(noProvider)
    expect(pricing.planGrowthFeat3).toMatch(byHand)
    expect(rates.pspCard3Body).toMatch(noProvider)
  })
})
