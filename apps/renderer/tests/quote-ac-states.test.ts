// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// QUOTE-PAY-AC-QUOTE-STATES (UI-PAY-01 / P1) 独立验收锁定测试（J2-03 TDD 测试先行）。
// 覆盖：
// 1. 7 种报价状态（open / accept_confirm / revision_form / revision_recorded / superseded / expired / revoked）
//    各自的 H1 文案、主操作按钮（[data-primary-action]）、<meta name="robots" content="noindex, nofollow">；
// 2. 接受确认原生 <dialog>（MWG dialog + light-dismiss-a-dialog：无冗余 role="dialog"/aria-modal、含 closedby="any"、
//    aria-labelledby、版本号/金额/条款摘要、确认后切换进入 PI 状态、取消/关闭后焦点回到触发按钮）；
// 3. 修订表单（数量 / 交期 / 备注三类字段 + aria-invalid="false" 初始可访问状态）与 revision_recorded 回执号展示；
// 4. superseded 清晰展示“已被 vN 取代”并指向最新版链接，不渲染过期版本的接受/付款按钮；
// 5. expired 与 revoked 中性安全页：HTML 全文（含 title / meta description / body / 属性 / 脚本）严禁泄露任何金额与 SKU，
//    仅提供“安全联系供应商（contactsafe）”主操作入口；
// 6. variant: 'sample' 样品单简化版式与 qpdf / qpdfcn / pipdf A4 打印预览（@media print、210mm A4 宽度、平台核验二维码占位）；
// 7. en / zh-CN / zh-TW 三语对称文案（zh-TW 零简体残留）、390/1280 响应式与 >=44px 触控目标、Tokens v2 零硬编码色值、
//    100% 通过 auditBuyerTemplateHtml，且既有 renderBuyerQuotePiPage 默认调用 100% 向后兼容。

import { describe, expect, it } from 'vitest'
import {
  auditBuyerTemplateHtml,
  BUYER_QUOTE_AC_STATES,
  BUYER_QUOTE_PRINT_MODES,
  type BuyerQuoteAcPageInput,
  type BuyerQuoteAcState,
  renderBuyerQuoteAcPage,
  renderBuyerQuotePiPage,
} from '../src/index.ts'

const BASE_QUOTE_FIXTURE: BuyerQuoteAcPageInput = {
  locale: 'en',
  themePreset: 'industrial-catalog',
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  companyAddress: 'No. 88 Industrial Rd, Shenzhen, China',
  contactEmail: 'sales@lumenpro.example.com',
  basketCount: 2,
  includeStickyMobileBar: true,
  whatsappHref: 'https://wa.me/8613800000000',
  reportSiteHref: '/report',
  quoteNo: 'QT-2026-0042',
  piNumber: 'PI-2026-0042',
  versionLabel: 'v2',
  buyerCompany: 'Nordlicht Industrietechnik GmbH',
  trustBadgeLabel: 'T2 Verified Manufacturer',
  incoterms: 'FOB Shenzhen',
  currency: 'USD',
  validUntil: '2026-12-31',
  termsSummary: '30% deposit before tooling, 70% balance prior to vessel loading · 25-day production lead time.',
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
  grandTotal: 'USD 17,400.00',
  milestones: [
    { index: 1, totalMilestones: 2, title: '30% Production Deposit', percentage: 30, amount: 'USD 5,220.00', status: 'due' },
    { index: 2, totalMilestones: 2, title: '70% Balance Before Shipment', percentage: 70, amount: 'USD 12,180.00', status: 'upcoming' },
  ],
  checkoutHref: '/quote/tok_demo_0042/checkout',
  pdfHref: '/quote/tok_demo_0042?print=qpdf',
  revisionActionHref: '/quote/tok_demo_0042?state=revision_form',
  revisionFormAction: '/_api/quote/tok_demo_0042/revision',
  revisionReceiptCode: 'REV-2026-0042-01',
  supersededByVersion: 'v3',
  latestQuoteHref: '/quote/tok_demo_0042_v3',
  contactSafeHref: '/inquiry?source=quote-contactsafe',
  openQuoteHref: '/quote/tok_demo_0042',
  verificationCode: 'VRF-QT-2026-0042-V2',
  verificationPath: '/_api/invoice-verify/VRF-QT-2026-0042-V2',
}

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '报价单',
  '形式发票',
  '样品单',
  '修订',
  '申请',
  '已记录',
  '回执编号',
  '已被',
  '过期',
  '有效期至',
  '撤回',
  '链接',
  '安全联系供应商',
  '数量',
  '交期',
  '备注',
  '确认',
  '打印预览',
  '条款摘要',
  '总计',
  '单价',
  '里程碑',
  '定金',
  '二维码',
  '平台核验',
] as const

function stripNonVisibleCopy(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

function mountQuoteHtmlInDom(html: string): {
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

describe('QUOTE-PAY-AC-QUOTE-STATES (UI-PAY-01) · 7 种状态 H1、主操作按钮、noindex 与安全审计', () => {
  it('导出完整 7 态常量与 3 种打印模式，每个 state 均输出专属 H1、唯一主操作按钮、noindex 且通过 auditBuyerTemplateHtml', () => {
    expect(BUYER_QUOTE_AC_STATES).toEqual(['open', 'accept_confirm', 'revision_form', 'revision_recorded', 'superseded', 'expired', 'revoked'])
    expect(BUYER_QUOTE_PRINT_MODES).toEqual(['qpdf', 'qpdfcn', 'pipdf'])

    const expectedByState: Readonly<
      Record<
        BuyerQuoteAcState,
        {
          readonly h1Substring: string
          readonly primaryAction: string
        }
      >
    > = {
      open: { h1Substring: 'Online Quotation & Proforma Invoice', primaryAction: 'accept-quote' },
      accept_confirm: { h1Substring: 'Confirm Quotation Acceptance', primaryAction: 'accept-quote' },
      revision_form: { h1Substring: 'Request Quotation Revision', primaryAction: 'submit-revision' },
      revision_recorded: { h1Substring: 'Revision Request Recorded', primaryAction: 'back-to-quote' },
      superseded: { h1Substring: 'Superseded by v3', primaryAction: 'open-latest-version' },
      expired: { h1Substring: 'Quotation Validity Expired', primaryAction: 'contact-safe' },
      revoked: { h1Substring: 'Quotation Link Withdrawn', primaryAction: 'contact-safe' },
    }

    for (const state of BUYER_QUOTE_AC_STATES) {
      const viaAc = renderBuyerQuoteAcPage({ ...BASE_QUOTE_FIXTURE, state })
      const viaCompat = renderBuyerQuotePiPage({ ...BASE_QUOTE_FIXTURE, state })
      expect(viaCompat.html).toBe(viaAc.html)

      expect(viaAc.html).toContain('<meta name="robots" content="noindex, nofollow">')
      expect(viaAc.html).toContain(`data-quote-state="${state}"`)

      const audit = auditBuyerTemplateHtml(viaAc.html)
      expect(audit.passed, `state=${state} failed audit: ${audit.violations.join('; ')}`).toBe(true)
      expect(audit.thirdPartyScriptCount).toBe(0)

      const { doc } = mountQuoteHtmlInDom(viaAc.html)
      const h1 = doc.querySelector('main h1')
      expect(h1, `state=${state} missing main h1`).not.toBeNull()
      expect(h1?.textContent).toContain(expectedByState[state].h1Substring)

      const primaryCta = doc.querySelector(`[data-primary-action="${expectedByState[state].primaryAction}"]`)
      expect(primaryCta, `state=${state} missing primary action ${expectedByState[state].primaryAction}`).not.toBeNull()
      expect((primaryCta?.textContent ?? '').trim().length).toBeGreaterThan(0)
    }
  })

  it('失效隐私保护红线：expired 与 revoked 状态在传入完整报价夹具时，HTML 全文严禁泄露任何金额或 SKU，且仅提供安全联系供应商入口', () => {
    const forbiddenTokens = [
      'HB-150W-PRO',
      'DL-12W-ARC',
      '150W UFO High Bay',
      '12W Architectural Downlight',
      '17,400',
      '17400',
      '15,000',
      '15000',
      '2,400',
      '2400',
      '5,220',
      '5220',
      '12,180',
      '12180',
      '75.00',
      '24.00',
      'Nordlicht Industrietechnik GmbH',
    ]

    for (const state of ['expired', 'revoked'] as const) {
      for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
        const out = renderBuyerQuoteAcPage({
          ...BASE_QUOTE_FIXTURE,
          locale,
          state,
        })

        for (const secret of forbiddenTokens) {
          expect(out.html, `state=${state} locale=${locale} leaked sensitive token: ${secret}`).not.toContain(secret)
        }

        // 中性措辞，不出现违规/欺诈等指控字眼，也不出现接受或支付按钮
        expect(out.html).not.toMatch(/fraud|scam|illegal|violation|违规|欺诈|違規|詐欺/i)
        expect(out.html).not.toContain('data-quote-accept-trigger')
        expect(out.html).not.toContain('data-pi-checkout-cta')

        const { doc } = mountQuoteHtmlInDom(out.html)
        const ctas = doc.querySelectorAll('main a.bt-btn, main button.bt-btn')
        expect(ctas.length).toBe(1)
        const onlyCta = ctas[0]
        expect(onlyCta?.getAttribute('data-contact-safe-cta')).toBe('true')
        expect(onlyCta?.getAttribute('href')).toBe('/inquiry?source=quote-contactsafe')
      }
    }
  })

  it('superseded 状态清晰展示“已被 v3 取代”与指向最新版的链接，不暴露旧版本接受/付款触发器', () => {
    const enOut = renderBuyerQuoteAcPage({ ...BASE_QUOTE_FIXTURE, locale: 'en', state: 'superseded', supersededByVersion: 'v3' })
    const cnOut = renderBuyerQuoteAcPage({ ...BASE_QUOTE_FIXTURE, locale: 'zh-CN', state: 'superseded', supersededByVersion: 'v3' })
    const twOut = renderBuyerQuoteAcPage({ ...BASE_QUOTE_FIXTURE, locale: 'zh-TW', state: 'superseded', supersededByVersion: 'v3' })

    expect(enOut.html).toContain('Superseded by v3')
    expect(cnOut.html).toContain('已被 v3 取代')
    expect(twOut.html).toContain('已被 v3 取代')

    for (const out of [enOut, cnOut, twOut]) {
      expect(out.html).not.toContain('data-quote-accept-trigger')
      const { doc } = mountQuoteHtmlInDom(out.html)
      const latestLink = doc.querySelector<HTMLAnchorElement>('[data-open-latest-quote]')
      expect(latestLink).not.toBeNull()
      expect(latestLink?.getAttribute('href')).toBe('/quote/tok_demo_0042_v3')
    }
  })

  it('revision_form 含数量 / 交期 / 备注三类受控无障碍字段，revision_recorded 清晰展示回执号', () => {
    const formOut = renderBuyerQuoteAcPage({
      ...BASE_QUOTE_FIXTURE,
      locale: 'zh-CN',
      state: 'revision_form',
      revisionDraft: {
        requestedQuantity: 350,
        requestedLeadTime: '2027-01-20（20 天内交货）',
        revisionNotes: '需改为 DALI-2 调光驱动并附 IES 文件',
      },
    })

    const { doc: formDoc } = mountQuoteHtmlInDom(formOut.html)
    const form = formDoc.querySelector<HTMLFormElement>('form[data-quote-revision-form]')
    expect(form).not.toBeNull()
    expect(form?.getAttribute('action')).toBe('/_api/quote/tok_demo_0042/revision')

    const qtyInput = form?.querySelector<HTMLInputElement>('input[name="requestedQuantity"]')
    const leadInput = form?.querySelector<HTMLInputElement>('input[name="requestedLeadTime"]')
    const notesInput = form?.querySelector<HTMLTextAreaElement>('textarea[name="revisionNotes"]')

    expect(qtyInput).not.toBeNull()
    expect(qtyInput?.value).toBe('350')
    expect(qtyInput?.getAttribute('aria-invalid')).toBe('false')
    expect(qtyInput?.getAttribute('data-error')).toBe('rev-quantity-error')
    expect(formDoc.querySelector(`label[for="${qtyInput?.id}"]`)?.textContent).toContain('数量')

    expect(leadInput).not.toBeNull()
    expect(leadInput?.value).toContain('2027-01-20')
    expect(leadInput?.getAttribute('aria-invalid')).toBe('false')
    expect(leadInput?.getAttribute('data-error')).toBe('rev-lead-time-error')
    expect(formDoc.querySelector(`label[for="${leadInput?.id}"]`)?.textContent).toContain('交期')

    expect(notesInput).not.toBeNull()
    expect(notesInput?.value).toContain('DALI-2')
    expect(notesInput?.getAttribute('aria-invalid')).toBe('false')
    expect(notesInput?.getAttribute('data-error')).toBe('rev-notes-error')
    expect(formDoc.querySelector(`label[for="${notesInput?.id}"]`)?.textContent).toContain('备注')

    const recordedOut = renderBuyerQuoteAcPage({
      ...BASE_QUOTE_FIXTURE,
      locale: 'zh-CN',
      state: 'revision_recorded',
      revisionReceiptCode: 'REV-2026-0042-88',
    })
    const { doc: recDoc } = mountQuoteHtmlInDom(recordedOut.html)
    const receiptEl = recDoc.querySelector('[data-revision-receipt-code]')
    expect(receiptEl?.textContent?.trim()).toBe('REV-2026-0042-88')
    expect(recDoc.querySelector('[role="status"]')?.textContent).toContain('REV-2026-0042-88')
  })
})

describe('QUOTE-PAY-AC-QUOTE-STATES (UI-PAY-01) · 原生 <dialog> 接受确认、PI 状态流转与焦点回退', () => {
  it('遵循 MWG 原生 <dialog> 规范：包含版本号/金额/条款摘要，取消或关闭后焦点回到触发按钮，确认后进入 PI 状态', () => {
    const out = renderBuyerQuoteAcPage({
      ...BASE_QUOTE_FIXTURE,
      locale: 'en',
      state: 'open',
    })

    // 遵循 MWG dialog 指南：不添加冗余 role="dialog" / aria-modal，具备 overscroll-behavior: contain
    expect(out.html).toContain('overscroll-behavior: contain')
    const { doc, runInlineScripts } = mountQuoteHtmlInDom(out.html)
    runInlineScripts()

    const root = doc.querySelector<HTMLElement>('[data-quote-ac-root]')
    const triggerBtn = doc.querySelector<HTMLButtonElement>('#quote-accept-trigger')
    const dialog = doc.querySelector<HTMLDialogElement>('#quote-accept-dialog')
    const cancelBtn = doc.querySelector<HTMLButtonElement>('[data-accept-cancel]')
    const confirmBtn = doc.querySelector<HTMLButtonElement>('[data-accept-confirm]')
    const piPanel = doc.querySelector<HTMLElement>('[data-pi-confirmed-panel]')

    expect(root?.getAttribute('data-quote-stage')).toBe('quote')
    expect(triggerBtn).not.toBeNull()
    expect(dialog).not.toBeNull()
    expect(dialog?.hasAttribute('role')).toBe(false)
    expect(dialog?.hasAttribute('aria-modal')).toBe(false)
    expect(dialog?.getAttribute('closedby')).toBe('any')
    expect(dialog?.getAttribute('aria-labelledby')).toBe('quote-accept-dialog-title')
    expect(dialog?.open).toBe(false)
    expect(piPanel?.hidden).toBe(true)

    // 弹窗写清版本号、金额与条款摘要
    expect(dialog?.querySelector('[data-accept-version]')?.textContent).toContain('QT-2026-0042')
    expect(dialog?.querySelector('[data-accept-version]')?.textContent).toContain('v2')
    expect(dialog?.querySelector('[data-accept-amount]')?.textContent).toContain('USD 17,400.00')
    expect(dialog?.querySelector('[data-accept-terms]')?.textContent).toContain('FOB Shenzhen')
    expect(dialog?.querySelector('[data-accept-terms]')?.textContent).toContain('2026-12-31')
    expect(dialog?.querySelector('[data-accept-terms]')?.textContent).toContain('30% deposit before tooling')

    // 1. 点击触发按钮打开 <dialog>，点击取消关闭后焦点回到触发按钮，仍保持 quote 阶段
    triggerBtn?.focus()
    triggerBtn?.click()
    expect(dialog?.open).toBe(true)

    cancelBtn?.click()
    expect(dialog?.open).toBe(false)
    expect(dialog?.returnValue).toBe('')
    expect(root?.getAttribute('data-quote-stage')).toBe('quote')
    expect(piPanel?.hidden).toBe(true)
    expect(doc.activeElement).toBe(triggerBtn)

    // 2. 再次打开并确认接受：进入 PI 状态（data-quote-stage="pi"），展示 PI 确认面板与结账入口
    triggerBtn?.click()
    expect(dialog?.open).toBe(true)
    confirmBtn?.click()
    expect(dialog?.open).toBe(false)
    expect(root?.getAttribute('data-quote-stage')).toBe('pi')
    expect(piPanel?.hidden).toBe(false)
    expect(piPanel?.textContent).toContain('PI-2026-0042')
    expect(doc.querySelector('main h1')?.textContent).toContain('Proforma Invoice')
    const checkoutCta = doc.querySelector<HTMLAnchorElement>('[data-pi-checkout-cta]')
    expect(checkoutCta?.getAttribute('href')).toBe('/quote/tok_demo_0042/checkout')
  })

  it('state="accept_confirm" 初始化自动以模态打开 <dialog>，关闭后焦点同样安全回到触发按钮', () => {
    const out = renderBuyerQuoteAcPage({
      ...BASE_QUOTE_FIXTURE,
      locale: 'zh-CN',
      state: 'accept_confirm',
    })
    const { doc, runInlineScripts } = mountQuoteHtmlInDom(out.html)
    runInlineScripts()

    const triggerBtn = doc.querySelector<HTMLButtonElement>('#quote-accept-trigger')
    const dialog = doc.querySelector<HTMLDialogElement>('#quote-accept-dialog')
    const cancelBtn = doc.querySelector<HTMLButtonElement>('[data-accept-cancel]')

    expect(dialog?.open).toBe(true)
    cancelBtn?.click()
    expect(dialog?.open).toBe(false)
    expect(doc.activeElement).toBe(triggerBtn)
  })
})

describe('QUOTE-PAY-AC-QUOTE-STATES (UI-PAY-01) · 样品单版式、打印视图、三语对称与零破坏兼容', () => {
  it('variant="sample" 输出样品单简化版式（不含多期大货里程碑拆分卡片），且在 expired 下同样严守零金额/零 SKU 泄露', () => {
    const sampleOpen = renderBuyerQuoteAcPage({
      ...BASE_QUOTE_FIXTURE,
      locale: 'zh-CN',
      state: 'open',
      variant: 'sample',
      sampleLeadTimeLabel: '5 个工作日寄出样品',
      sampleFreightLabel: 'DHL 国际快递到付 / 含运费 USD 65.00',
    })

    expect(sampleOpen.html).toContain('data-quote-variant="sample"')
    expect(sampleOpen.html).toContain('样品单报价')
    expect(sampleOpen.html).toContain('5 个工作日寄出样品')
    expect(sampleOpen.html).not.toContain('data-milestone-card')
    expect(auditBuyerTemplateHtml(sampleOpen.html).passed).toBe(true)

    const sampleExpired = renderBuyerQuoteAcPage({
      ...BASE_QUOTE_FIXTURE,
      locale: 'zh-CN',
      state: 'expired',
      variant: 'sample',
      sampleFreightLabel: 'USD 65.00',
    })
    expect(sampleExpired.html).not.toContain('HB-150W-PRO')
    expect(sampleExpired.html).not.toContain('17,400')
    expect(sampleExpired.html).not.toContain('65.00')
  })

  it('打印预览 qpdf / qpdfcn / pipdf 均包含 @media print、A4 宽度（210mm）与平台核验二维码占位 SVG', () => {
    for (const printMode of BUYER_QUOTE_PRINT_MODES) {
      const out = renderBuyerQuoteAcPage({
        ...BASE_QUOTE_FIXTURE,
        locale: printMode === 'qpdfcn' ? 'zh-CN' : 'en',
        state: 'open',
        printMode,
      })

      expect(out.html).toContain('<meta name="robots" content="noindex, nofollow">')
      expect(out.html).toContain('@media print')
      expect(out.html).toContain('size: A4')
      expect(out.html).toContain('210mm')
      expect(out.html).toContain(`data-print-sheet="${printMode}"`)
      expect(out.html).toContain('data-print-format="A4"')
      expect(out.html).toContain('data-platform-verify-qr')
      expect(out.html).toContain('VRF-QT-2026-0042-V2')

      const audit = auditBuyerTemplateHtml(out.html)
      expect(audit.passed, `printMode=${printMode} audit failed: ${audit.violations.join('; ')}`).toBe(true)

      const { doc } = mountQuoteHtmlInDom(out.html)
      const qrSvg = doc.querySelector('[data-platform-verify-qr] svg[role="img"]')
      expect(qrSvg).not.toBeNull()
      const printBtn = doc.querySelector('[data-print-trigger]')
      expect(printBtn).not.toBeNull()
    }
  })

  it('en / zh-CN / zh-TW 三语全状态对称，zh-TW 零简体残留，390/1280 响应式与 >=44px 触控目标及零硬编码色值', () => {
    for (const state of BUYER_QUOTE_AC_STATES) {
      const en = renderBuyerQuoteAcPage({ ...BASE_QUOTE_FIXTURE, locale: 'en', state })
      const cn = renderBuyerQuoteAcPage({ ...BASE_QUOTE_FIXTURE, locale: 'zh-CN', state })
      const tw = renderBuyerQuoteAcPage({
        ...BASE_QUOTE_FIXTURE,
        locale: 'zh-TW',
        brandName: '明光光電',
        legalEntityName: '明光光電股份有限公司',
        companyAddress: '台灣台北市內湖區瑞光路 88 號',
        buyerCompany: '北歐工業照明有限公司',
        trustBadgeLabel: 'T2 核驗製造商',
        termsSummary: '開模前支付 30% 訂金，裝船前付清 70% 尾款 · 交貨期 25 天。',
        lineItems: [
          {
            sku: 'HB-150W-PRO',
            description: '150W 工業工礦燈 · ENEC 認證',
            quantity: 200,
            unitPrice: 'USD 75.00',
            lineTotal: 'USD 15,000.00',
          },
        ],
        milestones: [{ index: 1, totalMilestones: 2, title: '30% 生產訂金', percentage: 30, amount: 'USD 4,500.00', status: 'due' }],
        state,
      })

      expect(en.html).toContain('<html lang="en" dir="ltr"')
      expect(cn.html).toContain('<html lang="zh-CN" dir="ltr"')
      expect(tw.html).toContain('<html lang="zh-TW" dir="ltr"')

      // 三语 H1 互不相同（不发生英文硬编码或 zh-TW 回退到 zh-CN）
      const enH1 = mountQuoteHtmlInDom(en.html).doc.querySelector('main h1')?.textContent
      const cnH1 = mountQuoteHtmlInDom(cn.html).doc.querySelector('main h1')?.textContent
      const twH1 = mountQuoteHtmlInDom(tw.html).doc.querySelector('main h1')?.textContent
      expect(enH1).not.toBe(cnH1)
      expect(twH1).not.toBe(enH1)
      expect(twH1).not.toBe(cnH1)

      const visibleTw = stripNonVisibleCopy(tw.html)
      for (const bad of SIMPLIFIED_RESIDUE_IN_ZHTW) {
        expect(visibleTw, `zh-TW state=${state} has Simplified residue: ${bad}`).not.toContain(bad)
      }

      // 响应式 1280 / 390 与 >=44px 触控目标、零 100vw、组件补充样式零硬编码十六进制色值
      expect(en.html).toContain('--bt-container-max: 1280px')
      expect(en.html).toContain('--bt-target-min: 44px')
      expect(en.html).not.toContain('100vw')

      const extraStyleMatch = /\/\* quote-ac-states-css-start \*\/([\s\S]*?)\/\* quote-ac-states-css-end \*\//.exec(en.html)
      expect(extraStyleMatch, 'missing quote-ac-states scoped CSS block').not.toBeNull()
      expect(extraStyleMatch?.[1] ?? '').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })

  it('未传 state / variant / printMode 时，renderBuyerQuotePiPage 100% 保持既有 P01 行为与输出兼容', () => {
    const legacy = renderBuyerQuotePiPage({
      locale: 'en',
      themePreset: 'industrial-catalog',
      brandName: 'LUMENPRO LIGHTING',
      legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
      quoteNo: 'PI-2026-0042',
      versionLabel: 'v2',
      buyerCompany: 'Nordlicht Industrietechnik GmbH',
      trustBadgeLabel: 'T2 Verified Manufacturer',
      incoterms: 'FOB Shenzhen',
      currency: 'USD',
      validUntil: '2026-12-31',
      lineItems: [{ sku: 'HB-150W', description: '150W UFO High Bay', quantity: 200, unitPrice: 'USD 75.00', lineTotal: 'USD 15,000.00' }],
      grandTotal: 'USD 15,000.00',
      milestones: [{ index: 1, totalMilestones: 2, title: '30% Production Deposit', percentage: 30, amount: 'USD 4,500.00', status: 'due' }],
      checkoutHref: '/pay/pi-2026-0042/m1',
      pdfHref: '/quotes/pi-2026-0042.pdf',
      revisionActionHref: '/quotes/pi-2026-0042/revision',
    })

    expect(legacy.pageId).toBe('P01_QUOTE_PI')
    expect(legacy.figmaNodeId).toBe('45:3')
    expect(legacy.html).toContain('Online Quotation &amp; Proforma Invoice (PI)')
    expect(legacy.html).toContain('Accept &amp; Proceed to Deposit')
    expect(legacy.html).toContain('/pay/pi-2026-0042/m1')
    expect(auditBuyerTemplateHtml(legacy.html).passed).toBe(true)
  })
})
