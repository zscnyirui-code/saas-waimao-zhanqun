// BUYER-SITE-TEMPLATES-SLICE 锁定验收测试（TDD 先行）。
// 覆盖：三套行业主题预设（Warm Architectural 20:56 / Midnight Technical 20:2628 / Industrial Catalog 17:2 + BM/T01）、
// 390px 手机粘性底部询盘栏、RTL (ar) 逻辑属性、11 个买家端完整页面模板（B05/B06/B07/B08/B09/B11/B12/P01/P02+P05/P03/P04）、
// 三语与 RTL、XSS 转义安全、零第三方外链脚本、单页 CSS+JS <= 70KB 预算、prefers-reduced-motion 与无障碍地标。

import { describe, expect, it } from 'vitest'
import {
  auditBuyerTemplateHtml,
  BUYER_THEME_PRESETS,
  buildBuyerThemeCss,
  createStaticSiteRenderer,
  getBuyerThemePreset,
  listBuyerThemePresets,
  renderAntiFraudBankVerifyPage,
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

const BASE_SHELL = {
  locale: 'en' as const,
  themePreset: 'industrial-catalog' as const,
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  companyAddress: 'No. 88 Industrial Rd, Shenzhen, China',
  contactEmail: 'sales@lumenpro.example.com',
  basketCount: 3,
  includeStickyMobileBar: true,
  whatsappHref: 'https://wa.me/8613800000000',
  reportSiteHref: '/report-site',
}

describe('BUYER-SITE-TEMPLATES-SLICE · 三套主题预设与 390px/RTL CSS', () => {
  it('不破坏原有 6 套 BUILTIN_THEMES 主题 ID 与渲染器工厂签名', () => {
    const renderer = createStaticSiteRenderer()
    const ids = renderer.builtinThemes.map((t) => t.id)
    expect(ids).toEqual(['lighting-studio', 'lighting-architectural', 'lighting-industrial', 'appliance-minimal', 'appliance-warmhome', 'appliance-precision'])
  })

  it('导出 Figma 对齐的三套行业视觉主题预设（20:56 / 20:2628 / 17:2）', () => {
    const presets = listBuyerThemePresets()
    expect(presets.map((p) => p.id)).toEqual(['warm-architectural', 'midnight-technical', 'industrial-catalog'])

    const warm = getBuyerThemePreset('warm-architectural')
    expect(warm.figmaNodeId).toBe('20:56')
    expect(warm.colors.bg).toBe('#fffdfa')
    expect(warm.colors.surface).toBe('#f3eee5')
    expect(warm.colors.text).toBe('#29271f')
    expect(warm.colors.primary).toBe('#80552d')
    expect(warm.darkMode).toBe(false)

    const midnight = getBuyerThemePreset('midnight-technical')
    expect(midnight.figmaNodeId).toBe('20:2628')
    expect(midnight.colors.bg).toBe('#060d17')
    expect(midnight.colors.surface).toBe('#0a1321')
    expect(midnight.colors.text).toBe('#f1f5fc')
    expect(midnight.colors.primary).toBe('#75b6ff')
    expect(midnight.darkMode).toBe(true)

    const industrial = BUYER_THEME_PRESETS['industrial-catalog']
    expect(industrial.colors.bg).toBe('#ffffff')
    expect(industrial.colors.surface).toBe('#f8fafc')
    expect(industrial.colors.text).toBe('#0f172a')
    expect(industrial.colors.primary).toBe('#4f46e5')
    expect(industrial.colors.success).toBe('#059669')
  })

  it('CSS 包含 RTL 逻辑属性、@container、390px 粘性底部询盘栏、safe-area、44px 触控目标与 reduced-motion 降级且零外链', () => {
    for (const presetId of ['warm-architectural', 'midnight-technical', 'industrial-catalog'] as const) {
      const css = buildBuyerThemeCss(presetId, { includeStickyMobileBar: true })
      expect(css).toContain('margin-inline')
      expect(css).toContain('padding-inline')
      expect(css).toContain('inset-inline')
      expect(css).toContain('@container')
      expect(css).toContain('.bt-mobile-sticky-bar')
      expect(css).toContain('safe-area-inset-bottom')
      expect(css).toContain('44px')
      expect(css).toContain('prefers-reduced-motion: reduce')
      expect(css).not.toMatch(/https?:\/\//i)
      expect(css).not.toContain('100vw')
      expect(Buffer.byteLength(css, 'utf8')).toBeLessThan(35 * 1024)
    }
  })
})

describe('BUYER-SITE-TEMPLATES-SLICE · B05–B12 买家站点完整页面模板', () => {
  it('B05 多产品询盘车与图纸附件页（含 BX/M/basket 状态与 390px 粘性栏）', () => {
    const out = renderInquiryBasketPage({
      ...BASE_SHELL,
      locale: 'zh-CN',
      themePreset: 'warm-architectural',
      mode: 'basket',
      items: [
        { sku: 'HB-150W-PRO', name: '150W UFO High Bay', specSummary: '160 lm/W · ENEC · DALI-2', moq: 50, quantity: 200 },
        { sku: 'DL-12W-ARC', name: '12W Architectural Downlight', specSummary: '100 lm/W · UGR<19 · CE', moq: 100, quantity: 300 },
      ],
      attachments: [{ filename: 'warehouse-floorplan.pdf', sizeLabel: '4.2 MB', scanStatus: 'clean' }],
    })

    expect(out.pageId).toBe('B05_INQUIRY_BASKET')
    expect(out.dir).toBe('ltr')
    expect(out.html).toContain('HB-150W-PRO')
    expect(out.html).toContain('DL-12W-ARC')
    expect(out.html).toContain('warehouse-floorplan.pdf')
    expect(out.html).toContain('type="email"')
    expect(out.html).toContain('bt-mobile-sticky-bar')
    expect(out.html).toContain('data-basket-form')
    expect(out.thirdPartyScriptCount).toBe(0)

    const receiptOut = renderInquiryBasketPage({
      ...BASE_SHELL,
      locale: 'en',
      themePreset: 'industrial-catalog',
      mode: 'receipt',
      receiptCode: 'INQ-2026-0881',
      items: [{ sku: 'DL-12W-ARC', name: '12W Downlight', specSummary: 'CE · RoHS', moq: 50, quantity: 100 }],
    })
    expect(receiptOut.html).toContain('INQ-2026-0881')

    const audit = auditBuyerTemplateHtml(out.html)
    expect(audit.passed).toBe(true)
    expect(audit.thirdPartyScriptCount).toBe(0)
  })

  it('B06 产品三级分类筛选与静态搜索页（L1/L2/L3 + 认证筛选 + 静态检索脚本）', () => {
    const out = renderProductCatalogSearchPage({
      ...BASE_SHELL,
      themePreset: 'midnight-technical',
      initialQuery: '150W ENEC',
      certificationFilters: ['ENEC', 'CE', 'UL Listed'],
      categories: [
        {
          id: 'ind',
          name: 'Industrial Lighting',
          count: 24,
          children: [
            {
              id: 'high-bay',
              name: 'High Bay',
              count: 14,
              children: [
                { id: 'ufo', name: 'UFO High Bay', count: 8 },
                { id: 'linear', name: 'Linear High Bay', count: 6 },
              ],
            },
          ],
        },
      ],
      products: [
        {
          id: 'p1',
          sku: 'HB-150W',
          name: '150W ENEC UFO High Bay',
          categoryPath: ['Industrial Lighting', 'High Bay', 'UFO High Bay'],
          powerLabel: '150W',
          certifications: ['ENEC', 'CE'],
          moqLabel: 'MOQ 50 pcs',
          tieredPricingConfirmed: true,
          detailHref: '/products/hb-150w',
        },
      ],
    })

    expect(out.pageId).toBe('B06_CATALOG_SEARCH')
    expect(out.html).toContain('Industrial Lighting')
    expect(out.html).toContain('UFO High Bay')
    expect(out.html).toContain('150W ENEC UFO High Bay')
    expect(out.html).toContain('data-catalog-search')
    expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
  })

  it('B07 工厂实力与核验认证页（事实指标 + 证书到期撤下与 UL 合规说明）', () => {
    const out = renderFactoryCapabilitiesPage({
      ...BASE_SHELL,
      confirmedMetrics: [
        { label: 'Factory Area', value: '18,000 m²', detail: 'Shenzhen & Johor dual plants', factRefId: 'fact-area-01' },
        { label: 'SMT Lines', value: '6 SMT Lines', detail: 'Automated high-speed placement', factRefId: 'fact-smt-02' },
      ],
      qcStages: [
        { title: '100% Burn-in Aging', description: '4-hour full-load aging before shipment' },
        { title: 'Integrating Sphere Test', description: 'Photometric & CRI verification per batch' },
      ],
      certifications: [
        {
          name: 'ENEC Mark',
          certificateNo: 'ENEC-04921',
          issuer: 'TUV Rheinland',
          validUntil: '2027-01-31',
          scopeNote: 'Whole luminaire certified',
          downloadHref: '/downloads/enec-04921.pdf',
        },
      ],
    })

    expect(out.pageId).toBe('B07_FACTORY_CAPABILITIES')
    expect(out.html).toContain('18,000 m²')
    expect(out.html).toContain('ENEC-04921')
    expect(out.html).toContain('TUV Rheinland')
    expect(out.html).toContain('2027-01-31')
    expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
  })

  it('B08 OEM/ODM 工程方案页（灯饰/小家电定制流程与专属表单）', () => {
    const out = renderOemOdmEngineeringPage({
      ...BASE_SHELL,
      industry: 'small_appliance',
      processSteps: [
        { stepNumber: 1, title: 'Industrial & Thermal Design', details: 'CAD enclosure, airflow simulation and food-grade material selection' },
        { stepNumber: 2, title: 'Regional Electrical Compliance', details: 'EU / US / UK / AU plugs and CB / ETL certification support' },
        { stepNumber: 3, title: 'Private Label & Packaging', details: 'MOQ 300 pcs laser logo & retail giftbox printing' },
      ],
    })

    expect(out.pageId).toBe('B08_OEM_ODM')
    expect(out.html).toContain('Industrial &amp; Thermal Design')
    expect(out.html).toContain('<form')
    expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
  })

  it('B09 技术下载中心与 FAQ 页（IES/PDF 下载与 FAQPage JSON-LD 结构化数据）', () => {
    const out = renderTechnicalDownloadsFaqPage({
      ...BASE_SHELL,
      downloads: [
        { id: 'd1', title: 'HB-150W Photometric File', format: 'IES', sizeLabel: '340 KB', category: 'Photometry', href: '/files/hb-150w.ies' },
        { id: 'd2', title: 'DL-12 Installation Manual', format: 'PDF', sizeLabel: '2.1 MB', category: 'Manual', href: '/files/dl-12.pdf' },
      ],
      faqs: [
        { question: 'What is your standard MOQ?', answer: 'Trial orders start at 50 pcs with 5-day sample lead time.' },
        { question: 'Do you support DALI-2 dimming?', answer: 'Yes, IEC 62386 compliant DALI-2 drivers are available.' },
      ],
    })

    expect(out.pageId).toBe('B09_DOWNLOADS_FAQ')
    expect(out.html).toContain('application/ld+json')
    expect(out.html).toContain('"@type":"FAQPage"')
    expect(out.html).toContain('<details')
    expect(out.html).toContain('data-track-download="d1"')
    expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
  })

  it('B11 隐私、AI 子处理方披露、Cookie 偏好与 DSAR 表单页', () => {
    const out = renderPrivacyCookieDsarPage({
      ...BASE_SHELL,
      controllerName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
      processorName: 'Trade Platform',
      subProcessors: [
        { name: 'Anthropic Claude', purpose: 'Multilingual inquiry assistance', region: 'US', retentionPolicy: 'Zero-training retention' },
        { name: 'Google Gemini', purpose: 'Product catalog localization', region: 'US / EU', retentionPolicy: 'Zero-training retention' },
      ],
    })

    expect(out.pageId).toBe('B11_PRIVACY_DSAR')
    expect(out.html).toContain('Anthropic Claude')
    expect(out.html).toContain('Zero-training retention')
    expect(out.html).toContain('data-dsar-form')
    expect(out.html).toContain('data-cookie-preference')
    expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
  })

  it('B12 404 与违规冻结中性停用双态页（均输出 noindex 且停用态保持中性措辞）', () => {
    const notFound = renderNotFoundOrSuspendedPage({
      ...BASE_SHELL,
      variant: 'not_found',
      requestedPath: '/products/discontinued-999',
    })
    expect(notFound.pageId).toBe('B12_NOT_FOUND_OR_SUSPENDED')
    expect(notFound.html).toContain('404')
    expect(notFound.html).toContain('noindex, nofollow')
    expect(notFound.html).toContain('/products/discontinued-999')
    expect(auditBuyerTemplateHtml(notFound.html).passed).toBe(true)

    const suspended = renderNotFoundOrSuspendedPage({
      ...BASE_SHELL,
      variant: 'suspended',
    })
    expect(suspended.html).toContain('noindex, nofollow')
    expect(suspended.html).not.toMatch(/fraud|scam|illegal|violation|违规|欺诈/i)
    expect(auditBuyerTemplateHtml(suspended.html).passed).toBe(true)
  })
})

describe('BUYER-SITE-TEMPLATES-SLICE · P01–P05 报价单与买家支付闭环模板', () => {
  it('P01 买家在线报价单 & 形式发票 PI 签名页', () => {
    const out = renderBuyerQuotePiPage({
      ...BASE_SHELL,
      quoteNo: 'PI-2026-0042',
      versionLabel: 'v2',
      buyerCompany: 'Nordlicht Industrietechnik GmbH',
      trustBadgeLabel: 'T2 Verified Manufacturer',
      incoterms: 'FOB Shenzhen',
      currency: 'USD',
      validUntil: '2026-12-31',
      lineItems: [{ sku: 'HB-150W', description: '150W UFO High Bay · ENEC · 5000K', quantity: 200, unitPrice: 'USD 75.00', lineTotal: 'USD 15,000.00' }],
      grandTotal: 'USD 15,000.00',
      milestones: [
        { index: 1, totalMilestones: 2, title: '30% Production Deposit', percentage: 30, amount: 'USD 4,500.00', status: 'due' },
        { index: 2, totalMilestones: 2, title: '70% Balance Before Shipment', percentage: 70, amount: 'USD 10,500.00', status: 'upcoming' },
      ],
      checkoutHref: '/pay/pi-2026-0042/m1',
      pdfHref: '/quotes/pi-2026-0042.pdf',
      revisionActionHref: '/quotes/pi-2026-0042/revision',
    })

    expect(out.pageId).toBe('P01_QUOTE_PI')
    expect(out.html).toContain('PI-2026-0042')
    expect(out.html).toContain('Nordlicht Industrietechnik GmbH')
    expect(out.html).toContain('USD 15,000.00')
    expect(out.html).toContain('USD 4,500.00')
    expect(out.html).toContain('/pay/pi-2026-0042/m1')
    expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
  })

  it('P02 / P05 里程碑收款结账与水单上传页（PCI-DSS 零卡号经手 + 银行水单上传 + 移动 44px 触控）', () => {
    const out = renderMilestoneCheckoutPage({
      ...BASE_SHELL,
      locale: 'zh-CN',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      milestoneLabel: '里程碑 1 / 2 · 30% 生产定金',
      amountDisplay: 'USD 4,500.00',
      remainingValidityLabel: '47:52:10',
      trustBadgeLabel: 'T2 核验卖家 · 零卡号经手',
      bankWire: {
        bankName: 'Citibank N.A. Hong Kong Branch',
        swiftCode: 'CITIHKHX',
        maskedAccount: '6218 **** **** 8821',
        tailDigits: '8821',
        remittanceRef: 'REF-PI20260042',
      },
      verifyAccountHref: '/verify/pi-2026-0042',
      wireSlipUploadAction: '/api/pay/slip',
    })

    expect(out.pageId).toBe('P02_MILESTONE_CHECKOUT')
    expect(out.html).toContain('PCI-DSS')
    expect(out.html).toContain('Airwallex')
    expect(out.html).toContain('PayPal')
    expect(out.html).toContain('CITIHKHX')
    expect(out.html).toContain('REF-PI20260042')
    expect(out.html).toContain('type="file"')
    expect(out.html).not.toContain('autocomplete="cc-number"')
    expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
  })

  it('P03 防诈骗扫码核验页（锁定账号尾号 + 2FA+24h 冷静期警示 + 举报入口）', () => {
    const out = renderAntiFraudBankVerifyPage({
      ...BASE_SHELL,
      locale: 'zh-CN',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      depositAmount: 'USD 4,500.00',
      bankName: 'Citibank N.A. Hong Kong',
      swiftCode: 'CITIHKHX',
      maskedAccount: '6218 **** **** 8821',
      tailDigits: '8821',
      lastLockedLabel: '128 天前锁定（无近期异常变更）',
      returnToCheckoutHref: '/pay/pi-2026-0042',
      reportMismatchHref: '/report-bank-mismatch',
    })

    expect(out.pageId).toBe('P03_ANTIFRAUD_BANK_VERIFY')
    expect(out.html).toContain('6218 **** **** 8821')
    expect(out.html).toContain('8821')
    expect(out.html).toContain('role="alert"')
    expect(out.html).toContain('2FA')
    expect(out.html).toContain('/report-bank-mismatch')
    expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
  })

  it('P04 支付结果三态收据页（paid / pending_verification / expired_or_failed 双重文字+颜色标识）', () => {
    const paid = renderPaymentOutcomeReceiptPage({
      ...BASE_SHELL,
      outcome: 'paid',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      amountDisplay: 'USD 4,500.00',
      transactionId: 'AWX-99201842',
      fulfillmentSteps: [
        { label: 'Deposit Paid', state: 'done' },
        { label: 'In Production', state: 'active' },
        { label: 'Balance & Shipment', state: 'pending' },
      ],
      receiptPdfHref: '/receipts/awx-99201842.pdf',
    })
    expect(paid.html).toContain('AWX-99201842')
    expect(paid.html).toContain('data-outcome="paid"')
    expect(auditBuyerTemplateHtml(paid.html).passed).toBe(true)

    const pending = renderPaymentOutcomeReceiptPage({
      ...BASE_SHELL,
      outcome: 'pending_verification',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      amountDisplay: 'USD 4,500.00',
      uploadedSlipFilename: 'citibank-slip.pdf',
      remittanceRef: 'REF-PI20260042',
      reuploadSlipHref: '/pay/pi-2026-0042/slip',
    })
    expect(pending.html).toContain('citibank-slip.pdf')
    expect(pending.html).toContain('data-outcome="pending_verification"')
    expect(auditBuyerTemplateHtml(pending.html).passed).toBe(true)

    const expired = renderPaymentOutcomeReceiptPage({
      ...BASE_SHELL,
      outcome: 'expired_or_failed',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v1',
      amountDisplay: 'USD 4,500.00',
      latestPiHref: '/quotes/pi-2026-0042-v2',
      contactSalesHref: '/contact',
    })
    expect(expired.html).toContain('/quotes/pi-2026-0042-v2')
    expect(expired.html).toContain('data-outcome="expired_or_failed"')
    expect(auditBuyerTemplateHtml(expired.html).passed).toBe(true)
  })
})

describe('BUYER-SITE-TEMPLATES-SLICE · 三语/RTL 与 XSS 安全及预算守卫', () => {
  it('阿拉伯语 (ar) 全部输出 dir="rtl" 与 lang="ar"，且三语 (en/zh-CN/zh-TW/ar) 均可无报错渲染', () => {
    for (const locale of ['en', 'zh-CN', 'zh-TW', 'ar'] as const) {
      const out = renderInquiryBasketPage({
        ...BASE_SHELL,
        locale,
        themePreset: 'warm-architectural',
        items: [{ sku: 'DL-12', name: 'DL-12 LED Downlight', specSummary: '12W · CE', moq: 50, quantity: 100 }],
      })
      expect(out.locale).toBe(locale)
      expect(out.dir).toBe(locale === 'ar' ? 'rtl' : 'ltr')
      expect(out.html).toContain(`<html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}"`)
      expect(auditBuyerTemplateHtml(out.html).passed).toBe(true)
    }
  })

  it('严格 XSS 转义：恶意脚本、属性闭合、javascript: 链接与 JSON-LD </script> 闭合注入均被中和', () => {
    const xssPayload = '"><script>alert("xss")</script><img src=x onerror=alert(1)>'
    const jsonLdBreakout = 'Safe? </script><script>alert("ld")</script>'

    const basket = renderInquiryBasketPage({
      ...BASE_SHELL,
      brandName: xssPayload,
      whatsappHref: 'javascript:alert(1)',
      items: [{ sku: xssPayload, name: xssPayload, specSummary: xssPayload, moq: 10, quantity: 20 }],
    })
    expect(basket.html).not.toContain('<script>alert(')
    expect(basket.html).not.toContain('onerror=alert(1)')
    expect(basket.html).not.toContain('javascript:alert')
    expect(basket.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')

    const faq = renderTechnicalDownloadsFaqPage({
      ...BASE_SHELL,
      downloads: [{ id: 'x1', title: xssPayload, format: 'PDF', sizeLabel: '1 MB', category: 'Spec', href: 'javascript:evil()' }],
      faqs: [{ question: jsonLdBreakout, answer: xssPayload }],
    })
    expect(faq.html).not.toContain('</script><script>alert')
    expect(faq.html).not.toContain('javascript:evil')
    expect(auditBuyerTemplateHtml(faq.html).passed).toBe(true)
  })
})
