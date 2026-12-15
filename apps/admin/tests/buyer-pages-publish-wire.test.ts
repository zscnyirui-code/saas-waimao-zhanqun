import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { describe, expect, it } from 'vitest'
import { buildMerchantBuyerPagesInput } from '../src/server/merchant-site-compile'

const ADMIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('BUYER-PAGES-PUBLISH-WIRE · 商户发布链路接入 buyerPages 模板编译', () => {
  it('buildMerchantBuyerPagesInput 基于真实租户与上架商品组装买家页输入，且不编造假证书或未确认指标', () => {
    const input = buildMerchantBuyerPagesInput({
      brandName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
      legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
      contactEmail: 'export@lumenpro.example',
      industryPack: 'lighting',
      products: [
        {
          id: 'prod-1',
          sku: 'LP-HB-150W',
          name: '150W Industrial High Bay LED',
          detailHref: '/products/lp-hb-150w',
        },
      ],
    })

    expect(input.brandName).toBe('Shenzhen LumenPro Optoelectronics Co., Ltd.')
    expect(input.contactEmail).toBe('export@lumenpro.example')
    expect(input.catalog?.products).toHaveLength(1)
    expect(input.catalog?.products[0]?.sku).toBe('LP-HB-150W')
    expect(input.catalog?.products[0]?.certifications).toEqual([])
    expect(input.factory?.confirmedMetrics).toEqual([])
    expect(input.factory?.certifications).toEqual([])
    expect(input.oemOdm?.industry).toBe('lighting')
    expect(input.oemOdm?.formAction).toBe('/_api/inquiry')
    expect(input.downloadsFaq?.downloads).toEqual([])
    expect(input.privacyCenter?.controllerName).toBe('Shenzhen LumenPro Optoelectronics Co., Ltd.')
    expect(input.privacyCenter?.dsarFormAction).toBe('/_api/dsar')
    expect(input.privacyCenter?.cookieConsentDefault).toBe('essential_only')
  })

  it('small_appliance 行业包正确映射至 oemOdm.industry = small_appliance', () => {
    const input = buildMerchantBuyerPagesInput({
      brandName: 'Ningbo AeroHome Appliances Ltd.',
      legalEntityName: 'Ningbo AeroHome Appliances Ltd.',
      contactEmail: 'export@aerohome.example',
      industryPack: 'small_appliance',
      products: [],
    })
    expect(input.oemOdm?.industry).toBe('small_appliance')
    expect(input.catalog?.products).toEqual([])
  })

  it('将 buildMerchantBuyerPagesInput 传入 compileStaticSiteRelease 后生成完整买家功能页与多语言路由', () => {
    const renderer = createStaticSiteRenderer()
    const base = buildDemoCompileInput()
    const buyerPages = buildMerchantBuyerPagesInput({
      brandName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
      legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
      contactEmail: 'export@lumenpro.example',
      industryPack: 'lighting',
      products: [
        {
          id: 'prod-1',
          sku: 'LP-HB-150W',
          name: '150W Industrial High Bay LED',
          detailHref: '/products/lp-hb-150w',
        },
      ],
    })

    const artifact = renderer.compileStaticSiteRelease({
      ...base,
      buyerPages,
    })

    const expectedRoutes = [
      'products/index.html',
      'factory/index.html',
      'oem-odm/index.html',
      'downloads/index.html',
      'privacy-center/index.html',
      'inquiry-basket/index.html',
      'zh-CN/products/index.html',
      'zh-CN/factory/index.html',
      'zh-CN/oem-odm/index.html',
      'zh-CN/downloads/index.html',
      'zh-CN/privacy-center/index.html',
    ]
    for (const filePath of expectedRoutes) {
      const file = artifact.files[filePath]
      expect(file, `应生成静态买家页 ${filePath}`).toBeTruthy()
      expect(file?.content).toContain('<html')
      // 买家模板外置脚本，不得残留未外置的内联可执行脚本
      expect(file?.content).not.toMatch(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>[\s\S]+?<\/script>/i)
    }
  })

  it('compileAndCutoverStorefrontRelease 明确向 compileStaticSiteRelease 透传 assembled.buyerPages', () => {
    const src = readFileSync(path.join(ADMIN_ROOT, 'src/server/merchant-site-compile.ts'), 'utf8')
    expect(src).toMatch(/buyerPages:\s*assembled\.buyerPages/)
  })
})
