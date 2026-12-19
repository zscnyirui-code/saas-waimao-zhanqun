// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// QUOTE-PAY-AC-CHECKOUT-STATES (UI-PAY-02 / P1) 独立验收锁定测试（J2-03 TDD 测试先行）。
// 覆盖：
// 1. 13 种付款/核验/水单/外链状态（pay / air / paypal / verify / mismatch / flagged / wire / prooffail / proof / pending / external / externalreturn / blocked）
//    各自的专属 H1、主操作按钮（[data-primary-action]）、<meta name="robots" content="noindex, nofollow"> 与 auditBuyerTemplateHtml 0 违规；
// 2. 托管跳付离站确认（Airwallex / PayPal，E3-02）原生 <dialog>（aria-labelledby、closedby="any"、无冗余 role/aria-modal、
//    展示目标支付机构域名与“卡号只在支付机构页面输入”提示、关闭后焦点回到触发按钮）及 B-007“支付通道未连接”诚实禁用态；
// 3. 防诈骗银行收款核验三态（verify 核验通过 / mismatch 醒目“停止转账 Stop Transfer”+举报 / flagged 已记录差异回执并阻断继续汇款展示）；
// 4. 银行水单上传（accept="image/*,application/pdf" + capture="environment"）、上传前预览（proof）、大小超限或非白名单类型停在 prooffail
//    并 100% 保留买家已填汇款附言（remittanceMemo）可重试、提交成功进入 pending；
// 5. 外部白名单链接守卫（external / externalreturn / blocked）：仅放行商户已登记白名单域名的 HTTPS 链接；无白名单、越权域名、
//    伪造子域或非 HTTPS 协议一律渲染 blocked 态，且 HTML 全文不输出任何指向未授权外链的 href；
// 6. en / zh-CN / zh-TW 三语对称（zh-TW 零简体残留）、1280/390 响应式与 >=44px 触控目标、Tokens v2 零硬编码十六进制色值，
//    且既有 renderMilestoneCheckoutPage / renderAntiFraudBankVerifyPage 默认调用 100% 向后兼容。

import { describe, expect, it } from 'vitest'
import {
  auditBuyerTemplateHtml,
  BUYER_BANK_VERIFY_STATES,
  BUYER_CHECKOUT_AC_STATES,
  type BuyerCheckoutAcPageInput,
  type BuyerCheckoutAcState,
  DEFAULT_MAX_WIRE_PROOF_BYTES,
  renderAntiFraudBankVerifyPage,
  renderBuyerBankVerifyAcPage,
  renderBuyerCheckoutAcPage,
  renderMilestoneCheckoutPage,
  validateExternalPaymentUrl,
} from '../src/index.ts'

const BASE_CHECKOUT_FIXTURE: BuyerCheckoutAcPageInput = {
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
  piNumber: 'PI-2026-0042',
  versionLabel: 'v2',
  milestoneLabel: 'Stage 1 / 2 · 30% Production Deposit',
  amountDisplay: 'USD 5,220.00',
  remainingValidityLabel: '47:50:00',
  trustBadgeLabel: 'T2 Verified Manufacturer',
  bankWire: {
    bankName: 'Citibank N.A. Hong Kong Branch',
    swiftCode: 'CITIHKHX',
    maskedAccount: '6218 **** **** 8821',
    tailDigits: '8821',
    remittanceRef: 'REF-PI-2026-0042',
    lastLockedLabel: 'Locked 128 days ago (2FA + 24h cooling attested)',
  },
  verifyAccountHref: '/quote/tok_demo_0042/verify-account',
  wireSlipUploadAction: '/_api/payments/wire-slip',
  enabledMethods: ['airwallex', 'paypal', 'bank_wire'],
  pspConnected: true,
  airwallexHostedUrl: 'https://checkout.airwallex.com/pay/sess_demo_0042',
  paypalHostedUrl: 'https://www.paypal.com/checkoutnow?token=EC-DEMO0042',
  returnToCheckoutHref: '/quote/tok_demo_0042/checkout',
  reportMismatchHref: '/report?type=bank-mismatch',
  mismatchReportAction: '/_api/report',
  flaggedReceiptCode: 'FRD-2026-0042-09',
  contactSafeHref: '/inquiry?source=payment-safety',
  wireMemo: 'PI-2026-0042 / 30% Deposit Nordlicht GmbH',
  maxProofBytes: DEFAULT_MAX_WIRE_PROOF_BYTES,
  proofDraft: {
    fileName: 'citibank-tt-slip-0042.pdf',
    fileSizeLabel: '340 KB',
    fileSizeBytes: 348_160,
    mimeType: 'application/pdf',
  },
  pendingReceiptCode: 'WIR-2026-0042-77',
  allowedExternalDomains: ['checkout.airwallex.com', 'trusted-psp.example.com'],
  externalPaymentUrl: 'https://pay.trusted-psp.example.com/invoices/pi-2026-0042',
  externalProviderName: 'Trusted Global PSP',
  externalReturnRef: 'EXT-RET-2026-0042',
  paymentStatusHref: '/quote/tok_demo_0042/payment',
  checkoutHomeHref: '/quote/tok_demo_0042/checkout',
}

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '收银台',
  '结账',
  '账户',
  '账号',
  '转账',
  '停止转账',
  '核验',
  '凭证',
  '上传',
  '预览',
  '失败',
  '未通过',
  '重试',
  '汇款',
  '备注',
  '未连接',
  '跳转',
  '确认',
  '支付机构',
  '卡号',
  '输入',
  '银行',
  '举报',
  '已记录',
  '回执',
  '链接',
  '白名单',
  '阻断',
  '财务',
  '核销',
  '协议',
] as const

function stripNonVisibleCopy(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

function mountCheckoutHtmlInDom(html: string): {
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

describe('QUOTE-PAY-AC-CHECKOUT-STATES (UI-PAY-02) · 13 种付款/核验/水单/外链状态全量覆盖与安全审计', () => {
  it('导出完整 13 态常量与核验 3 态常量，每个 state 均输出专属 H1、唯一主操作按钮、noindex 且 100% 通过 auditBuyerTemplateHtml', () => {
    expect(BUYER_CHECKOUT_AC_STATES).toEqual([
      'pay',
      'air',
      'paypal',
      'verify',
      'mismatch',
      'flagged',
      'wire',
      'prooffail',
      'proof',
      'pending',
      'external',
      'externalreturn',
      'blocked',
    ])
    expect(BUYER_BANK_VERIFY_STATES).toEqual(['verified', 'mismatch', 'flagged'])
    expect(DEFAULT_MAX_WIRE_PROOF_BYTES).toBe(10 * 1024 * 1024)

    const expectedByState: Readonly<
      Record<
        BuyerCheckoutAcState,
        {
          readonly h1Substring: string
          readonly primaryAction: string
        }
      >
    > = {
      pay: { h1Substring: 'Milestone Payment Checkout', primaryAction: 'open-hosted-leave-dialog' },
      air: { h1Substring: 'Confirm Redirect to Airwallex', primaryAction: 'confirm-hosted-redirect' },
      paypal: { h1Substring: 'Confirm Redirect to PayPal', primaryAction: 'confirm-hosted-redirect' },
      verify: { h1Substring: 'Beneficiary Bank Account Verified', primaryAction: 'confirm-verified-return' },
      mismatch: { h1Substring: 'Stop Transfer', primaryAction: 'report-bank-mismatch' },
      flagged: { h1Substring: 'Discrepancy Recorded', primaryAction: 'contact-safe-support' },
      wire: { h1Substring: 'Bank Wire Transfer', primaryAction: 'submit-wire-proof' },
      prooffail: { h1Substring: 'Wire Slip Upload Failed', primaryAction: 'retry-wire-proof' },
      proof: { h1Substring: 'Preview Bank Wire Slip', primaryAction: 'submit-wire-proof' },
      pending: { h1Substring: 'Pending Finance Verification', primaryAction: 'view-pending-status' },
      external: { h1Substring: 'Verified External Payment Link', primaryAction: 'open-external-leave-dialog' },
      externalreturn: { h1Substring: 'Returned from External Payment Provider', primaryAction: 'check-payment-status' },
      blocked: { h1Substring: 'External Payment Link Blocked', primaryAction: 'return-safe-checkout' },
    }

    for (const state of BUYER_CHECKOUT_AC_STATES) {
      const viaAc = renderBuyerCheckoutAcPage({ ...BASE_CHECKOUT_FIXTURE, state })
      const viaCompat = renderMilestoneCheckoutPage({ ...BASE_CHECKOUT_FIXTURE, state })
      expect(viaCompat.html).toBe(viaAc.html)

      expect(viaAc.html).toContain('<meta name="robots" content="noindex, nofollow">')
      expect(viaAc.html).toContain(`data-checkout-state="${state}"`)
      expect(viaAc.html).not.toContain('autocomplete="cc-number"')

      const audit = auditBuyerTemplateHtml(viaAc.html)
      expect(audit.passed, `state=${state} failed audit: ${audit.violations.join('; ')}`).toBe(true)
      expect(audit.thirdPartyScriptCount).toBe(0)

      const { doc } = mountCheckoutHtmlInDom(viaAc.html)
      const h1 = doc.querySelector('main h1')
      expect(h1, `state=${state} missing main h1`).not.toBeNull()
      expect(h1?.textContent).toContain(expectedByState[state].h1Substring)

      const primaryCta = doc.querySelector(`[data-primary-action="${expectedByState[state].primaryAction}"]`)
      expect(primaryCta, `state=${state} missing primary action ${expectedByState[state].primaryAction}`).not.toBeNull()
      expect((primaryCta?.textContent ?? '').trim().length).toBeGreaterThan(0)
    }
  })
})

describe('QUOTE-PAY-AC-CHECKOUT-STATES (UI-PAY-02) · E3-02 托管跳付离站确认 <dialog> 与 B-007 未连接诚实态', () => {
  it('选择 Airwallex 或 PayPal 时弹出原生 <dialog>（含 aria-labelledby、无冗余 role/aria-modal），展示目标域名与“卡号只在支付机构页面输入”，关闭后焦点回到触发按钮', () => {
    const out = renderBuyerCheckoutAcPage({
      ...BASE_CHECKOUT_FIXTURE,
      locale: 'zh-CN',
      state: 'pay',
    })

    expect(out.html).toContain('overscroll-behavior: contain')
    const { doc, runInlineScripts } = mountCheckoutHtmlInDom(out.html)
    runInlineScripts()

    const airTrigger = doc.querySelector<HTMLButtonElement>('#psp-trigger-airwallex')
    const paypalTrigger = doc.querySelector<HTMLButtonElement>('#psp-trigger-paypal')
    const dialog = doc.querySelector<HTMLDialogElement>('#checkout-leave-dialog')
    const cancelBtn = doc.querySelector<HTMLButtonElement>('[data-leave-cancel]')
    const confirmLink = doc.querySelector<HTMLAnchorElement>('[data-leave-confirm]')

    expect(airTrigger).not.toBeNull()
    expect(paypalTrigger).not.toBeNull()
    expect(dialog).not.toBeNull()
    expect(dialog?.hasAttribute('role')).toBe(false)
    expect(dialog?.hasAttribute('aria-modal')).toBe(false)
    expect(dialog?.getAttribute('closedby')).toBe('any')
    expect(dialog?.getAttribute('aria-labelledby')).toBe('checkout-leave-dialog-title')
    expect(dialog?.open).toBe(false)

    // 1. 点击 Airwallex 触发按钮：打开 <dialog>，显示 checkout.airwallex.com 与卡号安全提示；关闭后焦点回到 Airwallex 按钮
    airTrigger?.focus()
    airTrigger?.click()
    expect(dialog?.open).toBe(true)
    expect(dialog?.querySelector('[data-leave-target-domain]')?.textContent).toBe('checkout.airwallex.com')
    expect(dialog?.querySelector('[data-leave-card-notice]')?.textContent).toContain('卡号只在支付机构页面输入')
    expect(confirmLink?.getAttribute('href')).toBe('https://checkout.airwallex.com/pay/sess_demo_0042')

    cancelBtn?.click()
    expect(dialog?.open).toBe(false)
    expect(dialog?.returnValue).toBe('')
    expect(doc.activeElement).toBe(airTrigger)

    // 2. 点击 PayPal 触发按钮：打开 <dialog>，动态切换域名为 www.paypal.com；关闭后焦点回到 PayPal 按钮
    paypalTrigger?.focus()
    paypalTrigger?.click()
    expect(dialog?.open).toBe(true)
    expect(dialog?.querySelector('[data-leave-target-domain]')?.textContent).toBe('www.paypal.com')
    expect(dialog?.querySelector('[data-leave-card-notice]')?.textContent).toContain('卡号只在支付机构页面输入')
    expect(confirmLink?.getAttribute('href')).toBe('https://www.paypal.com/checkoutnow?token=EC-DEMO0042')

    cancelBtn?.click()
    expect(dialog?.open).toBe(false)
    expect(doc.activeElement).toBe(paypalTrigger)
  })

  it('state="air" 与 state="paypal" 初始化自动打开对应离站确认 <dialog>，关闭后焦点回到对应支付通道触发按钮', () => {
    for (const [state, expectedDomain, triggerSelector] of [
      ['air', 'checkout.airwallex.com', '#psp-trigger-airwallex'],
      ['paypal', 'www.paypal.com', '#psp-trigger-paypal'],
    ] as const) {
      const out = renderBuyerCheckoutAcPage({
        ...BASE_CHECKOUT_FIXTURE,
        locale: 'en',
        state,
      })
      const { doc, runInlineScripts } = mountCheckoutHtmlInDom(out.html)
      runInlineScripts()

      const dialog = doc.querySelector<HTMLDialogElement>('#checkout-leave-dialog')
      const trigger = doc.querySelector<HTMLButtonElement>(triggerSelector)
      const cancelBtn = doc.querySelector<HTMLButtonElement>('[data-leave-cancel]')

      expect(dialog?.open).toBe(true)
      expect(dialog?.querySelector('[data-leave-target-domain]')?.textContent).toBe(expectedDomain)
      expect(dialog?.querySelector('[data-leave-card-notice]')?.textContent).toContain('Card numbers are entered only on the licensed payment provider')

      cancelBtn?.click()
      expect(dialog?.open).toBe(false)
      expect(doc.activeElement).toBe(trigger)
    }
  })

  it('B-007 无支付通道凭据时，跳付按钮诚实显示“支付通道未连接”并禁用外跳，仅开放银行转账核验与水单前端校验', () => {
    for (const [locale, expectedUnconnectedLabel] of [
      ['zh-CN', '支付通道未连接'],
      ['zh-TW', '支付通道未連接'],
      ['en', 'Payment channel not connected'],
    ] as const) {
      const out = renderBuyerCheckoutAcPage({
        ...BASE_CHECKOUT_FIXTURE,
        locale,
        state: 'pay',
        pspConnected: false,
      })

      expect(out.html).toContain(expectedUnconnectedLabel)
      expect(out.html).not.toContain('checkout.airwallex.com/pay/sess_demo_0042')
      expect(out.html).not.toContain('www.paypal.com/checkoutnow')

      const { doc } = mountCheckoutHtmlInDom(out.html)
      const airBtn = doc.querySelector<HTMLButtonElement>('#psp-trigger-airwallex')
      const paypalBtn = doc.querySelector<HTMLButtonElement>('#psp-trigger-paypal')
      expect(airBtn?.disabled).toBe(true)
      expect(airBtn?.getAttribute('data-psp-unconnected')).toBe('true')
      expect(airBtn?.textContent).toContain(expectedUnconnectedLabel)
      expect(paypalBtn?.disabled).toBe(true)
      expect(paypalBtn?.getAttribute('data-psp-unconnected')).toBe('true')
      expect(paypalBtn?.textContent).toContain(expectedUnconnectedLabel)

      // 银行转账核验入口与水单前端上传校验依然正常开放
      const verifyLink = doc.querySelector<HTMLAnchorElement>('[data-verify-account-link]')
      expect(verifyLink?.getAttribute('href')).toBe('/quote/tok_demo_0042/verify-account')
      const fileInput = doc.querySelector<HTMLInputElement>('#wire-slip-file')
      expect(fileInput).not.toBeNull()
      expect(fileInput?.disabled).toBe(false)
      expect(fileInput?.getAttribute('accept')).toBe('image/*,application/pdf')
    }
  })
})

describe('QUOTE-PAY-AC-CHECKOUT-STATES (UI-PAY-02) · 防诈骗银行收款核验三态（verify / mismatch / flagged）', () => {
  it('verified（一致）、mismatch（不一致：停止转账 + 举报）、flagged（已记录差异并阻断继续汇款）三态语义与操作边界严密', () => {
    // 1. verified / verify 一致态
    const verifiedOut = renderBuyerBankVerifyAcPage({
      locale: 'zh-CN',
      themePreset: 'industrial-catalog',
      brandName: 'LUMENPRO LIGHTING',
      legalEntityName: '深圳明光光电有限公司',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      depositAmount: 'USD 5,220.00',
      bankName: '花旗银行香港分行',
      swiftCode: 'CITIHKHX',
      maskedAccount: '6218 **** **** 8821',
      tailDigits: '8821',
      lastLockedLabel: '128 天前锁定（2FA + 24h 冷静期存证）',
      returnToCheckoutHref: '/quote/tok_demo_0042/checkout?state=wire',
      reportMismatchHref: '/quote/tok_demo_0042/verify-account?state=mismatch',
      verifyState: 'verified',
    })
    expect(verifiedOut.pageId).toBe('P03_ANTIFRAUD_BANK_VERIFY')
    expect(verifiedOut.html).toContain('data-checkout-state="verify"')
    expect(verifiedOut.html).toContain('6218 **** **** 8821')
    expect(verifiedOut.html).toContain('/quote/tok_demo_0042/checkout?state=wire')
    expect(auditBuyerTemplateHtml(verifiedOut.html).passed).toBe(true)

    const viaCompatVerify = renderAntiFraudBankVerifyPage({
      locale: 'zh-CN',
      themePreset: 'industrial-catalog',
      brandName: 'LUMENPRO LIGHTING',
      legalEntityName: '深圳明光光电有限公司',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      depositAmount: 'USD 5,220.00',
      bankName: '花旗银行香港分行',
      swiftCode: 'CITIHKHX',
      maskedAccount: '6218 **** **** 8821',
      tailDigits: '8821',
      lastLockedLabel: '128 天前锁定（2FA + 24h 冷静期存证）',
      returnToCheckoutHref: '/quote/tok_demo_0042/checkout?state=wire',
      reportMismatchHref: '/quote/tok_demo_0042/verify-account?state=mismatch',
      verifyState: 'verified',
    })
    expect(viaCompatVerify.html).toBe(verifiedOut.html)

    // 2. mismatch 不一致态：醒目“停止转账（Stop Transfer）”警示 + 安全举报入口，阻断继续汇款
    const mismatchCn = renderBuyerCheckoutAcPage({ ...BASE_CHECKOUT_FIXTURE, locale: 'zh-CN', state: 'mismatch' })
    const mismatchEn = renderBuyerCheckoutAcPage({ ...BASE_CHECKOUT_FIXTURE, locale: 'en', state: 'mismatch' })
    expect(mismatchCn.html).toContain('停止转账')
    expect(mismatchEn.html).toContain('Stop Transfer')

    const { doc: mismatchDoc } = mountCheckoutHtmlInDom(mismatchCn.html)
    const stopAlert = mismatchDoc.querySelector('[data-stop-transfer-alert="true"]')
    expect(stopAlert).not.toBeNull()
    expect(stopAlert?.getAttribute('role')).toBe('alert')
    expect(stopAlert?.textContent).toContain('停止转账')
    expect(mismatchDoc.querySelector('form[data-mismatch-report-form]')).not.toBeNull()
    expect(mismatchDoc.querySelector('[data-primary-action="confirm-verified-return"]')).toBeNull()
    expect(mismatchDoc.querySelector('#wire-slip-file')).toBeNull()

    // 3. flagged 已记录差异态：展示差异已记录回执，并阻断继续汇款账号与付款入口展示
    const flaggedOut = renderBuyerCheckoutAcPage({
      ...BASE_CHECKOUT_FIXTURE,
      locale: 'zh-CN',
      state: 'flagged',
      flaggedReceiptCode: 'FRD-2026-8899',
    })
    expect(flaggedOut.html).toContain('FRD-2026-8899')
    // 阻断继续汇款展示：不暴露银行汇款账号、SWIFT、水单上传与跳付触发器
    expect(flaggedOut.html).not.toContain('6218 **** **** 8821')
    expect(flaggedOut.html).not.toContain('CITIHKHX')
    expect(flaggedOut.html).not.toContain('wire-slip-file')
    expect(flaggedOut.html).not.toContain('psp-trigger-airwallex')

    const { doc: flaggedDoc } = mountCheckoutHtmlInDom(flaggedOut.html)
    expect(flaggedDoc.querySelector('[data-flagged-receipt-code]')?.textContent?.trim()).toBe('FRD-2026-8899')
    expect(flaggedDoc.querySelector('[role="status"]')?.textContent).toContain('FRD-2026-8899')
  })
})

describe('QUOTE-PAY-AC-CHECKOUT-STATES (UI-PAY-02) · P05 银行水单上传、预览、大小/类型校验与 prooffail 保留已填附言', () => {
  it('服务端渲染 prooffail / proof / pending：文件输入带 accept="image/*,application/pdf" 与 capture="environment"，prooffail 完整保留汇款附言并提供重试', () => {
    const memoText = 'PI-2026-0042 / 30% Deposit Nordlicht · SWIFT MT103 #99812'
    const failOut = renderBuyerCheckoutAcPage({
      ...BASE_CHECKOUT_FIXTURE,
      locale: 'zh-CN',
      state: 'prooffail',
      wireMemo: memoText,
      proofErrorReason: 'size_exceeded',
    })

    expect(failOut.html).toContain('data-checkout-state="prooffail"')
    const { doc: failDoc } = mountCheckoutHtmlInDom(failOut.html)
    const fileInput = failDoc.querySelector<HTMLInputElement>('#wire-slip-file')
    expect(fileInput).not.toBeNull()
    expect(fileInput?.getAttribute('accept')).toBe('image/*,application/pdf')
    expect(fileInput?.getAttribute('capture')).toBe('environment')

    const memoInput = failDoc.querySelector<HTMLInputElement>('#wire-remittance-memo')
    expect(memoInput).not.toBeNull()
    expect(memoInput?.value).toBe(memoText)

    const errPanel = failDoc.querySelector<HTMLElement>('[data-wire-error-panel]')
    expect(errPanel).not.toBeNull()
    expect(errPanel?.hidden).toBe(false)
    expect(errPanel?.getAttribute('role')).toBe('alert')
    expect(failDoc.querySelector('[data-wire-retry-submit="true"]')).not.toBeNull()

    // proof 预览就绪态
    const proofOut = renderBuyerCheckoutAcPage({
      ...BASE_CHECKOUT_FIXTURE,
      locale: 'zh-CN',
      state: 'proof',
      wireMemo: memoText,
    })
    const { doc: proofDoc } = mountCheckoutHtmlInDom(proofOut.html)
    const previewPanel = proofDoc.querySelector<HTMLElement>('[data-wire-preview-panel]')
    expect(previewPanel?.hidden).toBe(false)
    expect(previewPanel?.textContent).toContain('citibank-tt-slip-0042.pdf')
    expect(proofDoc.querySelector<HTMLInputElement>('#wire-remittance-memo')?.value).toBe(memoText)

    // pending 已提交待核销态
    const pendingOut = renderBuyerCheckoutAcPage({
      ...BASE_CHECKOUT_FIXTURE,
      locale: 'zh-CN',
      state: 'pending',
      wireMemo: memoText,
      pendingReceiptCode: 'WIR-2026-0042-99',
    })
    const { doc: pendingDoc } = mountCheckoutHtmlInDom(pendingOut.html)
    expect(pendingDoc.querySelector('[data-pending-receipt-code]')?.textContent?.trim()).toBe('WIR-2026-0042-99')
    expect(pendingDoc.querySelector('[data-submitted-wire-memo]')?.textContent).toContain(memoText)
  })

  it('客户端交互校验：文件大小超过上限或非白名单类型时停在 prooffail、阻止表单提交并完整保留买家刚填写的汇款附言，改选合规水单后进入 proof 预览', () => {
    const out = renderBuyerCheckoutAcPage({
      ...BASE_CHECKOUT_FIXTURE,
      locale: 'zh-CN',
      state: 'wire',
      wireMemo: '',
      maxProofBytes: 5 * 1024 * 1024, // 5 MB 上限
    })

    const { doc, runInlineScripts } = mountCheckoutHtmlInDom(out.html)
    runInlineScripts()

    const root = doc.querySelector<HTMLElement>('[data-checkout-ac-root]')
    const form = doc.querySelector<HTMLFormElement>('form[data-wire-proof-form]')
    const fileInput = doc.querySelector<HTMLInputElement>('#wire-slip-file')
    const memoInput = doc.querySelector<HTMLInputElement>('#wire-remittance-memo')
    const errPanel = doc.querySelector<HTMLElement>('[data-wire-error-panel]')
    const previewPanel = doc.querySelector<HTMLElement>('[data-wire-preview-panel]')

    expect(root?.getAttribute('data-checkout-state')).toBe('wire')
    expect(memoInput).not.toBeNull()
    expect(fileInput).not.toBeNull()

    // 买家先在页面上填写汇款附言
    const liveTypedMemo = 'INV-PI-2026-0042 · Buyer Remittance Note Keep Me!'
    if (memoInput) {
      memoInput.value = liveTypedMemo
      memoInput.dispatchEvent(new Event('input', { bubbles: true }))
    }

    // 1. 选择超过 5MB 上限的文件（8MB）：必须进入 prooffail 态且完整保留已填附言
    const oversizedFile = new File(['x'], 'oversized-bank-photo.jpg', { type: 'image/jpeg' })
    Object.defineProperty(oversizedFile, 'size', { value: 8 * 1024 * 1024 })
    if (fileInput) {
      Object.defineProperty(fileInput, 'files', { value: [oversizedFile], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    }

    expect(root?.getAttribute('data-checkout-state')).toBe('prooffail')
    expect(errPanel?.hidden).toBe(false)
    expect(previewPanel?.hidden).toBe(true)
    expect(fileInput?.getAttribute('aria-invalid')).toBe('true')
    expect(memoInput?.value).toBe(liveTypedMemo)

    // 处于 prooffail 时点击提交必须被前端拦截（defaultPrevented === true），且附言依旧保留
    const blockedSubmit = new Event('submit', { bubbles: true, cancelable: true })
    form?.dispatchEvent(blockedSubmit)
    expect(blockedSubmit.defaultPrevented).toBe(true)
    expect(memoInput?.value).toBe(liveTypedMemo)

    // 2. 选择非白名单可执行文件：同样停在 prooffail 且保留已填附言
    const badTypeFile = new File(['MZ'], 'malicious.exe', { type: 'application/x-msdownload' })
    if (fileInput) {
      Object.defineProperty(fileInput, 'files', { value: [badTypeFile], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    }
    expect(root?.getAttribute('data-checkout-state')).toBe('prooffail')
    expect(errPanel?.hidden).toBe(false)
    expect(memoInput?.value).toBe(liveTypedMemo)

    // 3. 重新选择合法 PDF 水单（300KB）：进入 proof 上传前预览态，错误清除，附言依然完整保留
    const validPdf = new File(['%PDF-1.7'], 'valid-tt-receipt.pdf', { type: 'application/pdf' })
    Object.defineProperty(validPdf, 'size', { value: 300 * 1024 })
    if (fileInput) {
      Object.defineProperty(fileInput, 'files', { value: [validPdf], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    }
    expect(root?.getAttribute('data-checkout-state')).toBe('proof')
    expect(errPanel?.hidden).toBe(true)
    expect(previewPanel?.hidden).toBe(false)
    expect(previewPanel?.textContent).toContain('valid-tt-receipt.pdf')
    expect(fileInput?.getAttribute('aria-invalid')).toBe('false')
    expect(memoInput?.value).toBe(liveTypedMemo)
  })
})

describe('QUOTE-PAY-AC-CHECKOUT-STATES (UI-PAY-02) · 外部白名单链接守卫（external / externalreturn / blocked）', () => {
  it('validateExternalPaymentUrl 严格校验 HTTPS 与商户白名单域名（防前缀/后缀子域欺骗、防 HTTP 降级、防空白名单）', () => {
    const allowlist = ['trusted-psp.example.com', 'checkout.airwallex.com']

    expect(validateExternalPaymentUrl('https://trusted-psp.example.com/pay/42', allowlist).allowed).toBe(true)
    expect(validateExternalPaymentUrl('https://pay.trusted-psp.example.com/pay/42', allowlist)).toMatchObject({
      allowed: true,
      hostname: 'pay.trusted-psp.example.com',
      matchedDomain: 'trusted-psp.example.com',
    })

    // 越权域名、子域欺骗、非 HTTPS、无白名单全部拒绝
    expect(validateExternalPaymentUrl('https://trusted-psp.example.com/pay/42', []).allowed).toBe(false)
    expect(validateExternalPaymentUrl('https://trusted-psp.example.com/pay/42', undefined).allowed).toBe(false)
    expect(validateExternalPaymentUrl('http://pay.trusted-psp.example.com/pay/42', allowlist)).toMatchObject({
      allowed: false,
      reason: 'insecure_protocol',
    })
    expect(validateExternalPaymentUrl('https://trusted-psp.example.com.attacker.invalid/pay/42', allowlist)).toMatchObject({
      allowed: false,
      reason: 'domain_not_allowlisted',
    })
    expect(validateExternalPaymentUrl('https://faketrusted-psp.example.com/pay/42', allowlist)).toMatchObject({
      allowed: false,
      reason: 'domain_not_allowlisted',
    })
    expect(validateExternalPaymentUrl('javascript:alert(1)', allowlist).allowed).toBe(false)
  })

  it('无白名单、越权域名或 HTTP 不安全链接时，即使请求 state="external" 也强制渲染 blocked 态，且整页 HTML 严禁输出任何外链 href', () => {
    const unauthorizedCases: readonly {
      readonly label: string
      readonly input: BuyerCheckoutAcPageInput
      readonly forbiddenUrlSubstring: string
    }[] = [
      {
        label: '无白名单（allowedExternalDomains 为空数组）',
        input: {
          ...BASE_CHECKOUT_FIXTURE,
          state: 'external',
          allowedExternalDomains: [],
          externalPaymentUrl: 'https://pay.unlisted-gateway.example/pay/0042',
        },
        forbiddenUrlSubstring: 'unlisted-gateway.example',
      },
      {
        label: '未传白名单（allowedExternalDomains 为 undefined）',
        input: {
          ...BASE_CHECKOUT_FIXTURE,
          state: 'external',
          allowedExternalDomains: undefined,
          externalPaymentUrl: 'https://pay.no-allowlist.example/pay/0042',
        },
        forbiddenUrlSubstring: 'no-allowlist.example',
      },
      {
        label: '目标域名不在商户白名单内（含前缀伪造欺骗）',
        input: {
          ...BASE_CHECKOUT_FIXTURE,
          state: 'external',
          allowedExternalDomains: ['trusted-psp.example.com'],
          externalPaymentUrl: 'https://trusted-psp.example.com.phishing.invalid/steal/0042',
        },
        forbiddenUrlSubstring: 'phishing.invalid',
      },
      {
        label: '非 HTTPS 协议降级链接',
        input: {
          ...BASE_CHECKOUT_FIXTURE,
          state: 'external',
          allowedExternalDomains: ['trusted-psp.example.com'],
          externalPaymentUrl: 'http://pay.trusted-psp.example.com/insecure/0042',
        },
        forbiddenUrlSubstring: 'http://pay.trusted-psp.example.com',
      },
      {
        label: '显式 state="blocked" 传入恶意链接',
        input: {
          ...BASE_CHECKOUT_FIXTURE,
          state: 'blocked',
          externalPaymentUrl: 'https://rogue-checkout.invalid/collect-card',
        },
        forbiddenUrlSubstring: 'rogue-checkout.invalid',
      },
    ]

    for (const c of unauthorizedCases) {
      const out = renderBuyerCheckoutAcPage(c.input)
      expect(out.html, `${c.label} must render blocked state`).toContain('data-checkout-state="blocked"')
      expect(out.html, `${c.label} leaked unauthorized URL substring`).not.toContain(c.forbiddenUrlSubstring)

      const { doc } = mountCheckoutHtmlInDom(out.html)
      const allAnchors = [...doc.querySelectorAll<HTMLAnchorElement>('[href]')]
      for (const a of allAnchors) {
        const href = a.getAttribute('href') ?? ''
        expect(href, `${c.label} output external href: ${href}`).not.toMatch(/^(?:https?:)?\/\//i)
      }
      const allForms = [...doc.querySelectorAll<HTMLFormElement>('form[action]')]
      for (const f of allForms) {
        const action = f.getAttribute('action') ?? ''
        expect(action, `${c.label} output external form action: ${action}`).not.toMatch(/^(?:https?:)?\/\//i)
      }
    }
  })

  it('白名单校验通过时渲染 external 离站确认，支付机构回跳渲染 externalreturn 状态回执', () => {
    const extOut = renderBuyerCheckoutAcPage({
      ...BASE_CHECKOUT_FIXTURE,
      locale: 'zh-CN',
      state: 'external',
      allowedExternalDomains: ['trusted-psp.example.com'],
      externalPaymentUrl: 'https://pay.trusted-psp.example.com/invoices/pi-2026-0042',
    })
    expect(extOut.html).toContain('data-checkout-state="external"')
    expect(extOut.html).toContain('pay.trusted-psp.example.com')
    expect(extOut.html).toContain('卡号只在支付机构页面输入')

    const { doc: extDoc, runInlineScripts } = mountCheckoutHtmlInDom(extOut.html)
    runInlineScripts()
    const extTrigger = extDoc.querySelector<HTMLButtonElement>('#external-pay-trigger')
    const dialog = extDoc.querySelector<HTMLDialogElement>('#checkout-leave-dialog')
    const cancelBtn = extDoc.querySelector<HTMLButtonElement>('[data-leave-cancel]')
    extTrigger?.focus()
    extTrigger?.click()
    expect(dialog?.open).toBe(true)
    expect(dialog?.querySelector('[data-leave-target-domain]')?.textContent).toBe('pay.trusted-psp.example.com')
    cancelBtn?.click()
    expect(dialog?.open).toBe(false)
    expect(extDoc.activeElement).toBe(extTrigger)

    const retOut = renderBuyerCheckoutAcPage({
      ...BASE_CHECKOUT_FIXTURE,
      locale: 'zh-CN',
      state: 'externalreturn',
      externalReturnRef: 'PSP-CALLBACK-8842',
    })
    expect(retOut.html).toContain('data-checkout-state="externalreturn"')
    const { doc: retDoc } = mountCheckoutHtmlInDom(retOut.html)
    expect(retDoc.querySelector('[data-external-return-ref]')?.textContent?.trim()).toBe('PSP-CALLBACK-8842')
    expect(retDoc.querySelector('[role="status"]')?.textContent).toContain('PSP-CALLBACK-8842')
  })
})

describe('QUOTE-PAY-AC-CHECKOUT-STATES (UI-PAY-02) · 三语对称、390/1280 响应式、Tokens v2 与既有模板 100% 向后兼容', () => {
  it('en / zh-CN / zh-TW 三语 13 态全量对称，zh-TW 零简体残留，具备 1280/390 响应式与 >=44px 触控目标且零硬编码色值', () => {
    for (const state of BUYER_CHECKOUT_AC_STATES) {
      const en = renderBuyerCheckoutAcPage({ ...BASE_CHECKOUT_FIXTURE, locale: 'en', state })
      const cn = renderBuyerCheckoutAcPage({ ...BASE_CHECKOUT_FIXTURE, locale: 'zh-CN', state })
      const tw = renderBuyerCheckoutAcPage({
        ...BASE_CHECKOUT_FIXTURE,
        locale: 'zh-TW',
        brandName: '明光光電',
        legalEntityName: '明光光電股份有限公司',
        companyAddress: '台灣台北市內湖區瑞光路 88 號',
        milestoneLabel: '第 1 / 2 期 · 30% 生產訂金',
        trustBadgeLabel: 'T2 核驗製造商',
        bankWire: {
          bankName: '花旗銀行香港分行',
          swiftCode: 'CITIHKHX',
          maskedAccount: '6218 **** **** 8821',
          tailDigits: '8821',
          remittanceRef: 'REF-PI-2026-0042',
          lastLockedLabel: '128 天前鎖定（2FA + 24 小時冷靜期存證）',
        },
        externalProviderName: '官方核准支付服務商',
        state,
      })

      expect(en.html).toContain('<html lang="en" dir="ltr"')
      expect(cn.html).toContain('<html lang="zh-CN" dir="ltr"')
      expect(tw.html).toContain('<html lang="zh-TW" dir="ltr"')

      const enH1 = mountCheckoutHtmlInDom(en.html).doc.querySelector('main h1')?.textContent
      const cnH1 = mountCheckoutHtmlInDom(cn.html).doc.querySelector('main h1')?.textContent
      const twH1 = mountCheckoutHtmlInDom(tw.html).doc.querySelector('main h1')?.textContent
      expect(enH1).not.toBe(cnH1)
      expect(twH1).not.toBe(enH1)
      expect(twH1).not.toBe(cnH1)

      const visibleTw = stripNonVisibleCopy(tw.html)
      for (const bad of SIMPLIFIED_RESIDUE_IN_ZHTW) {
        expect(visibleTw, `zh-TW state=${state} has Simplified residue: ${bad}`).not.toContain(bad)
      }

      expect(en.html).toContain('--bt-container-max: 1280px')
      expect(en.html).toContain('--bt-target-min: 44px')
      expect(en.html).not.toContain('100vw')

      const extraStyleMatch = /\/\* quote-ac-checkout-css-start \*\/([\s\S]*?)\/\* quote-ac-checkout-css-end \*\//.exec(en.html)
      expect(extraStyleMatch, `state=${state} missing quote-ac-checkout scoped CSS`).not.toBeNull()
      expect(extraStyleMatch?.[1] ?? '').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })

  it('未传新状态参数时，renderMilestoneCheckoutPage 与 renderAntiFraudBankVerifyPage 100% 保持既有 P02 / P03 输出与视觉基线兼容', () => {
    const legacyCheckout = renderMilestoneCheckoutPage({
      locale: 'en',
      themePreset: 'industrial-catalog',
      brandName: 'LUMENPRO LIGHTING',
      legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      milestoneLabel: '30% Deposit',
      amountDisplay: 'USD 4,500.00',
      remainingValidityLabel: '47:50:00',
      trustBadgeLabel: 'T2 Verified',
      bankWire: {
        bankName: 'Citibank HK',
        swiftCode: 'CITIHKHX',
        maskedAccount: '6218 **** **** 8821',
        tailDigits: '8821',
        remittanceRef: 'REF-PI20260042',
      },
      verifyAccountHref: '/verify/pi-2026-0042',
      wireSlipUploadAction: '/api/pay/slip',
    })

    expect(legacyCheckout.pageId).toBe('P02_MILESTONE_CHECKOUT')
    expect(legacyCheckout.figmaNodeId).toBe('45:119')
    expect(legacyCheckout.html).toContain('PCI-DSS Zero Card-Handling Guarantee')
    expect(legacyCheckout.html).toContain('Airwallex Hosted Checkout (Apple Pay / Card)')
    expect(auditBuyerTemplateHtml(legacyCheckout.html).passed).toBe(true)

    const legacyVerify = renderAntiFraudBankVerifyPage({
      locale: 'en',
      themePreset: 'industrial-catalog',
      brandName: 'LUMENPRO LIGHTING',
      legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
      piNumber: 'PI-2026-0042',
      versionLabel: 'v2',
      depositAmount: 'USD 4,500.00',
      bankName: 'Citibank HK',
      swiftCode: 'CITIHKHX',
      maskedAccount: '6218 **** **** 8821',
      tailDigits: '8821',
      lastLockedLabel: 'Locked 128 days ago',
      returnToCheckoutHref: '/pay/pi-2026-0042',
      reportMismatchHref: '/report-bank-mismatch',
    })

    expect(legacyVerify.pageId).toBe('P03_ANTIFRAUD_BANK_VERIFY')
    expect(legacyVerify.figmaNodeId).toBe('45:191')
    expect(legacyVerify.html).toContain('Platform Attestation Verified')
    expect(legacyVerify.html).toContain('Digits Match — Return to Checkout')
    expect(auditBuyerTemplateHtml(legacyVerify.html).passed).toBe(true)
  })
})
