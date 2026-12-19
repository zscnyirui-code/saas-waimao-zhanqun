// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// QUOTE-PAY-AC-AFTER-STATES (UI-PAY-04 / P1) 独立验收锁定测试（J2-03 TDD 测试先行）。
// 覆盖：
// 1. 订单进度页（/q/:token/order）全部 12 种售后与尾款状态（after / refund / fullrefund / refundpdf / dispute / tracking / balance / shipped / complete / balpay / balpending / balpaid）+ p6refund 变体：
//    每个状态输出专属 H1、5 阶段里程碑时间线（定金 → 生产 → 尾款 → 发货 → 完成）、唯一主操作按钮（[data-primary-action]）、<meta name="robots" content="noindex, nofollow"> 与 auditBuyerTemplateHtml 0 违规；
// 2. tracking / shipped 物流状态（E3-10）：展示物流承运商、脱敏安全运单号（拦截卡号 PAN / 邮箱 / 密钥 / 脚本注入，支持中间位掩码）与已发货里程碑节点；
// 3. refund / fullrefund / refundpdf（E4-03）：使用 formatMinorUnitsMajor 无损格式化退款金额（支持 2/0/3 位小数币种）、展示原路退回说明与退款确认单 PDF 下载链接，refundpdf 提供 A4 可打印/下载正式退款确认单视图与核验二维码占位；
// 4. dispute 中性争议态严格隐私隔离（E4-04）：向买家展示客观中性的争议处理中说明与争议参考编号，严禁在 HTML 任何位置泄露商户内部证据清单、商户辩护材料、内部风险评分、举证截止时间或商户备注；
// 5. 尾款四态（balance / balpay / balpending / balpaid）与 complete：展示剩余尾款金额与已付定金抵扣明细；balpay 复用 PAY-02 托管跳付原生 <dialog> 离站确认与 B-007 未连接诚实提示；balpending 携带 role="status" + aria-live="polite" 且严禁自动跳转；balpaid / complete 展示结清确认与收据入口；
// 6. en / zh-CN / zh-TW 三语对称（兼容 ar RTL 兜底，zh-TW 零简体残留）、1280/390 响应式与 >=44px 触控目标、Tokens v2 零硬编码十六进制色值，以及既有渲染函数 100% 向后兼容。

import { describe, expect, it } from 'vitest'
import {
  auditBuyerTemplateHtml,
  BUYER_AFTER_AC_STATES,
  BUYER_ORDER_MILESTONE_STAGES,
  type BuyerAfterAcPageInput,
  type BuyerAfterAcState,
  formatMinorUnitsMajor,
  renderBuyerAfterAcPage,
  renderOrderProgressAfterPage,
  renderPaymentOutcomeReceiptPage,
  sanitizeTrackingNumber,
  stripMerchantDisputeInternals,
} from '../src/index.ts'

const BASE_AFTER_FIXTURE: BuyerAfterAcPageInput = {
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
  state: 'after',
  quoteToken: 'test_tok_0042',
  orderRoutePath: '/q/tok_demo_0042/order',
  piNumber: 'PI-2026-0042',
  versionLabel: 'v2',
  orderNumber: 'ORD-2026-0042',
  trustBadgeLabel: 'T2 Verified Manufacturer',
  buyerCompany: 'Nordlicht Industrietechnik GmbH',
  currency: 'USD',
  totalOrderAmountMinor: 1_740_000, // USD 17,400.00
  depositPaidMinor: 522_000, // USD 5,220.00 (30%)
  balanceDueMinor: 1_218_000, // USD 12,180.00 (70%)
  paidAmountMinor: 522_000,
  refundAmountMinor: 125_000, // USD 1,250.00 (for partial refund; fullrefund uses full paid amount when not overridden or full amount)
  depositReceiptNumber: 'RC-2026-0042-01',
  depositPaidAtLabel: '2026-12-10 09:30 UTC',
  productionNote: 'SMT assembly & IP66 waterproof aging test in progress.',
  estimatedShipDateLabel: '2026-12-28',
  carrierName: 'DHL Express Global Forwarding',
  trackingNumber: 'DHL-8849-2026-CN',
  shippingMethodLabel: 'FOB Shenzhen · Air Priority',
  shippedAtLabel: '2026-12-27 16:00 UTC',
  estimatedArrivalLabel: '2027-01-03',
  completedAtLabel: '2027-01-04 11:15 UTC',
  refundNumber: 'RF-2026-0042-01',
  refundReasonSummary: 'Agreed unit quantity adjustment on line item 2.',
  originalPaymentMethodLabel: 'Airwallex Hosted Card (Visa **** 4242)',
  refundedAtLabel: '2026-12-16 12:00 UTC',
  refundPdfHref: '/_api/q/tok_demo_0042/refund-confirmation.pdf',
  refundViewHref: '/q/tok_demo_0042/order?state=refundpdf',
  verificationCode: 'VRF-RF-2026-0042-01',
  verificationPath: '/_api/invoice-verify/VRF-RF-2026-0042-01',
  disputeCaseRef: 'DSP-2026-0042-09',
  disputeOpenedAtLabel: '2026-12-15 18:40 UTC',
  disputeSupportHref: '/inquiry?source=order-dispute-support',
  balanceMilestoneLabel: 'Stage 2 / 2 · 70% Pre-Shipment Balance',
  balanceCheckoutHref: '/q/tok_demo_0042/order?state=balpay',
  pspConnected: true,
  airwallexConnected: true,
  paypalConnected: true,
  airwallexHostedUrl: 'https://checkout.airwallex.com/pay/bal_tok_demo_0042',
  paypalHostedUrl: 'https://www.paypal.com/checkoutnow?token=BAL_DEMO_0042',
  verifyAccountHref: '/quote/tok_demo_0042/verify-account',
  wireTransferHref: '/quote/tok_demo_0042/checkout?state=wire',
  bankTailDigits: '8842',
  statusRefreshHref: '/q/tok_demo_0042/order?state=balpending&refresh=1',
  statusEndpointPath: '/_api/q/tok_demo_0042/order',
  balanceTransactionId: 'AWX-BAL-20260042-99',
  balancePaidAtLabel: '2026-12-26 15:10 UTC',
  balanceReceiptNumber: 'RC-2026-0042-02',
  receiptViewHref: '/quote/tok_demo_0042/payment?state=receipt',
  receiptPdfHref: '/_api/quote/tok_demo_0042/receipt-final.pdf',
  contactSalesHref: '/inquiry?source=order-progress',
}

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '订单',
  '进度',
  '总览',
  '定金',
  '生产',
  '发货',
  '运单',
  '承运商',
  '运输',
  '跟踪',
  '发起',
  '全额',
  '确认',
  '电子',
  '说明',
  '银行账户',
  '支付机构',
  '争议',
  '处理中',
  '参考编号',
  '证据',
  '剩余',
  '明细',
  '收银台',
  '托管',
  '未连接',
  '卡号',
  '刷新',
  '状态',
  '入账',
  '已结清',
  '收据',
  '下载',
  '打印',
  '二维码',
  '核验',
  '链接',
  '联系销售',
  '形式发票',
  '买方',
] as const

function stripNonVisibleCopy(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

function mountAfterHtmlInDom(html: string): {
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

describe('QUOTE-PAY-AC-AFTER-STATES (UI-PAY-04) · 12 态完整矩阵、5 阶段里程碑时间线与安全预算审计', () => {
  it('导出全部 12 态与 5 阶段里程碑常量，每个状态输出专属 H1、完整 5 阶段时间线、唯一主操作按钮、noindex 且 auditBuyerTemplateHtml 0 违规', () => {
    expect(BUYER_AFTER_AC_STATES).toEqual([
      'after',
      'refund',
      'fullrefund',
      'refundpdf',
      'dispute',
      'tracking',
      'balance',
      'shipped',
      'complete',
      'balpay',
      'balpending',
      'balpaid',
    ])
    expect(BUYER_ORDER_MILESTONE_STAGES).toEqual(['deposit', 'production', 'balance', 'shipped', 'complete'])

    const expectedByState: Readonly<
      Record<
        BuyerAfterAcState,
        {
          readonly h1Substring: string
          readonly primaryAction: string
        }
      >
    > = {
      after: { h1Substring: 'Order Fulfillment Progress', primaryAction: 'refresh-order-progress' },
      refund: { h1Substring: 'Partial Refund Issued', primaryAction: 'download-refund-pdf' },
      fullrefund: { h1Substring: 'Full Refund Issued', primaryAction: 'download-refund-pdf' },
      refundpdf: { h1Substring: 'Official Refund Confirmation', primaryAction: 'download-refund-pdf' },
      dispute: { h1Substring: 'Payment Dispute Under Review', primaryAction: 'contact-dispute-support' },
      tracking: { h1Substring: 'Shipment In Transit & Tracking', primaryAction: 'refresh-tracking-status' },
      balance: { h1Substring: 'Remaining Balance Due Before Shipment', primaryAction: 'proceed-balance-checkout' },
      shipped: { h1Substring: 'Order Shipped', primaryAction: 'view-shipment-progress' },
      complete: { h1Substring: 'Order Fulfillment Completed', primaryAction: 'open-final-receipt' },
      balpay: { h1Substring: 'Balance Settlement Checkout', primaryAction: 'open-balance-leave-dialog' },
      balpending: { h1Substring: 'Confirming Balance Settlement', primaryAction: 'refresh-balance-status' },
      balpaid: { h1Substring: 'Balance Settled in Full', primaryAction: 'open-balance-receipt' },
    }

    for (const state of BUYER_AFTER_AC_STATES) {
      const out = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, state })
      const viaOrderAlias = renderOrderProgressAfterPage({ ...BASE_AFTER_FIXTURE, state })
      const viaOutcomeCompat = renderPaymentOutcomeReceiptPage({
        ...BASE_AFTER_FIXTURE,
        outcome: state,
      })

      expect(viaOrderAlias.html).toBe(out.html)
      expect(viaOutcomeCompat.html).toBe(out.html)
      expect(out.pageId).toBe('P04_PAYMENT_OUTCOME')

      expect(out.html).toContain('<meta name="robots" content="noindex, nofollow">')
      expect(out.html).toContain(`data-after-state="${state}"`)
      expect(out.html).toContain('data-order-route="/q/tok_demo_0042/order"')

      const audit = auditBuyerTemplateHtml(out.html)
      expect(audit.passed, `state=${state} failed audit: ${audit.violations.join('; ')}`).toBe(true)
      expect(audit.thirdPartyScriptCount).toBe(0)
      expect(audit.externalResourceCount).toBe(0)

      const { doc } = mountAfterHtmlInDom(out.html)
      const h1 = doc.querySelector('main h1')
      expect(h1, `state=${state} missing main h1`).not.toBeNull()
      expect(h1?.textContent).toContain(expectedByState[state].h1Substring)

      // 断言 5 阶段里程碑时间线（定金 → 生产 → 尾款 → 发货 → 完成）顺序与节点完整
      const timeline = doc.querySelector('main [data-order-milestone-timeline="true"]')
      expect(timeline, `state=${state} missing 5-stage milestone timeline`).not.toBeNull()
      const stageNodes = [...(timeline?.querySelectorAll('li[data-milestone-stage]') ?? [])]
      expect(stageNodes.map((n) => n.getAttribute('data-milestone-stage'))).toEqual(['deposit', 'production', 'balance', 'shipped', 'complete'])

      const primaryCtas = doc.querySelectorAll('main [data-primary-action]')
      expect(primaryCtas.length, `state=${state} should expose exactly 1 primary action`).toBe(1)
      expect(primaryCtas[0]?.getAttribute('data-primary-action')).toBe(expectedByState[state].primaryAction)
      expect((primaryCtas[0]?.textContent ?? '').trim().length).toBeGreaterThan(0)
    }
  })
})

describe('QUOTE-PAY-AC-AFTER-STATES (UI-PAY-04) · tracking / shipped 物流承运商、脱敏安全运单号（E3-10）与已发货节点', () => {
  it('tracking 与 shipped 展示物流承运商、安全运单号与发货里程碑状态，且 complete 标记全部 5 阶段为 done', () => {
    const trackingOut = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale: 'zh-CN', state: 'tracking' })
    const shippedOut = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale: 'zh-CN', state: 'shipped' })
    const completeOut = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale: 'zh-CN', state: 'complete' })

    for (const [label, out, expectedShippedStatus] of [
      ['tracking', trackingOut, 'active'],
      ['shipped', shippedOut, 'done'],
    ] as const) {
      const { doc } = mountAfterHtmlInDom(out.html)
      expect(doc.querySelector('[data-logistics-tracking-card="true"]'), `${label} missing logistics card`).not.toBeNull()
      expect(doc.querySelector('[data-carrier-name="true"]')?.textContent).toContain('DHL Express Global Forwarding')
      expect(doc.querySelector('[data-waybill-number="true"]')?.textContent?.trim()).toBe('DHL-8849-2026-CN')

      const timelineItems = [...doc.querySelectorAll('[data-order-milestone-timeline="true"] li[data-milestone-stage]')]
      expect(timelineItems.map((el) => el.textContent?.trim())).toEqual(['定金', '生产', '尾款', '发货', '完成'])

      const shippedStep = doc.querySelector('li[data-milestone-stage="shipped"]')
      expect(shippedStep?.getAttribute('data-milestone-status')).toBe(expectedShippedStatus)
      expect(shippedStep?.getAttribute('data-shipped-node')).toBe('true')
    }

    const { doc: completeDoc } = mountAfterHtmlInDom(completeOut.html)
    const completeStatuses = [...completeDoc.querySelectorAll('li[data-milestone-stage]')].map((el) => el.getAttribute('data-milestone-status'))
    expect(completeStatuses).toEqual(['done', 'done', 'done', 'done', 'done'])
  })

  it('sanitizeTrackingNumber 支持中间位脱敏掩码，并严格拦截卡号 PAN、收件人电话邮箱、密钥与脚本注入', () => {
    expect(sanitizeTrackingNumber('DHL-8849-2026-CN')).toBe('DHL-8849-2026-CN')
    expect(sanitizeTrackingNumber('DHL-8849-2026-CN', { maskMiddle: true })).toBe('DHL-****6-CN')

    // 拦截卡号 PAN、收件人隐私邮箱、私钥与 XSS
    expect(sanitizeTrackingNumber('4532756291024481')).toBeNull()
    expect(sanitizeTrackingNumber('DHL-8849 buyer@nordlicht.example')).toBeNull()
    expect(sanitizeTrackingNumber('sk_live_998877665544')).toBeNull()
    expect(sanitizeTrackingNumber('<script>alert(1)</script>')).toBeNull()

    const maskedShipped = renderBuyerAfterAcPage({
      ...BASE_AFTER_FIXTURE,
      state: 'shipped',
      trackingNumber: 'SF1520089123',
      maskTrackingNumber: true,
    })
    const { doc: maskedDoc } = mountAfterHtmlInDom(maskedShipped.html)
    expect(maskedDoc.querySelector('[data-waybill-number="true"]')?.textContent?.trim()).toBe('SF15****9123')
    expect(maskedShipped.html).not.toContain('SF1520089123')

    const dirtyShipped = renderBuyerAfterAcPage({
      ...BASE_AFTER_FIXTURE,
      state: 'tracking',
      trackingNumber: '4532756291024481',
    })
    expect(dirtyShipped.html).not.toContain('4532756291024481')
  })
})

describe('QUOTE-PAY-AC-AFTER-STATES (UI-PAY-04) · refund / fullrefund / refundpdf 无损金额格式化、原路退回与退款确认单 PDF（E4-03 + p6refund）', () => {
  it('formatMinorUnitsMajor 无损处理 2 位（USD）、0 位（JPY/VND）与 3 位（BHD）小数货币，不经过浮点误差', () => {
    expect(formatMinorUnitsMajor(125_000, 'USD')).toBe('1,250.00')
    expect(formatMinorUnitsMajor(1_740_000, 'USD')).toBe('17,400.00')
    expect(formatMinorUnitsMajor(125_000, 'JPY')).toBe('125,000')
    expect(formatMinorUnitsMajor(125_000, 'BHD')).toBe('125.000')
    expect(formatMinorUnitsMajor('522000', 'USD')).toBe('5,220.00')
  })

  it('refund（含 p6refund 变体）、fullrefund 与 refundpdf 均展示无损退款金额、原路退回说明与退款确认单 PDF 下载链接', () => {
    const partialOut = renderBuyerAfterAcPage({
      ...BASE_AFTER_FIXTURE,
      locale: 'zh-CN',
      state: 'refund',
      refundChannelVariant: 'p6refund',
      paidAmountMinor: 522_000,
      refundAmountMinor: 125_000,
    })
    expect(partialOut.html).toContain('data-refund-variant="p6refund"')

    const { doc: partialDoc } = mountAfterHtmlInDom(partialOut.html)
    expect(partialDoc.querySelector('[data-refund-amount="true"]')?.textContent).toContain('USD 1,250.00')
    expect(partialDoc.querySelector('[data-original-route-notice="true"]')?.textContent).toContain('原路退回')
    const partialPdf = partialDoc.querySelector<HTMLAnchorElement>('a[data-refund-pdf-link="true"]')
    expect(partialPdf).not.toBeNull()
    expect(partialPdf?.getAttribute('href')).toBe('/_api/q/tok_demo_0042/refund-confirmation.pdf')
    expect(partialPdf?.hasAttribute('download')).toBe(true)

    const fullOut = renderBuyerAfterAcPage({
      ...BASE_AFTER_FIXTURE,
      locale: 'en',
      state: 'fullrefund',
      paidAmountMinor: 522_000,
      refundAmountMinor: 522_000,
    })
    const { doc: fullDoc } = mountAfterHtmlInDom(fullOut.html)
    expect(fullDoc.querySelector('[data-refund-amount="true"]')?.textContent).toContain('USD 5,220.00')
    expect(fullDoc.querySelector('[data-original-route-notice="true"]')?.textContent?.toLowerCase()).toContain('original payment')
    expect(fullDoc.querySelector('a[data-refund-pdf-link="true"]')?.getAttribute('href')).toBe('/_api/q/tok_demo_0042/refund-confirmation.pdf')

    const pdfViewOut = renderBuyerAfterAcPage({
      ...BASE_AFTER_FIXTURE,
      locale: 'en',
      state: 'refundpdf',
      paidAmountMinor: 522_000,
      refundAmountMinor: 125_000,
    })
    expect(pdfViewOut.html).toContain('data-official-refund-doc="true"')
    expect(pdfViewOut.html).toContain('data-print-format="A4"')
    expect(pdfViewOut.html).toContain('@media print')
    expect(pdfViewOut.html).toContain('210mm')

    const { doc: pdfDoc } = mountAfterHtmlInDom(pdfViewOut.html)
    expect(pdfDoc.querySelector('[data-refund-number="true"]')?.textContent?.trim()).toBe('RF-2026-0042-01')
    expect(pdfDoc.querySelector('[data-refund-amount="true"]')?.textContent).toContain('USD 1,250.00')
    expect(pdfDoc.querySelector('[data-original-route-notice="true"]')).not.toBeNull()
    expect(pdfDoc.querySelector('a[data-refund-pdf-link="true"]')?.hasAttribute('download')).toBe(true)
    expect(pdfDoc.querySelector('[data-platform-verify-qr="true"] svg[role="img"]')).not.toBeNull()
    expect(pdfDoc.querySelector('button[data-print-trigger="true"]')).not.toBeNull()
  })
})

describe('QUOTE-PAY-AC-AFTER-STATES (UI-PAY-04) · dispute 中性争议态严格剥离商户内部证据清单与备注（E4-04）', () => {
  it('即使入参携带商户证据清单、辩护材料、内部风险评分、举证截止时间与商户备注，输出 HTML 也 100% 严格剥离绝不泄露', () => {
    const rawWithMerchantSecrets = {
      ...BASE_AFTER_FIXTURE,
      state: 'dispute' as const,
      disputeCaseRef: 'DSP-2026-0042-09',
      evidenceChecklist: [
        { item: 'PROFORMA_INVOICE', status: 'READY', ref: 'SECRET_EVID_PI_991', note: 'Signed stamp attached by CFO' },
        { item: 'COMMUNICATION', status: 'MISSING', ref: 'SECRET_CHAT_LOG_882', note: 'WhatsApp export pending' },
        { item: 'DELIVERY_PROOF', status: 'READY', ref: 'SECRET_POD_773', note: 'Customs declaration BL-9988' },
      ],
      merchantDefenseMaterials: ['INTERNAL_DEFENSE_BRIEF_V3.PDF', 'chargeback-rebuttal-confidential.docx'],
      internalRiskScore: 'HIGH_RISK_SCORE_87_CHARGEBACK_ALERT',
      merchantNotes: 'MERCHANT_INTERNAL_NOTE_DO_NOT_SHOW_BUYER: suspect friendly chargeback, freeze rebate',
      merchantRemark: 'FINANCE_PRIVATE_REMARK_4419',
      evidenceDueAt: '2026-12-22T23:59:59Z_DEADLINE_INTERNAL',
      chargebackRate: '1.85%_TENANT_CB_RATE',
    }

    const stripped = stripMerchantDisputeInternals(rawWithMerchantSecrets)
    expect(stripped).toEqual({
      disputeCaseRef: 'DSP-2026-0042-09',
      disputeOpenedAtLabel: '2026-12-15 18:40 UTC',
    })

    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      const out = renderBuyerAfterAcPage({
        ...rawWithMerchantSecrets,
        locale,
      })

      const forbiddenMerchantTokens = [
        'PROFORMA_INVOICE',
        'COMMUNICATION',
        'DELIVERY_PROOF',
        'SECRET_EVID_PI_991',
        'Signed stamp attached by CFO',
        'SECRET_CHAT_LOG_882',
        'WhatsApp export pending',
        'SECRET_POD_773',
        'Customs declaration BL-9988',
        'INTERNAL_DEFENSE_BRIEF_V3.PDF',
        'chargeback-rebuttal-confidential.docx',
        'HIGH_RISK_SCORE_87_CHARGEBACK_ALERT',
        'MERCHANT_INTERNAL_NOTE_DO_NOT_SHOW_BUYER',
        'suspect friendly chargeback',
        'FINANCE_PRIVATE_REMARK_4419',
        '2026-12-22T23:59:59Z_DEADLINE_INTERNAL',
        '1.85%_TENANT_CB_RATE',
        'evidenceChecklist',
        'evidence_checklist',
      ]

      for (const secret of forbiddenMerchantTokens) {
        expect(out.html, `dispute locale=${locale} leaked merchant internal field: ${secret}`).not.toContain(secret)
      }

      // 中性客观措辞，不含恶意指控词
      expect(out.html).not.toMatch(/fraud|scam|malicious|违规|欺诈|恶意|違規|詐欺|惡意/i)

      const { doc } = mountAfterHtmlInDom(out.html)
      expect(doc.querySelector('[data-neutral-dispute-card="true"]')).not.toBeNull()
      expect(doc.querySelector('[data-dispute-ref="true"]')?.textContent?.trim()).toBe('DSP-2026-0042-09')
      expect(doc.querySelector('[data-dispute-neutral-notice="true"]')).not.toBeNull()
      // 争议期间不暴露重复付款按钮
      expect(doc.querySelector('[data-leave-trigger]')).toBeNull()
    }
  })
})

describe('QUOTE-PAY-AC-AFTER-STATES (UI-PAY-04) · 尾款四态（balance / balpay / balpending / balpaid）安全语义与无障碍守卫', () => {
  it('balance 与 balpay 展示剩余尾款与已付定金抵扣明细；balpay 复用原生 <dialog> 离站确认，PSP 未连接时诚实提示未连接并降级电汇', () => {
    const balanceOut = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale: 'en', state: 'balance' })
    const { doc: balDoc } = mountAfterHtmlInDom(balanceOut.html)
    expect(balDoc.querySelector('[data-balance-breakdown="true"]')).not.toBeNull()
    expect(balDoc.querySelector('[data-order-total-amount="true"]')?.textContent).toContain('USD 17,400.00')
    expect(balDoc.querySelector('[data-deposit-deducted-amount="true"]')?.textContent).toContain('USD 5,220.00')
    expect(balDoc.querySelector('[data-balance-due-amount="true"]')?.textContent).toContain('USD 12,180.00')
    expect(balDoc.querySelector('[data-primary-action="proceed-balance-checkout"]')?.getAttribute('href')).toBe('/q/tok_demo_0042/order?state=balpay')

    // balpay（PSP 已连接）：原生 <dialog closedby="any" aria-labelledby>，写明目标域名与“卡号只在支付机构页面输入”，关闭后焦点回到触发按钮
    const balpayConnected = renderBuyerAfterAcPage({
      ...BASE_AFTER_FIXTURE,
      locale: 'zh-CN',
      state: 'balpay',
      pspConnected: true,
    })
    const { doc: payDoc, runInlineScripts } = mountAfterHtmlInDom(balpayConnected.html)
    runInlineScripts()

    expect(payDoc.querySelector('[data-deposit-deducted-amount="true"]')?.textContent).toContain('USD 5,220.00')
    expect(payDoc.querySelector('[data-balance-due-amount="true"]')?.textContent).toContain('USD 12,180.00')
    expect(payDoc.querySelector('[data-pci-card-notice="true"]')?.textContent).toContain('卡号只在支付机构页面输入')

    const dialog = payDoc.querySelector<HTMLDialogElement>('dialog#balance-leave-dialog')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('closedby')).toBe('any')
    expect(dialog?.getAttribute('aria-labelledby')).toBe('balance-leave-dialog-title')
    expect(dialog?.hasAttribute('role')).toBe(false)
    expect(dialog?.hasAttribute('aria-modal')).toBe(false)

    const airTrigger = payDoc.querySelector<HTMLButtonElement>('#balance-psp-trigger-airwallex')
    expect(airTrigger).not.toBeNull()
    airTrigger?.focus()
    airTrigger?.click()
    expect(payDoc.querySelector('[data-leave-target-domain="true"]')?.textContent).toBe('checkout.airwallex.com')
    expect(payDoc.querySelector('[data-leave-confirm="true"]')?.getAttribute('href')).toBe('https://checkout.airwallex.com/pay/bal_tok_demo_0042')
    dialog?.dispatchEvent(new Event('close'))
    expect(payDoc.activeElement).toBe(airTrigger)

    // balpay（PSP 未连接 B-007）：诚实显示“支付通道未连接”，禁用跳付按钮且不输出外跳确认链接，开放电汇核验入口
    const balpayUnconnected = renderBuyerAfterAcPage({
      ...BASE_AFTER_FIXTURE,
      locale: 'zh-CN',
      state: 'balpay',
      pspConnected: false,
    })
    expect(balpayUnconnected.html).toContain('支付通道未连接')
    expect(balpayUnconnected.html).not.toContain('checkout.airwallex.com/pay/bal_tok_demo_0042')
    const { doc: unconnDoc } = mountAfterHtmlInDom(balpayUnconnected.html)
    expect(unconnDoc.querySelector('[data-b007-unconnected-banner="true"]')?.getAttribute('role')).toBe('status')
    expect(unconnDoc.querySelectorAll('button[data-psp-unconnected="true"][disabled]').length).toBe(2)
    expect(unconnDoc.querySelector('dialog#balance-leave-dialog')).toBeNull()
    expect(unconnDoc.querySelector('[data-primary-action="balance-wire-fallback"]')).not.toBeNull()
  })

  it('balpending 展示 role="status" + aria-live="polite" 确认中提示且零自动跳转；balpaid 展示尾款结清确认与收据入口', () => {
    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      const pendingOut = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale, state: 'balpending' })

      expect(pendingOut.html).not.toMatch(/http-equiv\s*=\s*["']?refresh/i)
      expect(pendingOut.html).not.toMatch(/window\.location|location\.(?:href|replace|assign)|setTimeout\s*\(|setInterval\s*\(/i)

      const { doc } = mountAfterHtmlInDom(pendingOut.html)
      const liveBox = doc.querySelector('[data-balance-polling-status="true"]')
      expect(liveBox, `locale=${locale} missing balance polling status`).not.toBeNull()
      expect(liveBox?.getAttribute('role')).toBe('status')
      expect(liveBox?.getAttribute('aria-live')).toBe('polite')
      expect((liveBox?.textContent ?? '').trim().length).toBeGreaterThan(10)

      const refreshBtn = doc.querySelector<HTMLAnchorElement>('a[data-manual-status-refresh="true"]')
      expect(refreshBtn?.getAttribute('href')).toBe('/q/tok_demo_0042/order?state=balpending&refresh=1')
      expect(doc.querySelector('[data-leave-trigger]')).toBeNull()
    }

    const balpaidOut = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale: 'zh-CN', state: 'balpaid' })
    const { doc: paidDoc } = mountAfterHtmlInDom(balpaidOut.html)
    expect(paidDoc.querySelector('[data-order-total-amount="true"]')?.textContent).toContain('USD 17,400.00')
    expect(paidDoc.querySelector('[data-deposit-deducted-amount="true"]')?.textContent).toContain('USD 5,220.00')
    expect(paidDoc.querySelector('a[data-open-receipt-cta="true"]')?.getAttribute('href')).toBe('/quote/tok_demo_0042/payment?state=receipt')
    expect(paidDoc.querySelector('a[data-receipt-pdf-link="true"]')?.hasAttribute('download')).toBe(true)
  })
})

describe('QUOTE-PAY-AC-AFTER-STATES (UI-PAY-04) · 三语对称（含 ar RTL）、zh-TW 零简体残留、响应式触控目标与 Tokens v2', () => {
  it('en / zh-CN / zh-TW 全部 12 态对称渲染（zh-TW 零简体残留、ar RTL 正常渲染），1280/390 响应式 >=44px 触控目标且零硬编码十六进制色值', () => {
    for (const state of BUYER_AFTER_AC_STATES) {
      const en = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale: 'en', state })
      const cn = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale: 'zh-CN', state })
      const tw = renderBuyerAfterAcPage({
        ...BASE_AFTER_FIXTURE,
        locale: 'zh-TW',
        brandName: '明光光電',
        legalEntityName: '明光光電股份有限公司',
        companyAddress: '台灣台北市內湖區瑞光路 88 號',
        trustBadgeLabel: 'T2 查核製造商',
        buyerCompany: '北歐工業照明有限公司',
        productionNote: 'SMT 貼片組裝與 IP66 防水老化測試進行中。',
        carrierName: 'DHL 國際快遞',
        shippingMethodLabel: 'FOB 深圳 · 航空優先件',
        refundReasonSummary: '依約定調整第二項產品出貨數量。',
        originalPaymentMethodLabel: 'Airwallex 官方託管刷卡（Visa **** 4242）',
        balanceMilestoneLabel: '第 2 / 2 期 · 70% 出貨前尾款',
        state,
      })
      const ar = renderBuyerAfterAcPage({ ...BASE_AFTER_FIXTURE, locale: 'ar', state })

      expect(en.html).toContain('<html lang="en" dir="ltr"')
      expect(cn.html).toContain('<html lang="zh-CN" dir="ltr"')
      expect(tw.html).toContain('<html lang="zh-TW" dir="ltr"')
      expect(ar.html).toContain('<html lang="ar" dir="rtl"')
      expect(auditBuyerTemplateHtml(ar.html).passed).toBe(true)

      const enH1 = mountAfterHtmlInDom(en.html).doc.querySelector('main h1')?.textContent
      const cnH1 = mountAfterHtmlInDom(cn.html).doc.querySelector('main h1')?.textContent
      const twH1 = mountAfterHtmlInDom(tw.html).doc.querySelector('main h1')?.textContent
      expect(enH1).not.toBe(cnH1)
      expect(twH1).not.toBe(enH1)
      // complete 态简繁「订单履约已完成 / 訂單履約已完成」字符不同，故 12 态简繁 H1 均不相同
      expect(twH1).not.toBe(cnH1)

      const visibleTw = stripNonVisibleCopy(tw.html)
      for (const bad of SIMPLIFIED_RESIDUE_IN_ZHTW) {
        expect(visibleTw, `zh-TW state=${state} has Simplified residue: ${bad}`).not.toContain(bad)
      }

      expect(en.html).toContain('--bt-container-max: 1280px')
      expect(en.html).toContain('--bt-target-min: 44px')
      expect(en.html).not.toContain('100vw')

      const extraStyleMatch = /\/\* quote-ac-after-css-start \*\/([\s\S]*?)\/\* quote-ac-after-css-end \*\//.exec(en.html)
      expect(extraStyleMatch, `state=${state} missing quote-ac-after scoped CSS block`).not.toBeNull()
      expect(extraStyleMatch?.[1] ?? '').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
})
