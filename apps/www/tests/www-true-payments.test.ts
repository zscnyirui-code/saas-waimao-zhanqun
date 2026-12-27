// No payment provider is connected: a quote can carry the merchant's bank details or payment link,
// and the merchant records receipt by hand. Public copy must not claim provider collection or automatic paid status.
import { describe, expect, it } from 'vitest'
import detailEn from '../src/components/detail-pages/messages.en.json'
import detailZh from '../src/components/detail-pages/messages.zh-CN.json'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'

describe.each([
  [
    'en',
    en,
    detailEn,
    /direct (Airwallex|PSP)|direct merchant PSP|direct PSP|sandbox|reconcile automatically|restricted API key|Client Secret|direct collection|direct settlement|licensed payment providers|You connect your own|collect funds directly/i,
    /by hand/,
    /No payment provider is connected/,
  ],
  ['zh-CN', zh, detailZh, /直连收款|直连支付机构|持牌支付机构直接付款|账号直连|沙箱|自动回写|API Key|开发者凭据/, /手工/, /没有接通任何支付机构/],
] as const)('buyer payments (%s)', (_locale, messages, detail, overclaim, byHand, noProvider) => {
  const { features, pricing, rates, help } = messages.pages

  it.each([
    ['features', JSON.stringify(features)],
    ['pricing', JSON.stringify(pricing)],
    ['rates', JSON.stringify(rates)],
    ['help', JSON.stringify([help, detail.helpArticles.payments, detail.helpUi])],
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
