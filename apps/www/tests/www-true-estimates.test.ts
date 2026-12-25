// No product AI call shows an estimate first or pauses for confirmation: the editor shows the cost with the result
// (ai-panel aiCostCaption) and refuses a call the balance cannot cover (ai-credits refuseModelCall).
import { describe, expect, it } from 'vitest'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'

const texts = (m: typeof en) => JSON.stringify([m.trust.pricingBody, m.pricingTeaser.body, m.pages.pricing, m.pages.rates])

describe('cost estimate promises', () => {
  it('en', () => {
    expect(texts(en)).not.toMatch(
      /estimate (before|upfront|shown)|estimated? (range )?upfront|upfront estimate|Cost estimate shown|pause(s)? (to ask|for re-confirmation|before)|stops and asks/i,
    )
    expect(en.pages.pricing.cardModelItem3).toContain('shown with the result')
  })
  it('zh-CN', () => {
    expect(texts(zh)).not.toMatch(/先看预估|执行前先?预估|执行前先展示|费用预估区间|停下(来问|再确认|询问|确认)|征求确认|熔断确认/)
    expect(zh.pages.pricing.cardModelItem3).toContain('随结果显示')
  })
})
