// The product allows one site per account (site.tenant_id is UNIQUE), has no route to submit business verification,
// keeps fact sources in the merchant's workspace, and its inquiry form has no lighting-specific fields.
import { describe, expect, it } from 'vitest'
import { LIGHTING_PACK } from '../../../packages/industry-packs/src/lighting-pack'
import detailEn from '../src/components/detail-pages/messages.en.json'
import detailZh from '../src/components/detail-pages/messages.zh-CN.json'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'

const attributes = LIGHTING_PACK.attributes.length

describe.each([
  [
    'en',
    en,
    detailEn,
    /Multi-site|multi-line storefronts|storefront workspaces/i,
    /(capture|submit)[^."]*(mounting height)|Captures project area|filter models by|buyer filtering|Provenance Drawer|Inquiry Cart|derived from confirmed master carton|40GP|source references on the product page/i,
    /not open yet/,
  ],
  [
    'zh-CN',
    zh,
    detailZh,
    /多站点|站点矩阵/,
    /自动带出|采集工程照明面积|一次性提交照明|即时筛选|按功率[^。"]*筛选|询价车|外箱尺寸推算|40GP|商品页查看[^。"]*来源/,
    /暂不能在线提交/,
  ],
] as const)('site claims (%s)', (_locale, messages, detail, severalSites, noSuchFeature, notOpen) => {
  const all = JSON.stringify([messages.join, messages.pages.pricing, messages.pages.rates, messages.pages.cases, messages.pages.templates, detail.templates])

  it('promises no second site', () => {
    expect(all).not.toMatch(severalSites)
  })

  it('claims no buyer-site feature that does not exist', () => {
    expect(all).not.toMatch(noSuchFeature)
  })

  it('states the real size of the lighting attribute dictionary', () => {
    expect(all).not.toMatch(/68[ -]?(field|项)/i)
    expect(messages.pages.cases.lightingTitle).toContain(String(attributes))
    expect(detail.templates.lighting.sampleCode).toContain(String(attributes))
  })

  it('says business verification cannot be submitted yet', () => {
    expect(messages.pages.pricing.cardThirdItem1).toMatch(notOpen)
    expect(messages.pages.rates.rule4Body).toMatch(notOpen)
  })
})
