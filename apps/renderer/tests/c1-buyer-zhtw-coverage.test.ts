// P1-7 (C1-BUYER-ZHTW-COVERAGE) 独立验收测试（TDD 先行，J2-03 锁定）。
// 覆盖：买家站三步询盘流（buyer-inquiry-flow.ts）、三套行业主题预设（buyer-site-themes.ts）
// 与 11 套买家端页面模板（buyer-pages-templates.ts）在 zh-TW 语言下的完整繁体中文文案覆盖，
// 确保无简体残留、无缺键回退、无硬编码英文标签泄露，且通过既有的安全与性能预算守卫。

import { describe, expect, it } from 'vitest'
import {
  auditBuyerTemplateHtml,
  buildBuyerThemeCss,
  listBuyerThemePresets,
  renderAntiFraudBankVerifyPage,
  renderBuyerInquiryFlowMainHtml,
  renderBuyerQuotePiPage,
  renderFactoryCapabilitiesPage,
  renderInquiryBasketPage,
  renderMilestoneCheckoutPage,
  renderNotFoundOrSuspendedPage,
  renderOemOdmEngineeringPage,
  renderPaymentOutcomeReceiptPage,
  renderPrivacyCookieDsarPage,
  renderProductCatalogSearchPage,
  renderTechnicalDownloadsFaqPage,
} from '../src/index.ts'

const ZH_TW_SHELL = {
  locale: 'zh-TW' as const,
  themePreset: 'warm-architectural' as const,
  brandName: '明光光電',
  legalEntityName: '明光光電有限公司',
  companyAddress: '台灣台北市內湖區瑞光路 88 號',
  contactEmail: 'sales@lumenpro.example.com',
  basketCount: 2,
  includeStickyMobileBar: true,
  whatsappHref: 'https://wa.me/886912345678',
  reportSiteHref: '/report-site',
}

// 剥离 <style>、<script> 与语言切换器（语言切换器合法包含指向简体版的「简体」标签）后的可见正文
function stripNonCopyMarkup(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

// 常见简体中文特有词（在规范繁体文案中不应出现）
const SIMPLIFIED_RESIDUE_TOKENS = [
  '询盘',
  '联系人',
  '商务邮箱',
  '企业邮箱',
  '选填',
  '网络异常',
  '请先填写',
  '勾选',
  '回执编号',
  '联系信息',
  '采购需求',
  '停止汇款',
  '卖家',
  '银行账号',
  '冷静期',
  '同步至此页',
  '改绑',
  '隐私政策',
  'Cookie 设置',
  '举报此网站',
  '产品目录',
  '阶梯价',
  '检测报告',
  '下载资料',
  '返回首页',
  '报价单',
  '形式发票',
  '结账',
  '验证码',
  '邮件或聊天',
] as const

describe('P1-7 · 买家三步询盘流 zh-TW 繁体覆盖 (buyer-inquiry-flow.ts)', () => {
  it('zh-TW 输出规范繁体文案，不回退到 zh-CN 简体，且不伪造发信承诺', () => {
    const tw = renderBuyerInquiryFlowMainHtml({ locale: 'zh-TW', homeHref: '/zh-TW/' })
    const cn = renderBuyerInquiryFlowMainHtml({ locale: 'zh-CN', homeHref: '/zh-CN/' })

    expect(tw.title).not.toBe(cn.title)
    expect(tw.description).not.toBe(cn.description)
    expect(tw.mainHtml).toContain('data-locale="zh-TW"')

    for (const expected of [
      '檢查詢價',
      '核對詢價',
      '詢價已送出',
      '聯絡人姓名',
      '商務信箱',
      '公司名稱（選填）',
      '國家 / 地區（選填）',
      '採購與專案需求',
      '返回修改',
      '送出詢價',
      '回執編號',
      '返回首頁',
      '正在送出詢價…',
      '請先填寫所有必填欄位並勾選同意項目。',
      '詢價送出失敗，請檢查填寫內容後重試。',
      '網路異常，詢價未能送出，請重試。',
    ]) {
      expect(tw.mainHtml, `missing zh-TW copy: ${expected}`).toContain(expected)
    }

    const combined = `${tw.title}\n${tw.description}\n${tw.mainHtml}`
    for (const bad of SIMPLIFIED_RESIDUE_TOKENS) {
      expect(combined, `unexpected Simplified Chinese residue in inquiry flow: ${bad}`).not.toContain(bad)
    }
    expect(combined).not.toContain('確認郵件已寄到')
    expect(combined).not.toContain('确认邮件已发到')
  })
})

describe('P1-7 · 三套买家主题预设 zh-TW 名称与字体栈 (buyer-site-themes.ts)', () => {
  it('全部主题预设都有规范繁体名称且字体栈包含 Noto Sans TC，CSS 保持零外链', () => {
    const presets = listBuyerThemePresets()
    expect(presets.map((p) => p.name['zh-TW'])).toEqual(['暖韻建築光影', '暗夜精密工程', '工業目錄標準'])

    for (const preset of presets) {
      expect(preset.name['zh-TW']).not.toMatch(/[韵筑业录标准]/)
      expect(preset.font.body).toContain('Noto Sans TC')

      const css = buildBuyerThemeCss(preset.id, { includeStickyMobileBar: true })
      expect(css).toContain('Noto Sans TC')
      expect(css).not.toMatch(/https?:\/\//i)
    }
  })
})

describe('P1-7 · 买家站 11 套页面模板 zh-TW 完整繁体覆盖 (buyer-pages-templates.ts)', () => {
  it('全部 11 套模板在 zh-TW 下输出规范繁体、零简体残留、零英文硬编码表头/字段回退且通过安全与预算审计', () => {
    const basket = renderInquiryBasketPage({
      ...ZH_TW_SHELL,
      mode: 'basket',
      items: [{ sku: 'HB-150W', name: '150W 工業工礦燈', specSummary: '160 lm/W · ENEC', moq: 50, quantity: 100 }],
      attachments: [{ filename: 'layout.pdf', sizeLabel: '2.4 MB', scanStatus: 'clean' }],
    })
    expect(basket.html).toContain('多產品詢價車與圖紙附件提交')
    expect(basket.html).toContain('數量 (pcs)')
    expect(basket.html).not.toContain('>Qty (')
    expect(basket.html).toContain('data-msg-invalid=')
    expect(basket.html).not.toContain("s.textContent='Invalid email'")

    const catalog = renderProductCatalogSearchPage({
      ...ZH_TW_SHELL,
      categories: [{ id: 'c1', name: '工業照明', count: 12 }],
      certificationFilters: ['ENEC', 'CE'],
      products: [
        {
          id: 'p1',
          sku: 'HB-150W',
          name: '150W 工業工礦燈',
          categoryPath: ['工業照明'],
          powerLabel: '150W',
          certifications: ['ENEC'],
          moqLabel: '起訂量 50 件',
          tieredPricingConfirmed: true,
          detailHref: '/zh-TW/products/hb-150w',
        },
      ],
    })
    expect(catalog.html).toContain('產品三級分類篩選與靜態搜尋')
    expect(catalog.html).toContain('1 項產品')
    expect(catalog.html).not.toContain('>1 items<')

    const factory = renderFactoryCapabilitiesPage({
      ...ZH_TW_SHELL,
      confirmedMetrics: [{ label: '廠房面積', value: '18,000 m²', detail: '自動化產線' }],
      qcStages: [{ title: '100% 老化測試', description: '出廠前 4 小時滿載老化' }],
      certifications: [
        {
          name: 'ENEC',
          certificateNo: 'ENEC-04921',
          issuer: 'TUV',
          validUntil: '2027-01-31',
          scopeNote: '整燈認證',
          downloadHref: '/downloads/enec.pdf',
        },
      ],
    })
    expect(factory.html).toContain('工廠實力、產線檢測與核驗認證')
    expect(factory.html).toContain('<th>認證名稱</th>')
    expect(factory.html).toContain('<th>證書編號</th>')
    expect(factory.html).toContain('<th>發證機構</th>')
    expect(factory.html).toContain('<th>有效期限</th>')
    expect(factory.html).toContain('<th>檢測報告</th>')
    expect(factory.html).not.toContain('<th>Certification</th>')

    const oemLighting = renderOemOdmEngineeringPage({
      ...ZH_TW_SHELL,
      industry: 'lighting',
      processSteps: [{ stepNumber: 1, title: '光學與結構設計', details: '客製配光與散熱評估' }],
    })
    expect(oemLighting.html).toContain('OEM / ODM 客製工程方案')
    expect(oemLighting.html).toContain('步驟 1')
    expect(oemLighting.html).not.toContain('>Step 1<')
    expect(oemLighting.html).not.toContain('Beam Angle / Optics &amp; CCT')
    expect(oemLighting.html).toContain('光束角')
    expect(oemLighting.html).toContain('目標市場認證')

    const oemAppliance = renderOemOdmEngineeringPage({
      ...ZH_TW_SHELL,
      industry: 'small_appliance',
      processSteps: [{ stepNumber: 1, title: '結構與溫控設計', details: '客製外殼與安規評估' }],
    })
    expect(oemAppliance.html).not.toContain('Voltage, Frequency &amp; Regional Plug')
    expect(oemAppliance.html).toContain('電壓')
    expect(oemAppliance.html).toContain('目標合規標準')

    const downloads = renderTechnicalDownloadsFaqPage({
      ...ZH_TW_SHELL,
      downloads: [{ id: 'd1', title: 'HB-150W 配光檔', format: 'IES', sizeLabel: '340 KB', category: '配光資料', href: '/files/hb.ies' }],
      faqs: [{ question: '標準起訂量是多少？', answer: '試單 50 件起。' }],
    })
    expect(downloads.html).toContain('技術下載中心與常見問題')
    expect(downloads.html).toContain('下載資料')

    const privacy = renderPrivacyCookieDsarPage({
      ...ZH_TW_SHELL,
      controllerName: '明光光電有限公司',
      processorName: '平台服務商',
      subProcessors: [{ name: 'Google Gemini', purpose: '多語系商品本地化', region: 'US / EU', retentionPolicy: '零訓練留存' }],
    })
    expect(privacy.html).toContain('隱私權政策、AI 透明度揭露與資料權利 (DSAR)')
    expect(privacy.html).toContain('<th>服務商</th>')
    expect(privacy.html).toContain('<th>用途</th>')
    expect(privacy.html).toContain('<th>資料駐留地</th>')
    expect(privacy.html).toContain('<th>保存政策</th>')
    expect(privacy.html).not.toContain('<th>Provider</th>')
    expect(privacy.html).toContain('data-msg-allow=')
    expect(privacy.html).toContain('data-msg-decline=')

    const notFound = renderNotFoundOrSuspendedPage({
      ...ZH_TW_SHELL,
      variant: 'not_found',
      requestedPath: '/zh-TW/missing',
    })
    expect(notFound.html).toContain('404 · 找不到頁面')
    expect(notFound.html).toContain('返回首頁')

    const suspended = renderNotFoundOrSuspendedPage({
      ...ZH_TW_SHELL,
      variant: 'suspended',
    })
    expect(suspended.html).toContain('此網站目前暫時無法存取')

    const quote = renderBuyerQuotePiPage({
      ...ZH_TW_SHELL,
      quoteNo: 'PI-2026-0042',
      versionLabel: 'v2',
      buyerCompany: '台北照明工程行',
      trustBadgeLabel: 'T2 核驗製造商',
      incoterms: 'FOB',
      currency: 'USD',
      validUntil: '2026-12-31',
      lineItems: [{ sku: 'HB-150W', description: '150W 工業工礦燈', quantity: 200, unitPrice: 'USD 75.00', lineTotal: 'USD 15,000.00' }],
      grandTotal: 'USD 15,000.00',
      milestones: [{ index: 1, totalMilestones: 2, title: '30% 生產訂金', percentage: 30, amount: 'USD 4,500.00', status: 'due' }],
    })
    expect(quote.html).toContain('線上報價單與形式發票 (PI)')
    expect(quote.html).toContain('里程碑 1 / 2')
    expect(quote.html).toContain('有效期至 2026-12-31')
    expect(quote.html).toContain('<th>項目說明</th>')
    expect(quote.html).toContain('<th>數量</th>')
    expect(quote.html).toContain('<th>單價</th>')
    expect(quote.html).toContain('<th>小計</th>')
    expect(quote.html).toContain('總計 (USD)')
    expect(quote.html).not.toContain('<th>Description</th>')
    expect(quote.html).not.toContain('Valid until ')

    const checkout = renderMilestoneCheckoutPage({
      ...ZH_TW_SHELL,
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      milestoneLabel: '里程碑 1 / 2 · 30% 訂金',
      amountDisplay: 'USD 4,500.00',
      remainingValidityLabel: '47:52:10',
      trustBadgeLabel: 'T2 核驗賣家',
      bankWire: {
        bankName: '花旗銀行香港分行',
        swiftCode: 'CITIHKHX',
        maskedAccount: '6218 **** **** 8821',
        tailDigits: '8821',
        remittanceRef: 'REF-PI20260042',
      },
      verifyAccountHref: '/zh-TW/verify',
    })
    expect(checkout.html).toContain('安全里程碑收款結帳')
    expect(checkout.html).toContain('<dt>收款主體</dt>')
    expect(checkout.html).toContain('<dt>收款銀行</dt>')
    expect(checkout.html).toContain('<dt>匯款附言</dt>')
    expect(checkout.html).not.toContain('<dt>Beneficiary</dt>')
    expect(checkout.html).not.toContain('<dt>Remittance Ref</dt>')

    const verify = renderAntiFraudBankVerifyPage({
      ...ZH_TW_SHELL,
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      depositAmount: 'USD 4,500.00',
      bankName: '花旗銀行香港分行',
      swiftCode: 'CITIHKHX',
      maskedAccount: '6218 **** **** 8821',
      tailDigits: '8821',
      lastLockedLabel: '128 天前鎖定',
      returnToCheckoutHref: '/zh-TW/pay',
      reportMismatchHref: '/zh-TW/report',
    })
    expect(verify.html).toContain('收款帳戶防篡改核驗')
    expect(verify.html).toContain('請立即停止匯款')
    expect(verify.html).toContain('24 小時冷靜期')
    expect(verify.html).toContain('<dt>已核驗主體</dt>')
    expect(verify.html).toContain('<dt>鎖定帳號</dt>')
    expect(verify.html).toContain('<dt>最近變更</dt>')
    expect(verify.html).not.toContain('请立即停止汇款')
    expect(verify.html).not.toContain('<dt>Verified Entity</dt>')

    const outcomePaid = renderPaymentOutcomeReceiptPage({
      ...ZH_TW_SHELL,
      outcome: 'paid',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      amountDisplay: 'USD 4,500.00',
      transactionId: 'AWX-99201842',
      fulfillmentSteps: [{ label: '訂金已入帳', state: 'done' }],
    })
    expect(outcomePaid.html).toContain('線上託管支付已入帳')
    expect(outcomePaid.html).toContain('交易編號')
    expect(outcomePaid.html).not.toContain('Transaction ID:')

    const outcomePending = renderPaymentOutcomeReceiptPage({
      ...ZH_TW_SHELL,
      outcome: 'pending_verification',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      amountDisplay: 'USD 4,500.00',
      uploadedSlipFilename: 'slip.pdf',
      remittanceRef: 'REF-PI20260042',
    })
    expect(outcomePending.html).toContain('<dt>已上傳水單</dt>')
    expect(outcomePending.html).toContain('<dt>匯款附言</dt>')
    expect(outcomePending.html).not.toContain('<dt>Uploaded Slip</dt>')

    const outcomeExpired = renderPaymentOutcomeReceiptPage({
      ...ZH_TW_SHELL,
      outcome: 'expired_or_failed',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v1',
      amountDisplay: 'USD 4,500.00',
    })
    expect(outcomeExpired.html).toContain('收款連結已過期或隨報價修訂作廢')

    const allArtifacts = [
      basket,
      catalog,
      factory,
      oemLighting,
      oemAppliance,
      downloads,
      privacy,
      notFound,
      suspended,
      quote,
      checkout,
      verify,
      outcomePaid,
      outcomePending,
      outcomeExpired,
    ]

    for (const artifact of allArtifacts) {
      expect(artifact.locale).toBe('zh-TW')
      expect(artifact.dir).toBe('ltr')
      expect(artifact.html).toContain('<html lang="zh-TW" dir="ltr"')
      expect(auditBuyerTemplateHtml(artifact.html).passed, `${artifact.pageId} audit failed`).toBe(true)

      const visible = stripNonCopyMarkup(artifact.html)
      for (const bad of SIMPLIFIED_RESIDUE_TOKENS) {
        expect(visible, `${artifact.pageId} contains Simplified Chinese residue: ${bad}`).not.toContain(bad)
      }
    }
  })
})
