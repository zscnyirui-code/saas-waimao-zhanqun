// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// QUOTE-PAY-AC-OUTCOME-STATES (UI-PAY-03 / P1) 独立验收锁定测试（J2-03 TDD 测试先行）。
// 覆盖：
// 1. 7 种买家支付结果与链接失效状态（processing / failed / paid / receipt / link_expired / link_disabled / link_used）
//    各自的专属 H1、唯一主操作按钮（[data-primary-action]）、<meta name="robots" content="noindex, nofollow"> 与 auditBuyerTemplateHtml 0 违规；
// 2. processing 处理中无障碍轮询提示：必须包含 role="status" + aria-live="polite"，明确提示“正在向支付机构确认结果”，
//    严禁任何自动跳转（零 meta refresh、零自动 window.location / setTimeout / setInterval 重定向），并提供手动刷新/查看状态按钮；
// 3. failed 失败重试态（清晰失败原因摘要、堆栈与银行卡号敏感信息自动脱敏、安全重试支付入口）与 paid 已支付确认态（确认标识、交易参考号与金额摘要）；
// 4. receipt 正式电子收款回执态：展示正式收款回执编号、收付款主体、交易参考号、平台防篡改核验二维码占位/编号及下载正式收据 PDF 链接；
// 5. link_expired / link_disabled / link_used 三种失效态隐私与防重复付款红线：
//    统一中性引导“联系销售重新发链接”，HTML 全文严禁出现任何金额或 SKU，且严禁出现任何付款按钮或付款提交表单；
// 6. en / zh-CN / zh-TW 三语对称（兼容 ar RTL 兜底，zh-TW 零简体残留）、桌面 1280 / 手机 390 响应式与 >=44px 触控目标、
//    Tokens v2 零硬编码十六进制色值，以及既有 renderPaymentOutcomeReceiptPage 三态默认调用 100% 向后兼容。

import { describe, expect, it } from 'vitest'
import {
  auditBuyerTemplateHtml,
  BUYER_OUTCOME_AC_STATES,
  BUYER_OUTCOME_INVALIDATED_STATES,
  type BuyerOutcomeAcPageInput,
  type BuyerOutcomeAcState,
  renderBuyerOutcomeAcPage,
  renderPaymentOutcomeReceiptPage,
  sanitizePaymentFailureReason,
} from '../src/index.ts'

const BASE_OUTCOME_FIXTURE: BuyerOutcomeAcPageInput = {
  locale: 'en',
  themePreset: 'industrial-catalog',
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  companyAddress: 'No. 88 Industrial Rd, Shenzhen, China',
  contactEmail: 'finance@lumenpro.example.com',
  basketCount: 2,
  includeStickyMobileBar: true,
  whatsappHref: 'https://wa.me/8613800000000',
  reportSiteHref: '/report',
  outcome: 'paid',
  piNumber: 'PI-2026-0042',
  versionLabel: 'v2',
  trustBadgeLabel: 'T2 Verified Manufacturer',
  milestoneLabel: 'Stage 1 / 2 · 30% Production Deposit',
  buyerCompany: 'Nordlicht Industrietechnik GmbH',
  amountDisplay: 'USD 5,220.00',
  lineItems: [
    {
      sku: 'HB-150W-PRO',
      description: '150W UFO High Bay · ENEC · 5000K',
      quantity: 200,
      unitPrice: 'USD 75.00',
      lineTotal: 'USD 15,000.00',
    },
    {
      sku: 'DL-12W-ARC',
      description: '12W Architectural Downlight · UGR<19',
      quantity: 100,
      unitPrice: 'USD 24.00',
      lineTotal: 'USD 2,400.00',
    },
  ],
  transactionId: 'AWX-TX-20260042-88',
  paymentMethodLabel: 'Airwallex Hosted Checkout',
  paidAtLabel: '2026-12-16 14:20 UTC',
  receiptNumber: 'RC-2026-0042-01',
  receiptViewHref: '/quote/tok_demo_0042/payment?state=receipt',
  receiptPdfHref: '/_api/quote/tok_demo_0042/receipt.pdf',
  statusRefreshHref: '/quote/tok_demo_0042/payment?refresh=1',
  statusEndpointPath: '/_api/pay/tok_demo_0042/status',
  failureReason: 'Issuer bank declined 3D Secure authentication.',
  failureCode: 'AUTH_3DS_DECLINED',
  retryCheckoutHref: '/quote/tok_demo_0042/checkout',
  orderProgressHref: '/quote/tok_demo_0042/order',
  contactSalesHref: '/inquiry?source=payment-reissue',
  fulfillmentSteps: [
    { label: '30% Deposit Confirmed', state: 'done' },
    { label: 'Mass Production Scheduled', state: 'active' },
    { label: '70% Balance & Vessel Loading', state: 'pending' },
  ],
  verificationCode: 'VRF-RC-2026-0042-01',
  verificationPath: '/_api/invoice-verify/VRF-RC-2026-0042-01',
}

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '确认',
  '结果',
  '支付机构',
  '处理中',
  '请勿',
  '重复',
  '关闭',
  '刷新',
  '状态',
  '失败',
  '重试',
  '收银台',
  '发卡行',
  '拒绝',
  '授权',
  '资金',
  '到账',
  '交易编号',
  '参考号',
  '金额',
  '正式收据',
  '电子收据',
  '下载',
  '打印',
  '二维码',
  '核验',
  '链接',
  '已过期',
  '有效期',
  '已停用',
  '已使用',
  '联系销售',
  '重新发送',
  '形式发票',
  '买方',
] as const

function stripNonVisibleCopy(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

function mountOutcomeHtmlInDom(html: string): {
  readonly doc: Document
  readonly runInlineScripts: () => void
} {
  document.open()
  document.write(html)
  document.close()

  const runInlineScripts = () => {
    const scripts = [...document.querySelectorAll('script')]
    for (const s of scripts) {
      if (s.getAttribute('type') === 'application/ld+json' || s.hasAttribute('src')) continue
      const code = s.textContent?.trim() ?? ''
      if (code.length > 0) {
        const fn = new Function(code)
        fn()
      }
    }
  }

  return { doc: document, runInlineScripts }
}

describe('QUOTE-PAY-AC-OUTCOME-STATES (UI-PAY-03) · 7 种支付结果与链接失效状态全量覆盖与安全审计', () => {
  it('导出完整 7 态常量与 3 种失效态常量，每个 outcome 均输出专属 H1、唯一主操作按钮、noindex 且 100% 通过 auditBuyerTemplateHtml', () => {
    expect(BUYER_OUTCOME_AC_STATES).toEqual(['processing', 'failed', 'paid', 'receipt', 'link_expired', 'link_disabled', 'link_used'])
    expect(BUYER_OUTCOME_INVALIDATED_STATES).toEqual(['link_expired', 'link_disabled', 'link_used'])

    const expectedByOutcome: Readonly<
      Record<
        BuyerOutcomeAcState,
        {
          readonly h1Substring: string
          readonly primaryAction: string
        }
      >
    > = {
      processing: { h1Substring: 'Confirming Payment Result', primaryAction: 'refresh-payment-status' },
      failed: { h1Substring: 'Payment Could Not Be Completed', primaryAction: 'retry-payment' },
      paid: { h1Substring: 'Payment Confirmed', primaryAction: 'open-receipt' },
      receipt: { h1Substring: 'Official Electronic Payment Receipt', primaryAction: 'download-receipt-pdf' },
      link_expired: { h1Substring: 'Payment Link Expired', primaryAction: 'contact-sales-reissue' },
      link_disabled: { h1Substring: 'Payment Link Deactivated', primaryAction: 'contact-sales-reissue' },
      link_used: { h1Substring: 'Payment Link Already Used', primaryAction: 'contact-sales-reissue' },
    }

    for (const outcome of BUYER_OUTCOME_AC_STATES) {
      const viaAc = renderBuyerOutcomeAcPage({ ...BASE_OUTCOME_FIXTURE, outcome })
      const viaCompat = renderPaymentOutcomeReceiptPage({ ...BASE_OUTCOME_FIXTURE, outcome })
      expect(viaCompat.html).toBe(viaAc.html)
      expect(viaAc.pageId).toBe('P04_PAYMENT_OUTCOME')

      expect(viaAc.html).toContain('<meta name="robots" content="noindex, nofollow">')
      expect(viaAc.html).toContain(`data-outcome-state="${outcome}"`)
      expect(viaAc.html).toContain(`data-outcome="${outcome}"`)

      const audit = auditBuyerTemplateHtml(viaAc.html)
      expect(audit.passed, `outcome=${outcome} failed audit: ${audit.violations.join('; ')}`).toBe(true)
      expect(audit.thirdPartyScriptCount).toBe(0)
      expect(audit.externalResourceCount).toBe(0)

      const { doc } = mountOutcomeHtmlInDom(viaAc.html)
      const h1 = doc.querySelector('main h1')
      expect(h1, `outcome=${outcome} missing main h1`).not.toBeNull()
      expect(h1?.textContent).toContain(expectedByOutcome[outcome].h1Substring)

      const primaryCtas = doc.querySelectorAll(`main [data-primary-action]`)
      expect(primaryCtas.length, `outcome=${outcome} should expose exactly 1 primary action`).toBe(1)
      expect(primaryCtas[0]?.getAttribute('data-primary-action')).toBe(expectedByOutcome[outcome].primaryAction)
      expect((primaryCtas[0]?.textContent ?? '').trim().length).toBeGreaterThan(0)
    }
  })
})

describe('QUOTE-PAY-AC-OUTCOME-STATES (UI-PAY-03) · processing 处理中无障碍轮询提示与零自动跳转红线', () => {
  it('processing 状态必须带 role="status" + aria-live="polite" 明确提示“正在向支付机构确认结果”，严禁任何自动跳转并提供手动刷新状态按钮', () => {
    const enOut = renderBuyerOutcomeAcPage({ ...BASE_OUTCOME_FIXTURE, locale: 'en', outcome: 'processing' })
    const cnOut = renderBuyerOutcomeAcPage({ ...BASE_OUTCOME_FIXTURE, locale: 'zh-CN', outcome: 'processing' })
    const twOut = renderBuyerOutcomeAcPage({ ...BASE_OUTCOME_FIXTURE, locale: 'zh-TW', outcome: 'processing' })

    expect(cnOut.html).toContain('正在向支付机构确认结果')
    expect(twOut.html).toContain('正在向支付機構確認結果')
    expect(enOut.html).toContain('payment institution')

    for (const [locale, out] of [
      ['en', enOut],
      ['zh-CN', cnOut],
      ['zh-TW', twOut],
    ] as const) {
      // 严禁 meta refresh 或任何自动 location / 定时器重定向
      expect(out.html, `locale=${locale} must not include meta refresh`).not.toMatch(/http-equiv\s*=\s*["']?refresh/i)
      expect(out.html, `locale=${locale} must not auto-redirect via location or timers`).not.toMatch(
        /window\.location|location\.(?:href|replace|assign)|setTimeout\s*\(|setInterval\s*\(/i,
      )

      const { doc } = mountOutcomeHtmlInDom(out.html)
      const pollingRegion = doc.querySelector<HTMLElement>('main [data-outcome-polling-status="true"]')
      expect(pollingRegion, `locale=${locale} missing polling status region`).not.toBeNull()
      expect(pollingRegion?.getAttribute('role')).toBe('status')
      expect(pollingRegion?.getAttribute('aria-live')).toBe('polite')
      expect((pollingRegion?.textContent ?? '').trim().length).toBeGreaterThan(10)

      const manualRefreshBtn = doc.querySelector<HTMLAnchorElement>('main [data-manual-status-refresh="true"]')
      expect(manualRefreshBtn, `locale=${locale} missing manual refresh CTA`).not.toBeNull()
      expect(manualRefreshBtn?.getAttribute('href')).toBe('/quote/tok_demo_0042/payment?refresh=1')

      // 确认结果期间不暴露立即重试扣款按钮，防止买家焦虑重复付款
      expect(doc.querySelector('[data-retry-payment-cta]')).toBeNull()
    }
  })
})

describe('QUOTE-PAY-AC-OUTCOME-STATES (UI-PAY-03) · failed 失败脱敏重试、paid 已付确认与 receipt 正式收据 PDF 下载', () => {
  it('failed 展示清晰失败原因摘要与安全重试入口，并对堆栈、内部路径、密钥与银行卡号自动安全脱敏', () => {
    const cleanFailed = renderBuyerOutcomeAcPage({
      ...BASE_OUTCOME_FIXTURE,
      locale: 'en',
      outcome: 'failed',
      failureReason: 'Issuer bank declined 3D Secure authentication.',
      failureCode: 'AUTH_3DS_DECLINED',
    })

    const { doc: cleanDoc } = mountOutcomeHtmlInDom(cleanFailed.html)
    const summaryEl = cleanDoc.querySelector('[data-failure-summary="true"]')
    expect(summaryEl?.textContent).toContain('Issuer bank declined 3D Secure authentication.')
    const retryLink = cleanDoc.querySelector<HTMLAnchorElement>('[data-retry-payment-cta="true"]')
    expect(retryLink).not.toBeNull()
    expect(retryLink?.getAttribute('href')).toBe('/quote/tok_demo_0042/checkout')

    // 注入含真实卡号 PAN、CVV、Node 堆栈与私钥的原始异常文本，断言 100% 脱敏不泄露
    const dirtyReason =
      'Error: Capture failed for card 4532 7562 9102 4481 (CVV=839) key=sk_live_998877665544\n    at PspClient.charge (/app/node_modules/psp-sdk/index.js:88:17)'
    expect(sanitizePaymentFailureReason(dirtyReason, 'zh-CN')).not.toContain('4532')
    expect(sanitizePaymentFailureReason(dirtyReason, 'zh-CN')).not.toContain('839')
    expect(sanitizePaymentFailureReason(dirtyReason, 'zh-CN')).not.toContain('node_modules')
    expect(sanitizePaymentFailureReason(dirtyReason, 'zh-CN')).not.toContain('sk_live_')

    const dirtyFailed = renderBuyerOutcomeAcPage({
      ...BASE_OUTCOME_FIXTURE,
      locale: 'zh-CN',
      outcome: 'failed',
      failureReason: dirtyReason,
      failureCode: '4532756291024481',
    })

    for (const leaked of ['4532', '7562', '9102', '4481', '839', 'sk_live_', 'node_modules', 'PspClient.charge']) {
      expect(dirtyFailed.html, `failed page leaked sensitive token: ${leaked}`).not.toContain(leaked)
    }
    expect(dirtyFailed.html).toContain('/quote/tok_demo_0042/checkout')
  })

  it('paid 展示支付完成确认、交易参考号与金额摘要，且不渲染重复付款按钮', () => {
    const paidOut = renderBuyerOutcomeAcPage({
      ...BASE_OUTCOME_FIXTURE,
      locale: 'zh-CN',
      outcome: 'paid',
    })

    const { doc } = mountOutcomeHtmlInDom(paidOut.html)
    expect(doc.querySelector('[data-paid-amount="true"]')?.textContent).toContain('USD 5,220.00')
    expect(doc.querySelector('[data-transaction-ref="true"]')?.textContent).toContain('AWX-TX-20260042-88')
    expect(paidOut.html).toContain('PI-2026-0042')
    expect(doc.querySelector('[data-open-receipt-cta="true"]')?.getAttribute('href')).toBe('/quote/tok_demo_0042/payment?state=receipt')
    expect(doc.querySelector('[data-retry-payment-cta]')).toBeNull()
  })

  it('receipt 展示正式电子收款回执、收据编号、平台防篡改核验二维码占位与下载收据 PDF 链接', () => {
    const receiptOut = renderBuyerOutcomeAcPage({
      ...BASE_OUTCOME_FIXTURE,
      locale: 'en',
      outcome: 'receipt',
    })

    expect(receiptOut.html).toContain('@media print')
    expect(receiptOut.html).toContain('210mm')
    expect(receiptOut.html).toContain('data-official-receipt="true"')
    expect(receiptOut.html).toContain('data-platform-verify-qr="true"')
    expect(receiptOut.html).toContain('VRF-RC-2026-0042-01')

    const { doc } = mountOutcomeHtmlInDom(receiptOut.html)
    expect(doc.querySelector('[data-receipt-number="true"]')?.textContent?.trim()).toBe('RC-2026-0042-01')
    expect(doc.querySelector('[data-paid-amount="true"]')?.textContent).toContain('USD 5,220.00')
    expect(doc.querySelector('[data-transaction-ref="true"]')?.textContent).toContain('AWX-TX-20260042-88')

    const pdfLink = doc.querySelector<HTMLAnchorElement>('a[data-receipt-pdf-link="true"]')
    expect(pdfLink).not.toBeNull()
    expect(pdfLink?.getAttribute('href')).toBe('/_api/quote/tok_demo_0042/receipt.pdf')
    expect(pdfLink?.hasAttribute('download')).toBe(true)

    const qrSvg = doc.querySelector('[data-platform-verify-qr="true"] svg[role="img"]')
    expect(qrSvg).not.toBeNull()
    expect(doc.querySelector('[data-print-trigger="true"]')).not.toBeNull()
    expect(doc.querySelector('[data-retry-payment-cta]')).toBeNull()
  })
})

describe('QUOTE-PAY-AC-OUTCOME-STATES (UI-PAY-03) · 三种失效态隐私与防重复付款红线（link_expired / link_disabled / link_used）', () => {
  it('link_expired / link_disabled / link_used 统一中性引导联系销售重发链接，HTML 全文严禁出现任何金额或 SKU，严禁出现任何付款按钮或提交表单', () => {
    const forbiddenCommercialTokens = [
      'HB-150W-PRO',
      'DL-12W-ARC',
      '150W UFO High Bay',
      '12W Architectural Downlight',
      '5,220',
      '5220',
      '15,000',
      '15000',
      '2,400',
      '2400',
      '75.00',
      '24.00',
      'Nordlicht Industrietechnik GmbH',
      'AWX-TX-20260042-88',
      'RC-2026-0042-01',
      '/_api/quote/tok_demo_0042/receipt.pdf',
      '/quote/tok_demo_0042/checkout',
    ]

    const expectedCtaLabelByLocale = {
      en: 'Contact Sales',
      'zh-CN': '联系销售重新发链接',
      'zh-TW': '聯絡業務重新發送連結',
    } as const

    for (const outcome of BUYER_OUTCOME_INVALIDATED_STATES) {
      for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
        const out = renderBuyerOutcomeAcPage({
          ...BASE_OUTCOME_FIXTURE,
          locale,
          outcome,
        })

        for (const secret of forbiddenCommercialTokens) {
          expect(out.html, `outcome=${outcome} locale=${locale} leaked commercial token: ${secret}`).not.toContain(secret)
        }

        // 中性措辞，不出现违规/欺诈等指控字眼
        expect(out.html).not.toMatch(/fraud|scam|illegal|violation|违规|欺诈|違規|詐欺/i)

        const { doc } = mountOutcomeHtmlInDom(out.html)

        // 严禁出现任何付款按钮或付款提交表单
        expect(doc.querySelectorAll('main form').length).toBe(0)
        expect(doc.querySelectorAll('main button[type="submit"], main input, main select, main textarea').length).toBe(0)
        expect(doc.querySelector('[data-retry-payment-cta]')).toBeNull()
        expect(doc.querySelector('[data-pay-cta]')).toBeNull()

        const ctas = doc.querySelectorAll('main a.bt-btn, main button.bt-btn')
        expect(ctas.length, `outcome=${outcome} locale=${locale} must expose only the neutral contact sales CTA`).toBe(1)
        const onlyCta = ctas[0]
        expect(onlyCta?.getAttribute('data-contact-sales-cta')).toBe('true')
        expect(onlyCta?.getAttribute('data-primary-action')).toBe('contact-sales-reissue')
        expect(onlyCta?.getAttribute('href')).toBe('/inquiry?source=payment-reissue')
        expect(onlyCta?.textContent).toContain(expectedCtaLabelByLocale[locale])
      }
    }
  })
})

describe('QUOTE-PAY-AC-OUTCOME-STATES (UI-PAY-03) · 三语对称（含 ar 兜底）、响应式触控目标、Tokens v2 与向后兼容', () => {
  it('en / zh-CN / zh-TW 三语 7 态完整对称（zh-TW 零简体残留、ar RTL 正常渲染），具备 1280/390 响应式、>=44px 触控目标且零硬编码色值', () => {
    for (const outcome of BUYER_OUTCOME_AC_STATES) {
      const en = renderBuyerOutcomeAcPage({ ...BASE_OUTCOME_FIXTURE, locale: 'en', outcome })
      const cn = renderBuyerOutcomeAcPage({ ...BASE_OUTCOME_FIXTURE, locale: 'zh-CN', outcome })
      const tw = renderBuyerOutcomeAcPage({
        ...BASE_OUTCOME_FIXTURE,
        locale: 'zh-TW',
        brandName: '明光光電',
        legalEntityName: '明光光電股份有限公司',
        companyAddress: '台灣台北市內湖區瑞光路 88 號',
        trustBadgeLabel: 'T2 核驗製造商',
        milestoneLabel: '第 1 / 2 期 · 30% 生產訂金',
        buyerCompany: '北歐工業照明有限公司',
        paymentMethodLabel: 'Airwallex 官方託管收銀台',
        failureReason: '發卡銀行未通過本次 3DS 線上交易驗證。',
        fulfillmentSteps: [
          { label: '30% 訂金已入帳', state: 'done' },
          { label: '排產製造中', state: 'active' },
        ],
        outcome,
      })
      const ar = renderBuyerOutcomeAcPage({ ...BASE_OUTCOME_FIXTURE, locale: 'ar', outcome })

      expect(en.html).toContain('<html lang="en" dir="ltr"')
      expect(cn.html).toContain('<html lang="zh-CN" dir="ltr"')
      expect(tw.html).toContain('<html lang="zh-TW" dir="ltr"')
      expect(ar.html).toContain('<html lang="ar" dir="rtl"')
      expect(auditBuyerTemplateHtml(ar.html).passed).toBe(true)

      const enH1 = mountOutcomeHtmlInDom(en.html).doc.querySelector('main h1')?.textContent
      const cnH1 = mountOutcomeHtmlInDom(cn.html).doc.querySelector('main h1')?.textContent
      const twH1 = mountOutcomeHtmlInDom(tw.html).doc.querySelector('main h1')?.textContent
      expect(enH1).not.toBe(cnH1)
      expect(twH1).not.toBe(enH1)
      expect(twH1).not.toBe(cnH1)

      const visibleTw = stripNonVisibleCopy(tw.html)
      for (const bad of SIMPLIFIED_RESIDUE_IN_ZHTW) {
        expect(visibleTw, `zh-TW outcome=${outcome} has Simplified residue: ${bad}`).not.toContain(bad)
      }

      expect(en.html).toContain('--bt-container-max: 1280px')
      expect(en.html).toContain('--bt-target-min: 44px')
      expect(en.html).not.toContain('100vw')

      const extraStyleMatch = /\/\* quote-ac-outcome-css-start \*\/([\s\S]*?)\/\* quote-ac-outcome-css-end \*\//.exec(en.html)
      expect(extraStyleMatch, 'missing quote-ac-outcome scoped CSS block').not.toBeNull()
      expect(extraStyleMatch?.[1] ?? '').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })

  it('未传 UI-PAY-03 扩展字段时，renderPaymentOutcomeReceiptPage 100% 保持既有 P04 三态（paid / pending_verification / expired_or_failed）向后兼容', () => {
    const legacyShell = {
      locale: 'en' as const,
      themePreset: 'industrial-catalog' as const,
      brandName: 'LUMENPRO LIGHTING',
      legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
    }

    const paid = renderPaymentOutcomeReceiptPage({
      ...legacyShell,
      outcome: 'paid',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      amountDisplay: 'USD 4,500.00',
      transactionId: 'AWX-99201842',
      fulfillmentSteps: [{ label: 'Deposit Paid', state: 'done' }],
      receiptPdfHref: '/receipts/awx-99201842.pdf',
    })
    expect(paid.pageId).toBe('P04_PAYMENT_OUTCOME')
    expect(paid.figmaNodeId).toBe('45:229')
    expect(paid.html).toContain('Hosted Payment Confirmed')
    expect(paid.html).toContain('AWX-99201842')
    expect(paid.html).toContain('data-outcome="paid"')
    expect(auditBuyerTemplateHtml(paid.html).passed).toBe(true)

    const paidTw = renderPaymentOutcomeReceiptPage({
      ...legacyShell,
      locale: 'zh-TW',
      brandName: '明光光電',
      legalEntityName: '明光光電股份有限公司',
      outcome: 'paid',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      amountDisplay: 'USD 4,500.00',
      transactionId: 'AWX-99201842',
    })
    expect(paidTw.html).toContain('線上託管支付已入帳')

    const pending = renderPaymentOutcomeReceiptPage({
      ...legacyShell,
      outcome: 'pending_verification',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      amountDisplay: 'USD 4,500.00',
      uploadedSlipFilename: 'citibank-slip.pdf',
      remittanceRef: 'REF-PI20260042',
      reuploadSlipHref: '/pay/pi-2026-0042/slip',
    })
    expect(pending.html).toContain('Bank Wire Slip Received · Under Finance Review')
    expect(pending.html).toContain('data-outcome="pending_verification"')

    const expired = renderPaymentOutcomeReceiptPage({
      ...legacyShell,
      outcome: 'expired_or_failed',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v1',
      amountDisplay: 'USD 4,500.00',
      latestPiHref: '/quotes/pi-2026-0042-v2',
      contactSalesHref: '/contact',
    })
    expect(expired.html).toContain('Payment Link Expired or Superseded')
    expect(expired.html).toContain('data-outcome="expired_or_failed"')
  })
})
