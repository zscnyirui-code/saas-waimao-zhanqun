// QUOTE-PAY-AC-QUOTE-STATES (UI-PAY-01 / P1) · 买家报价段多状态模板渲染器（对齐 Figma BX /ac_ 14 态 × D1280/M390 + P01）。
// 覆盖状态：open / accept_confirm / revision_form / revision_recorded / superseded / expired / revoked；
// 覆盖版式：standard（标准大货里程碑版） / sample（样品单简化版 E1-02）；
// 覆盖打印预览：qpdf / qpdfcn / pipdf（@media print、A4 210mm 版心、平台核验二维码占位 SVG）。
// 红线：
// 1. expired 与 revoked 使用中性安全页，HTML 全文（含 title / meta / 正文 / 属性 / 脚本）严禁泄露任何金额与 SKU，仅提供安全联系供应商入口；
// 2. 原生 <dialog> 遵循 MWG dialog + light-dismiss-a-dialog 规范（closedby="any"、aria-labelledby、无冗余 role/aria-modal、overscroll-behavior: contain），
//    确认后流转至 PI 状态，取消/关闭后焦点回到触发按钮；
// 3. 完整 en / zh-CN / zh-TW（及 ar RTL）对称文案，Tokens v2 零硬编码十六进制色值，全页 noindex, nofollow，零第三方脚本。

import type { SiteLocale } from '@platform/core'
import { type BuyerPageShellOptions, type RenderedBuyerPageArtifact, renderBuyerShellDocument } from './buyer-pages-templates.ts'

export const BUYER_QUOTE_AC_STATES = ['open', 'accept_confirm', 'revision_form', 'revision_recorded', 'superseded', 'expired', 'revoked'] as const

export type BuyerQuoteAcState = (typeof BUYER_QUOTE_AC_STATES)[number]

export const BUYER_QUOTE_VARIANTS = ['standard', 'sample'] as const
export type BuyerQuoteVariant = (typeof BUYER_QUOTE_VARIANTS)[number]

export const BUYER_QUOTE_PRINT_MODES = ['qpdf', 'qpdfcn', 'pipdf'] as const
export type BuyerQuotePrintMode = (typeof BUYER_QUOTE_PRINT_MODES)[number]

export interface BuyerQuoteLineItemInput {
  readonly sku: string
  readonly description: string
  readonly quantity: number
  readonly unitPrice: string
  readonly lineTotal: string
}

export interface BuyerQuoteMilestoneInput {
  readonly index: number
  readonly totalMilestones: number
  readonly title: string
  readonly percentage: number
  readonly amount: string
  readonly status: 'due' | 'upcoming' | 'paid'
}

export interface BuyerQuoteRevisionDraftInput {
  readonly requestedQuantity?: number | string
  readonly requestedLeadTime?: string
  readonly revisionNotes?: string
}

export interface BuyerQuoteAcPageInput extends BuyerPageShellOptions {
  readonly quoteNo: string
  readonly versionLabel: string
  readonly buyerCompany?: string
  readonly trustBadgeLabel?: string
  readonly incoterms?: string
  readonly currency?: string
  readonly validUntil?: string
  readonly lineItems?: readonly BuyerQuoteLineItemInput[]
  readonly grandTotal?: string
  readonly milestones?: readonly BuyerQuoteMilestoneInput[]
  readonly checkoutHref?: string
  readonly pdfHref?: string
  readonly revisionActionHref?: string
  readonly state?: BuyerQuoteAcState
  readonly variant?: BuyerQuoteVariant
  readonly printMode?: BuyerQuotePrintMode
  readonly termsSummary?: string
  readonly piNumber?: string
  readonly piAccepted?: boolean
  readonly acceptFormAction?: string
  readonly revisionFormAction?: string
  readonly revisionDraft?: BuyerQuoteRevisionDraftInput
  readonly revisionReceiptCode?: string
  readonly supersededByVersion?: string
  readonly latestQuoteHref?: string
  readonly contactSafeHref?: string
  readonly openQuoteHref?: string
  readonly sampleLeadTimeLabel?: string
  readonly sampleFreightLabel?: string
  readonly verificationCode?: string
  readonly verificationPath?: string
}

type QuoteCopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

export interface BuyerQuoteAcCopy {
  readonly eyebrowStandard: string
  readonly eyebrowSample: string
  readonly eyebrowNeutral: string
  readonly eyebrowPrint: string
  readonly openTitle: string
  readonly sampleOpenTitle: string
  readonly piConfirmedTitle: string
  readonly acceptConfirmTitle: string
  readonly revisionFormTitle: string
  readonly revisionRecordedTitle: string
  readonly supersededTitle: (latestVersion: string) => string
  readonly supersededScriptSummary: (latestVersion: string) => string
  readonly expiredTitle: string
  readonly revokedTitle: string
  readonly printQpdfTitle: string
  readonly printQpdfCnTitle: string
  readonly printPipdfTitle: string
  readonly validUntilPrefix: string
  readonly lineItemsSectionLabel: string
  readonly colSku: string
  readonly colDescription: string
  readonly colQuantity: string
  readonly colUnitPrice: string
  readonly colLineTotal: string
  readonly grandTotalLabel: string
  readonly paymentStagesTitle: string
  readonly paymentStagePrefix: string
  readonly stageDueBadge: string
  readonly stagePaidBadge: string
  readonly stageUpcomingBadge: string
  readonly sampleSummaryTitle: string
  readonly sampleBadgeLabel: string
  readonly sampleLeadTimeTitle: string
  readonly sampleFreightTitle: string
  readonly sampleSinglePaymentHint: string
  readonly termsSummaryLabel: string
  readonly acceptQuoteCta: string
  readonly requestRevisionCta: string
  readonly openPrintPreviewCta: string
  readonly dialogTitle: string
  readonly dialogIntro: string
  readonly dialogQuoteVersionLabel: string
  readonly dialogTotalAmountLabel: string
  readonly dialogDueNowLabel: string
  readonly dialogTermsLabel: string
  readonly dialogCancelCta: string
  readonly dialogConfirmCta: string
  readonly piConfirmedBadge: string
  readonly piConfirmedBody: string
  readonly piNumberLabel: string
  readonly piProceedCheckoutCta: string
  readonly piPrintCta: string
  readonly revisionFormIntro: string
  readonly revisionQtyLabel: string
  readonly revisionQtyPlaceholder: string
  readonly revisionQtyError: string
  readonly revisionLeadTimeLabel: string
  readonly revisionLeadTimePlaceholder: string
  readonly revisionLeadTimeError: string
  readonly revisionNotesLabel: string
  readonly revisionNotesPlaceholder: string
  readonly revisionNotesError: string
  readonly submitRevisionCta: string
  readonly cancelRevisionCta: string
  readonly revisionRecordedBadge: string
  readonly revisionRecordedBody: string
  readonly revisionReceiptLabel: string
  readonly backToQuoteCta: string
  readonly supersededBadge: string
  readonly supersededBody: (currentVersion: string, latestVersion: string) => string
  readonly openLatestVersionCta: (latestVersion: string) => string
  readonly expiredBadge: string
  readonly expiredBody: string
  readonly revokedBadge: string
  readonly revokedBody: string
  readonly contactSafeCta: string
  readonly printActionCta: string
  readonly printBackToQuoteCta: string
  readonly printSellerLabel: string
  readonly printBuyerLabel: string
  readonly printIncotermsLabel: string
  readonly qrSectionLabel: string
  readonly qrSvgTitle: string
  readonly qrCaptionPrefix: string
}

const QUOTE_AC_COPY: Readonly<Record<QuoteCopyLang, BuyerQuoteAcCopy>> = {
  en: {
    eyebrowStandard: 'Signed Buyer Quotation Link',
    eyebrowSample: 'Sample Evaluation Order · E1-02',
    eyebrowNeutral: 'Quotation Link Status',
    eyebrowPrint: 'A4 Printable Trade Document',
    openTitle: 'Online Quotation & Proforma Invoice',
    sampleOpenTitle: 'Sample Order Quotation',
    piConfirmedTitle: 'Confirmed Proforma Invoice (PI)',
    acceptConfirmTitle: 'Confirm Quotation Acceptance & Proforma Invoice',
    revisionFormTitle: 'Request Quotation Revision',
    revisionRecordedTitle: 'Quotation Revision Request Recorded',
    supersededTitle: (v) => `Quotation Superseded by ${v}`,
    supersededScriptSummary: (v) => `Superseded by ${v}`,
    expiredTitle: 'Quotation Validity Expired',
    revokedTitle: 'Quotation Link Withdrawn',
    printQpdfTitle: 'Quotation Print Preview',
    printQpdfCnTitle: 'Bilingual Quotation Print Preview (CN / EN)',
    printPipdfTitle: 'Proforma Invoice (PI) Print Preview',
    validUntilPrefix: 'Valid until',
    lineItemsSectionLabel: 'Quoted Line Items',
    colSku: 'Model / SKU',
    colDescription: 'Specification',
    colQuantity: 'Qty',
    colUnitPrice: 'Unit Price',
    colLineTotal: 'Subtotal',
    grandTotalLabel: 'Total',
    paymentStagesTitle: 'Milestone Payment Schedule',
    paymentStagePrefix: 'Stage',
    stageDueBadge: 'Due Now',
    stagePaidBadge: 'Paid',
    stageUpcomingBadge: 'Scheduled',
    sampleSummaryTitle: 'Sample Fulfillment & Settlement',
    sampleBadgeLabel: 'Sample Order · Simplified Layout',
    sampleLeadTimeTitle: 'Sample Dispatch Window',
    sampleFreightTitle: 'Courier & Freight Terms',
    sampleSinglePaymentHint: 'Single-stage settlement for sample evaluation before mass production.',
    termsSummaryLabel: 'Trade & Fulfillment Terms',
    acceptQuoteCta: 'Accept Quote & Confirm PI',
    requestRevisionCta: 'Request Revision',
    openPrintPreviewCta: 'A4 Print / PDF View',
    dialogTitle: 'Confirm Quotation & Generate Proforma Invoice',
    dialogIntro: 'Please verify the quotation version, total amount, and trade terms before generating the locked Proforma Invoice.',
    dialogQuoteVersionLabel: 'Quotation & Version',
    dialogTotalAmountLabel: 'Confirmed Amount',
    dialogDueNowLabel: 'Current Payable Stage',
    dialogTermsLabel: 'Terms & Validity Summary',
    dialogCancelCta: 'Cancel',
    dialogConfirmCta: 'Confirm & Generate PI',
    piConfirmedBadge: 'PI Confirmed · Ready for Settlement',
    piConfirmedBody: 'Your acceptance is recorded. Proceed to milestone settlement or save the A4 Proforma Invoice.',
    piNumberLabel: 'Proforma Invoice No.',
    piProceedCheckoutCta: 'Proceed to Milestone Settlement',
    piPrintCta: 'Open PI Print View',
    revisionFormIntro: 'Submit your target quantity, preferred delivery window, and technical remarks. The seller will issue an updated version.',
    revisionQtyLabel: 'Requested Quantity *',
    revisionQtyPlaceholder: 'e.g. 300',
    revisionQtyError: 'Please enter a valid target quantity (minimum 1).',
    revisionLeadTimeLabel: 'Target Lead Time / Delivery Window *',
    revisionLeadTimePlaceholder: 'e.g. Ship within 20 days / before 2027-01-25',
    revisionLeadTimeError: 'Please specify your target delivery date or lead-time requirement.',
    revisionNotesLabel: 'Specification & Commercial Notes *',
    revisionNotesPlaceholder: 'Describe dimming protocol, packaging, port of destination, or target terms...',
    revisionNotesError: 'Please provide revision notes for the sales engineering team.',
    submitRevisionCta: 'Submit Revision Request',
    cancelRevisionCta: 'Back to Quotation',
    revisionRecordedBadge: 'Revision Logged',
    revisionRecordedBody: 'Your revision request has been recorded. Keep the receipt reference below while the updated version is prepared.',
    revisionReceiptLabel: 'Revision Receipt Reference',
    backToQuoteCta: 'Return to Quotation',
    supersededBadge: 'Historical Version · Replaced',
    supersededBody: (cur, latest) =>
      `Version ${cur} has been replaced by ${latest}. Acceptance and settlement on earlier versions are disabled to prevent duplicate payment.`,
    openLatestVersionCta: (latest) => `Open Latest Version (${latest})`,
    expiredBadge: 'Validity Window Closed',
    expiredBody:
      'This quotation link has passed its validity date. Commercial figures are hidden for trade privacy; please contact the supplier for an updated link.',
    revokedBadge: 'Link Inactive',
    revokedBody:
      'This quotation link is no longer active. Commercial details are withheld; use the verified supplier contact channel below to request a fresh quotation.',
    contactSafeCta: 'Contact Supplier Safely',
    printActionCta: 'Print / Save as A4 PDF',
    printBackToQuoteCta: 'Back to Interactive View',
    printSellerLabel: 'Seller Legal Entity',
    printBuyerLabel: 'Buyer Organization',
    printIncotermsLabel: 'Incoterms & Currency',
    qrSectionLabel: 'Platform Anti-Tamper Verification QR',
    qrSvgTitle: 'Platform verification QR code placeholder',
    qrCaptionPrefix: 'Scan on platform to verify beneficiary fingerprint',
  },
  'zh-CN': {
    eyebrowStandard: '买家签名报价单链接',
    eyebrowSample: '样品评估单 · E1-02',
    eyebrowNeutral: '报价链接状态提示',
    eyebrowPrint: 'A4 标准外贸单据打印版',
    openTitle: '在线报价单与形式发票',
    sampleOpenTitle: '样品单报价',
    piConfirmedTitle: '已确认形式发票 (PI)',
    acceptConfirmTitle: '确认接受报价并生成形式发票',
    revisionFormTitle: '申请修改报价单',
    revisionRecordedTitle: '报价修订申请已记录',
    supersededTitle: (v) => `此报价版本已被 ${v} 取代`,
    supersededScriptSummary: (v) => `已被 ${v} 取代`,
    expiredTitle: '此报价单已过有效期',
    revokedTitle: '此报价链接已撤回',
    printQpdfTitle: '报价单打印预览',
    printQpdfCnTitle: '中文报价单打印预览（中英对照）',
    printPipdfTitle: '形式发票 (PI) 打印预览',
    validUntilPrefix: '有效期至',
    lineItemsSectionLabel: '报价产品明细',
    colSku: '型号 SKU',
    colDescription: '规格与项目说明',
    colQuantity: '数量',
    colUnitPrice: '单价',
    colLineTotal: '小计',
    grandTotalLabel: '总计',
    paymentStagesTitle: '分阶段付款里程碑',
    paymentStagePrefix: '里程碑',
    stageDueBadge: '本期应付',
    stagePaidBadge: '已支付',
    stageUpcomingBadge: '待触发',
    sampleSummaryTitle: '样品交付与一次性结算说明',
    sampleBadgeLabel: '样品单 · 简化版式',
    sampleLeadTimeTitle: '样品寄出时效',
    sampleFreightTitle: '国际快递与运费说明',
    sampleSinglePaymentHint: '样品单采用单笔简化结算，确认样品合格后可另行发起大货里程碑订单。',
    termsSummaryLabel: '贸易与履约条款摘要',
    acceptQuoteCta: '接受报价并确认形式发票',
    requestRevisionCta: '申请修订报价',
    openPrintPreviewCta: 'A4 打印 / PDF 预览',
    dialogTitle: '确认接受报价并生成形式发票 (PI)',
    dialogIntro: '请核对以下报价版本号、总金额及贸易条款摘要，确认后将进入锁定形式发票 (PI) 状态。',
    dialogQuoteVersionLabel: '报价单号与版本',
    dialogTotalAmountLabel: '确认总金额',
    dialogDueNowLabel: '首期应付金额',
    dialogTermsLabel: '条款摘要与有效期',
    dialogCancelCta: '取消',
    dialogConfirmCta: '确认接受并生成 PI',
    piConfirmedBadge: '形式发票已确认 · 可进入收银台',
    piConfirmedBody: '您的接受确认已生效，可前往里程碑收银台完成付款或导出 A4 形式发票。',
    piNumberLabel: '形式发票编号',
    piProceedCheckoutCta: '前往里程碑付款收银台',
    piPrintCta: '查看 PI 打印版',
    revisionFormIntro: '请填写期望调整的数量、目标交期及规格或商务备注，销售团队核实后将为您发送新版报价链接。',
    revisionQtyLabel: '调整目标数量 *',
    revisionQtyPlaceholder: '例如 300',
    revisionQtyError: '请输入大于或等于 1 的有效采购数量。',
    revisionLeadTimeLabel: '期望交期 / 交货时间窗 *',
    revisionLeadTimePlaceholder: '例如 20 天内发货 / 2027-01-25 前到港',
    revisionLeadTimeError: '请填写期望交期或目标发货日期。',
    revisionNotesLabel: '规格与商务修订备注 *',
    revisionNotesPlaceholder: '请说明驱动协议、包装要求、目的港或贸易条款调整细节...',
    revisionNotesError: '请填写具体的修订备注说明。',
    submitRevisionCta: '提交修订申请',
    cancelRevisionCta: '返回查看报价单',
    revisionRecordedBadge: '修订申请已受理',
    revisionRecordedBody: '您的报价修订请求已记录，请保留下方回执编号以便跟进新版报价单。',
    revisionReceiptLabel: '修订回执编号',
    backToQuoteCta: '返回查看当前报价单',
    supersededBadge: '历史版本 · 已更新',
    supersededBody: (cur, latest) => `当前访问的 ${cur} 已被新版 ${latest} 取代。为避免重复或按旧价付款，旧版本操作入口已关闭。`,
    openLatestVersionCta: (latest) => `查看最新报价版本（${latest}）`,
    expiredBadge: '已过有效期',
    expiredBody: '该报价链接已超过约定有效期。为保护商业隐私，页面已隐藏产品型号与金额信息，请通过官方安全渠道联系供应商获取新报价。',
    revokedBadge: '链接已停用',
    revokedBody: '该报价链接当前不再有效。页面不展示任何历史价格或型号明细，请通过下方官方安全入口联系供应商。',
    contactSafeCta: '安全联系供应商',
    printActionCta: '打印 / 保存 A4 PDF',
    printBackToQuoteCta: '返回交互视图',
    printSellerLabel: '供方法定主体',
    printBuyerLabel: '买方企业名称',
    printIncotermsLabel: '贸易术语与币种',
    qrSectionLabel: '平台防篡改核验二维码占位',
    qrSvgTitle: '平台官方核验二维码占位图',
    qrCaptionPrefix: '扫码核对收款主体与锁定账户指纹',
  },
  'zh-TW': {
    eyebrowStandard: '買家簽署報價單連結',
    eyebrowSample: '樣品評估單 · E1-02',
    eyebrowNeutral: '報價連結狀態提示',
    eyebrowPrint: 'A4 標準外貿單據列印版',
    openTitle: '線上報價單與形式發票',
    sampleOpenTitle: '樣品單報價',
    piConfirmedTitle: '已確認形式發票 (PI)',
    acceptConfirmTitle: '確認接受報價並產生形式發票',
    revisionFormTitle: '申請修改報價單',
    revisionRecordedTitle: '報價修訂申請已記錄',
    supersededTitle: (v) => `此報價版本經 ${v} 取代`,
    supersededScriptSummary: (v) => `已被 ${v} 取代`,
    expiredTitle: '此報價單已過有效期限',
    revokedTitle: '此報價連結已作廢停用',
    printQpdfTitle: '報價單列印預覽',
    printQpdfCnTitle: '中文報價單列印預覽（雙語對照）',
    printPipdfTitle: '形式發票 (PI) 列印預覽',
    validUntilPrefix: '有效期限至',
    lineItemsSectionLabel: '報價產品明細',
    colSku: '型號 SKU',
    colDescription: '規格與項目說明',
    colQuantity: '數量',
    colUnitPrice: '單價',
    colLineTotal: '小計',
    grandTotalLabel: '總計',
    paymentStagesTitle: '分期付款階段安排',
    paymentStagePrefix: '付款階段',
    stageDueBadge: '本期應付',
    stagePaidBadge: '已付清',
    stageUpcomingBadge: '待啟動',
    sampleSummaryTitle: '樣品交付與單筆結算說明',
    sampleBadgeLabel: '樣品單 · 精簡版式',
    sampleLeadTimeTitle: '樣品寄出時效',
    sampleFreightTitle: '國際快遞與運費說明',
    sampleSinglePaymentHint: '樣品單採用單筆精簡結算，待樣品測試合格後可另行建立量產分期訂單。',
    termsSummaryLabel: '貿易與履約條款摘要',
    acceptQuoteCta: '接受報價並確認形式發票',
    requestRevisionCta: '申請修訂報價',
    openPrintPreviewCta: 'A4 列印 / PDF 預覽',
    dialogTitle: '確認接受報價並產生形式發票 (PI)',
    dialogIntro: '請核對下列報價版本號、總金額及貿易條款摘要，確認後將切換至鎖定形式發票 (PI) 狀態。',
    dialogQuoteVersionLabel: '報價單號與版本',
    dialogTotalAmountLabel: '確認總金額',
    dialogDueNowLabel: '首期應付訂金',
    dialogTermsLabel: '條款摘要與有效期限',
    dialogCancelCta: '取消',
    dialogConfirmCta: '確認接受並產生 PI',
    piConfirmedBadge: '形式發票已確認 · 可前往付款',
    piConfirmedBody: '您的接受確認已完成登記，請前往付款收銀台結算或匯出 A4 形式發票。',
    piNumberLabel: '形式發票編號',
    piProceedCheckoutCta: '前往分期付款收銀台',
    piPrintCta: '檢視 PI 列印版',
    revisionFormIntro: '請填寫期望調整的採購數量、交貨時間窗與規格備註，業務團隊核實後將寄發新版報價連結。',
    revisionQtyLabel: '調整目標數量 *',
    revisionQtyPlaceholder: '例如 300',
    revisionQtyError: '請輸入大於或等於 1 的有效採購數量。',
    revisionLeadTimeLabel: '期望交貨期 / 出貨時間窗 *',
    revisionLeadTimePlaceholder: '例如 20 天內出貨 / 2027-01-25 前到港',
    revisionLeadTimeError: '請填寫期望交貨期或目標出貨日期。',
    revisionNotesLabel: '規格與商務修訂備註 *',
    revisionNotesPlaceholder: '請說明調光協定、包裝方式、目的港或貿易條件調整細節...',
    revisionNotesError: '請填寫具體的修訂備註內容。',
    submitRevisionCta: '送出修訂申請',
    cancelRevisionCta: '返回檢視報價單',
    revisionRecordedBadge: '修訂申請已受理',
    revisionRecordedBody: '您的報價修訂請求已記錄，請留存下方回執編號以便追蹤新版報價單。',
    revisionReceiptLabel: '修訂回執編號',
    backToQuoteCta: '返回檢視目前報價單',
    supersededBadge: '歷史版本 · 已更新',
    supersededBody: (cur, latest) => `目前造訪的 ${cur} 已由新版 ${latest} 取代。為防止重複付款或誤用舊價，舊版操作按鈕已停用。`,
    openLatestVersionCta: (latest) => `查看最新報價版本（${latest}）`,
    expiredBadge: '已過有效期限',
    expiredBody: '此報價連結已超過約定有效期限。為保護商務隱私，頁面已隱藏所有型號與金額明細，請透過官方安全管道聯絡供應商重新報價。',
    revokedBadge: '連結已停用',
    revokedBody: '此報價連結目前不再有效。頁面不顯示任何歷史價格或產品型號，請透過下方官方安全入口聯絡供應商。',
    contactSafeCta: '安全聯絡供應商',
    printActionCta: '列印 / 儲存 A4 PDF',
    printBackToQuoteCta: '返回互動檢視',
    printSellerLabel: '供方法定主體',
    printBuyerLabel: '買方企業名稱',
    printIncotermsLabel: '貿易條件與幣別',
    qrSectionLabel: '平台防篡改核驗行動條碼佔位',
    qrSvgTitle: '平台官方核驗行動條碼佔位圖',
    qrCaptionPrefix: '掃碼核對收款主體與鎖定帳戶指紋',
  },
  ar: {
    eyebrowStandard: 'رابط عرض السعر الموقّع للمشتري',
    eyebrowSample: 'طلب عينة للتقييم · E1-02',
    eyebrowNeutral: 'حالة رابط عرض السعر',
    eyebrowPrint: 'مستند تجاري للطباعة بحجم A4',
    openTitle: 'عرض السعر الإلكتروني والفاتورة المبدئية',
    sampleOpenTitle: 'عرض سعر طلب العينة',
    piConfirmedTitle: 'الفاتورة المبدئية المؤكدة (PI)',
    acceptConfirmTitle: 'تأكيد قبول عرض السعر والفاتورة المبدئية',
    revisionFormTitle: 'طلب تعديل عرض السعر',
    revisionRecordedTitle: 'تم تسجيل طلب تعديل عرض السعر',
    supersededTitle: (v) => `تم استبدال عرض السعر بالإصدار ${v}`,
    supersededScriptSummary: (v) => `Superseded by ${v}`,
    expiredTitle: 'انتهت صلاحية عرض السعر',
    revokedTitle: 'تم سحب رابط عرض السعر',
    printQpdfTitle: 'معاينة طباعة عرض السعر',
    printQpdfCnTitle: 'معاينة طباعة عرض السعر ثنائي اللغة',
    printPipdfTitle: 'معاينة طباعة الفاتورة المبدئية (PI)',
    validUntilPrefix: 'صالح حتى',
    lineItemsSectionLabel: 'بنود عرض السعر',
    colSku: 'الطراز / SKU',
    colDescription: 'المواصفات',
    colQuantity: 'الكمية',
    colUnitPrice: 'سعر الوحدة',
    colLineTotal: 'المجموع الفرعي',
    grandTotalLabel: 'الإجمالي',
    paymentStagesTitle: 'جدول دفعات المراحل',
    paymentStagePrefix: 'المرحلة',
    stageDueBadge: 'مستحق الآن',
    stagePaidBadge: 'مدفوع',
    stageUpcomingBadge: 'مجدول',
    sampleSummaryTitle: 'تسوية وشحن العينة',
    sampleBadgeLabel: 'طلب عينة · تخطيط مبسط',
    sampleLeadTimeTitle: 'مهلة إرسال العينة',
    sampleFreightTitle: 'شروط الشحن السريع',
    sampleSinglePaymentHint: 'تسوية بدفعة واحدة لتقييم العينة قبل الإنتاج الكمي.',
    termsSummaryLabel: 'ملخص الشروط التجارية',
    acceptQuoteCta: 'قبول العرض وتأكيد الفاتورة المبدئية',
    requestRevisionCta: 'طلب تعديل العرض',
    openPrintPreviewCta: 'معاينة الطباعة A4 / PDF',
    dialogTitle: 'تأكيد قبول العرض وإصدار الفاتورة المبدئية',
    dialogIntro: 'يرجى مراجعة رقم الإصدار والمبلغ الإجمالي وملخص الشروط قبل تأكيد الفاتورة المبدئية.',
    dialogQuoteVersionLabel: 'رقم العرض والإصدار',
    dialogTotalAmountLabel: 'المبلغ المؤكد',
    dialogDueNowLabel: 'الدفعة المستحقة حالياً',
    dialogTermsLabel: 'ملخص الشروط والصلاحية',
    dialogCancelCta: 'إلغاء',
    dialogConfirmCta: 'تأكيد وإصدار الفاتورة PI',
    piConfirmedBadge: 'تم تأكيد الفاتورة المبدئية',
    piConfirmedBody: 'تم تسجيل موافقتك. يمكنك المتابعة للدفع أو طباعة الفاتورة بحجم A4.',
    piNumberLabel: 'رقم الفاتورة المبدئية',
    piProceedCheckoutCta: 'المتابعة إلى صفحة الدفع',
    piPrintCta: 'فتح معاينة طباعة PI',
    revisionFormIntro: 'أدخل الكمية المطلوبة وموعد التسليم المفضل والملاحظات الفنية لإصدار نسخة محدثة.',
    revisionQtyLabel: 'الكمية المطلوبة *',
    revisionQtyPlaceholder: 'مثال: 300',
    revisionQtyError: 'يرجى إدخال كمية صحيحة (1 على الأقل).',
    revisionLeadTimeLabel: 'مهلة التسليم المطلوبة *',
    revisionLeadTimePlaceholder: 'مثال: خلال 20 يوماً',
    revisionLeadTimeError: 'يرجى تحديد مهلة أو تاريخ التسليم المطلوب.',
    revisionNotesLabel: 'ملاحظات المواصفات والشروط *',
    revisionNotesPlaceholder: 'اذكر تفاصيل التعديل المطلوبة...',
    revisionNotesError: 'يرجى إدخال ملاحظات التعديل.',
    submitRevisionCta: 'إرسال طلب التعديل',
    cancelRevisionCta: 'العودة إلى عرض السعر',
    revisionRecordedBadge: 'تم تسجيل الطلب',
    revisionRecordedBody: 'تم استلام طلب التعديل بنجاح. احتفظ برقم الإيصال أدناه للمتابعة.',
    revisionReceiptLabel: 'رقم إيصال التعديل',
    backToQuoteCta: 'العودة إلى عرض السعر',
    supersededBadge: 'إصدار سابق · مستبدل',
    supersededBody: (cur, latest) => `تم استبدال الإصدار ${cur} بالإصدار الأحدث ${latest}. تم تعطيل الدفع على النسخة القديمة لمنع التكرار.`,
    openLatestVersionCta: (latest) => `فتح أحدث إصدار (${latest})`,
    expiredBadge: 'منتهي الصلاحية',
    expiredBody: 'انتهت فترة صلاحية هذا الرابط. تم إخفاء الأسعار والطرازات لحماية الخصوصية التجارية؛ تواصل مع المورد للحصول على عرض محدث.',
    revokedBadge: 'الرابط غير نشط',
    revokedBody: 'لم يعد رابط عرض السعر هذا نشطاً. تم حجب التفاصيل المالية؛ استخدم قناة التواصل الآمنة أدناه.',
    contactSafeCta: 'التواصل الآمن مع المورد',
    printActionCta: 'طباعة / حفظ كملف A4 PDF',
    printBackToQuoteCta: 'العودة للعرض التفاعلي',
    printSellerLabel: 'الكيان القانوني للبائع',
    printBuyerLabel: 'شركة المشتري',
    printIncotermsLabel: 'شروط التجارة والعملة',
    qrSectionLabel: 'رمز التحقق الرسمي للمنصة',
    qrSvgTitle: 'عنصر نائب لرمز الاستجابة السريعة للتحقق',
    qrCaptionPrefix: 'امسح الرمز للتحقق من بصمة حساب المستفيد',
  },
}

export function getBuyerQuoteAcCopy(locale: SiteLocale): BuyerQuoteAcCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return QUOTE_AC_COPY[locale]
  }
  return QUOTE_AC_COPY.en
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/(\bon[a-z]+)\s*=/gi, '$1&#61;')
}

function sanitizeHref(raw: string | undefined, fallback = '#'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if (/^(?:https?:|mailto:|tel:|\/|#)/i.test(trimmed)) {
    return trimmed
  }
  return fallback
}

// 组件专属补充样式：严格采用 Tokens v2 CSS 变量（零硬编码十六进制色值、零 100vw、含原生 <dialog> 滚动隔离与 A4 @media print）。
const QUOTE_AC_EXTRA_CSS = [
  '/* quote-ac-states-css-start */',
  '.bt-quote-ac-root { display: grid; gap: 1.25rem; min-inline-size: 0; }',
  '.bt-quote-dialog {',
  '  inline-size: min(34rem, calc(100% - 1.5rem));',
  '  max-inline-size: 34rem;',
  '  border: 1px solid var(--bt-border);',
  '  border-radius: var(--bt-radius-lg);',
  '  background: var(--bt-bg);',
  '  color: var(--bt-text);',
  '  padding-block: 1.35rem;',
  '  padding-inline: 1.35rem;',
  '}',
  '.bt-quote-dialog[open] { display: grid; gap: 1rem; }',
  'dialog:modal { overscroll-behavior: contain; }',
  'dialog::backdrop {',
  '  overflow: hidden;',
  '  overscroll-behavior: contain;',
  '  background: color-mix(in srgb, var(--bt-text) 48%, transparent);',
  '}',
  '.bt-pi-panel { border-color: var(--bt-success); background: var(--bt-success-bg); }',
  '.bt-error-msg { display: none; color: var(--bt-danger); font-size: 0.84rem; margin-block: 0.2rem 0; }',
  '.bt-field :is(:user-invalid, .user-invalid-fallback) { border-color: var(--bt-danger); background: var(--bt-danger-bg); }',
  '.bt-field :is(:user-invalid, .user-invalid-fallback) + .bt-error-msg { display: block; }',
  '.bt-visually-hidden:where(:not(:focus-within, :active)) {',
  '  position: absolute;',
  '  clip-path: inset(50%);',
  '  overflow: hidden;',
  '  inline-size: 1px;',
  '  block-size: 1px;',
  '  margin: -1px;',
  '  padding: 0;',
  '  border: 0;',
  '  white-space: nowrap;',
  '}',
  '.bt-print-toolbar {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  justify-content: space-between;',
  '  align-items: center;',
  '  gap: 0.75rem;',
  '}',
  '.bt-print-sheet {',
  '  inline-size: 100%;',
  '  max-inline-size: 210mm;',
  '  margin-inline: auto;',
  '  background: var(--bt-bg);',
  '  border: 1px solid var(--bt-border);',
  '  padding-block: 1.5rem;',
  '  padding-inline: 1.5rem;',
  '}',
  '.bt-print-header {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  justify-content: space-between;',
  '  align-items: flex-start;',
  '  gap: 1rem;',
  '  padding-block-end: 1rem;',
  '  margin-block-end: 1rem;',
  '  border-block-end: 2px solid var(--bt-border);',
  '}',
  '.bt-qr-placeholder {',
  '  display: inline-flex;',
  '  flex-direction: column;',
  '  align-items: center;',
  '  gap: 0.4rem;',
  '  margin: 0;',
  '  padding-block: 0.65rem;',
  '  padding-inline: 0.75rem;',
  '  border: 1px dashed var(--bt-border);',
  '  border-radius: var(--bt-radius-sm);',
  '  background: var(--bt-surface);',
  '  color: var(--bt-text);',
  '}',
  '@page { size: A4; margin: 12mm; }',
  '@media print {',
  '  .bt-header, .bt-footer, .bt-mobile-sticky-bar, .bt-skip-link, .bt-no-print { display: none !important; }',
  '  body { background: var(--bt-bg); padding-block-end: 0 !important; }',
  '  .bt-main { padding-block: 0; }',
  '  .bt-container { max-inline-size: 210mm; padding-inline: 0; }',
  '  .bt-print-sheet { max-inline-size: 210mm; border: 0; padding-block: 0; padding-inline: 0; }',
  '}',
  '/* quote-ac-states-css-end */',
].join('\n')

function renderPlatformQrPlaceholderHtml(copy: BuyerQuoteAcCopy, verificationCode: string, verificationPath: string): string {
  return [
    `<figure class="bt-qr-placeholder" data-platform-verify-qr="true">`,
    `<svg viewBox="0 0 96 96" width="88" height="88" role="img" aria-labelledby="quote-qr-title">`,
    `<title id="quote-qr-title">${escapeHtml(copy.qrSvgTitle)}</title>`,
    `<rect x="4" y="4" width="88" height="88" rx="6" fill="none" stroke="currentColor" stroke-width="2"/>`,
    `<rect x="12" y="12" width="24" height="24" fill="none" stroke="currentColor" stroke-width="4"/>`,
    `<rect x="19" y="19" width="10" height="10" fill="currentColor"/>`,
    `<rect x="60" y="12" width="24" height="24" fill="none" stroke="currentColor" stroke-width="4"/>`,
    `<rect x="67" y="19" width="10" height="10" fill="currentColor"/>`,
    `<rect x="12" y="60" width="24" height="24" fill="none" stroke="currentColor" stroke-width="4"/>`,
    `<rect x="19" y="67" width="10" height="10" fill="currentColor"/>`,
    `<rect x="44" y="44" width="10" height="10" fill="currentColor"/>`,
    `<rect x="60" y="46" width="8" height="8" fill="currentColor"/>`,
    `<rect x="74" y="58" width="10" height="10" fill="currentColor"/>`,
    `<rect x="46" y="66" width="10" height="16" fill="currentColor"/>`,
    `<rect x="62" y="72" width="20" height="10" fill="currentColor"/>`,
    `</svg>`,
    `<figcaption class="bt-field-hint" style="text-align:center;max-inline-size:13rem">`,
    `<strong style="display:block;color:var(--bt-text)">${escapeHtml(copy.qrSectionLabel)}</strong>`,
    `<span>${escapeHtml(copy.qrCaptionPrefix)}</span>`,
    `<span class="bt-mono" style="display:block;margin-block-start:0.2rem">${escapeHtml(verificationCode)}</span>`,
    `<span class="bt-mono" style="display:block;font-size:0.74rem">${escapeHtml(verificationPath)}</span>`,
    `</figcaption>`,
    `</figure>`,
  ].join('\n')
}

function renderLineItemsTableHtml(copy: BuyerQuoteAcCopy, lineItems: readonly BuyerQuoteLineItemInput[], currency: string, grandTotal: string): string {
  const rows = lineItems
    .map(
      (row) =>
        `<tr>
          <td class="bt-mono">${escapeHtml(row.sku)}</td>
          <td>${escapeHtml(row.description)}</td>
          <td class="bt-mono">${Math.max(1, Math.trunc(row.quantity))}</td>
          <td class="bt-mono">${escapeHtml(row.unitPrice)}</td>
          <td class="bt-mono"><strong>${escapeHtml(row.lineTotal)}</strong></td>
        </tr>`,
    )
    .join('\n')

  return [
    `<div class="bt-table-wrap">`,
    `<table class="bt-table">`,
    `<thead><tr><th>${escapeHtml(copy.colSku)}</th><th>${escapeHtml(copy.colDescription)}</th><th>${escapeHtml(copy.colQuantity)}</th><th>${escapeHtml(copy.colUnitPrice)}</th><th>${escapeHtml(copy.colLineTotal)}</th></tr></thead>`,
    `<tbody>${rows}</tbody>`,
    `</table>`,
    `</div>`,
    `<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;padding-block-start:1rem;font-size:1.15rem">`,
    `<strong>${escapeHtml(copy.grandTotalLabel)}${currency ? ` (${escapeHtml(currency)})` : ''}</strong>`,
    `<strong class="bt-mono">${escapeHtml(grandTotal)}</strong>`,
    `</div>`,
  ].join('\n')
}

function renderMilestonesOrSampleSummaryHtml(input: BuyerQuoteAcPageInput, copy: BuyerQuoteAcCopy, variant: BuyerQuoteVariant): string {
  if (variant === 'sample') {
    return [
      `<h2>${escapeHtml(copy.sampleSummaryTitle)}</h2>`,
      `<p class="bt-field-hint" style="margin-block-end:0.85rem">${escapeHtml(copy.sampleSinglePaymentHint)}</p>`,
      `<dl class="bt-kv-list">`,
      input.sampleLeadTimeLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.sampleLeadTimeTitle)}</dt><dd>${escapeHtml(input.sampleLeadTimeLabel)}</dd></div>`
        : '',
      input.sampleFreightLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.sampleFreightTitle)}</dt><dd>${escapeHtml(input.sampleFreightLabel)}</dd></div>`
        : '',
      input.grandTotal
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.grandTotalLabel)}</dt><dd class="bt-mono">${escapeHtml(input.grandTotal)}</dd></div>`
        : '',
      `</dl>`,
    ]
      .filter(Boolean)
      .join('\n')
  }

  const milestones = input.milestones ?? []
  const cards = milestones
    .map((m) => {
      const badgeClass = m.status === 'paid' ? 'bt-badge-success' : m.status === 'due' ? 'bt-badge-warning' : ''
      const statusText = m.status === 'paid' ? copy.stagePaidBadge : m.status === 'due' ? copy.stageDueBadge : copy.stageUpcomingBadge
      return [
        `<article class="bt-card bt-card-elevated" data-milestone-card="${m.index}" style="margin-block-end:0.75rem">`,
        `<div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.5rem;align-items:center">`,
        `<span class="bt-badge ${badgeClass}">${escapeHtml(copy.paymentStagePrefix)} ${m.index} / ${m.totalMilestones} · ${m.percentage}% · ${escapeHtml(statusText)}</span>`,
        `<strong class="bt-mono">${escapeHtml(m.amount)}</strong>`,
        `</div>`,
        `<p style="margin-block:0.5rem 0;font-weight:600">${escapeHtml(m.title)}</p>`,
        `</article>`,
      ].join('\n')
    })
    .join('\n')

  return [`<h2>${escapeHtml(copy.paymentStagesTitle)}</h2>`, cards].filter(Boolean).join('\n')
}

function buildQuoteAcInlineJs(params: {
  readonly hasAcceptDialog: boolean
  readonly hasRevisionForm: boolean
  readonly hasPrintTrigger: boolean
  readonly stateSummaryNote?: string
}): string {
  const chunks: string[] = ['(()=>{']

  if (params.stateSummaryNote) {
    const safeNote = JSON.stringify(params.stateSummaryNote).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
    chunks.push(`const stateNote=${safeNote};void stateNote;`)
  }

  if (params.hasAcceptDialog) {
    chunks.push(
      `const root=document.querySelector('[data-quote-ac-root]');`,
      `const trigger=document.getElementById('quote-accept-trigger');`,
      `const dialog=document.getElementById('quote-accept-dialog');`,
      `const piPanel=document.querySelector('[data-pi-confirmed-panel]');`,
      `const piCta=document.querySelector('[data-pi-checkout-cta]');`,
      `if(root&&dialog){`,
      `let lastInvoker=trigger;`,
      `const openModal=()=>{if(typeof dialog.showModal==='function'&&!dialog.open){dialog.showModal();}};`,
      `trigger?.addEventListener('click',()=>{lastInvoker=trigger;openModal();});`,
      `dialog.querySelector('[data-accept-cancel]')?.addEventListener('click',e=>{e.preventDefault();if(typeof dialog.close==='function')dialog.close('cancel');});`,
      `dialog.querySelector('[data-accept-confirm]')?.addEventListener('click',e=>{e.preventDefault();if(typeof dialog.close==='function')dialog.close('confirm');});`,
      `if(typeof HTMLDialogElement!=='undefined'&&!('closedBy' in HTMLDialogElement.prototype)){`,
      `dialog.addEventListener('click',e=>{if(e.target!==dialog||typeof dialog.getBoundingClientRect!=='function')return;const r=dialog.getBoundingClientRect();const inside=r.top<=e.clientY&&e.clientY<=r.top+r.height&&r.left<=e.clientX&&e.clientX<=r.left+r.width;if(!inside&&r.width>0&&r.height>0)dialog.close('');});`,
      `}`,
      `dialog.addEventListener('close',()=>{`,
      `const choice=dialog.returnValue;dialog.returnValue='';`,
      `if(choice==='confirm'){`,
      `root.setAttribute('data-quote-stage','pi');`,
      `if(piPanel)piPanel.hidden=false;`,
      `const h1=document.querySelector('main h1');`,
      `const nextTitle=root.getAttribute('data-pi-confirmed-title');`,
      `if(h1&&nextTitle)h1.textContent=nextTitle;`,
      `if(piCta&&typeof piCta.focus==='function')piCta.focus();`,
      `}else if(lastInvoker&&document.activeElement!==lastInvoker&&typeof lastInvoker.focus==='function'){`,
      `lastInvoker.focus();`,
      `}`,
      `});`,
      `if(root.getAttribute('data-auto-open-accept')==='true'){lastInvoker=trigger;openModal();}`,
      `}`,
    )
  }

  if (params.hasRevisionForm) {
    chunks.push(
      `const form=document.querySelector('form[data-quote-revision-form]');`,
      `const live=document.getElementById('quote-rev-live-region');`,
      `if(form){`,
      `const linkErr=(el,shown)=>{const id=el.dataset?.error;if(!id)return;const ids=(el.getAttribute('aria-describedby')||'').split(/\\s+/).filter(x=>x&&x!==id);if(shown)ids.push(id);if(ids.length)el.setAttribute('aria-describedby',ids.join(' '));else el.removeAttribute('aria-describedby');};`,
      `const sync=(el,forceInvalid=false)=>{if(!el||typeof el.setAttribute!=='function')return;const bad=forceInvalid||(el.validity?!el.validity.valid:!String(el.value||'').trim());el.classList?.toggle('user-invalid-fallback',bad);el.setAttribute('aria-invalid',bad?'true':'false');linkErr(el,bad);if(bad&&live){const msg=document.getElementById(el.dataset?.error||'');if(msg)live.textContent=msg.textContent||'';}};`,
      `form.querySelectorAll('input,textarea,select').forEach(el=>{el.addEventListener('blur',()=>sync(el));el.addEventListener('input',()=>{if(el.getAttribute('aria-invalid')==='true')sync(el);});el.addEventListener('invalid',()=>sync(el,true));});`,
      `}`,
    )
  }

  if (params.hasPrintTrigger) {
    chunks.push(
      `document.querySelector('[data-print-trigger]')?.addEventListener('click',()=>{if(typeof window!=='undefined'&&typeof window.print==='function')window.print();});`,
    )
  }

  chunks.push('})();')
  return chunks.join('')
}

/**
 * UI-PAY-01 (`QUOTE-PAY-AC-QUOTE-STATES`) 多状态买家报价单、接受确认弹窗、修订表单/回执、历史版本取代、
 * 过期/撤回隐私安全页、样品单简化版式与 A4 打印预览渲染器。
 */
export function renderBuyerQuoteAcPage(input: BuyerQuoteAcPageInput): RenderedBuyerPageArtifact {
  const copy = getBuyerQuoteAcCopy(input.locale)
  const state: BuyerQuoteAcState = input.state ?? 'open'
  const variant: BuyerQuoteVariant = input.variant ?? 'standard'
  const printMode = input.printMode

  // 最高优先级红线：expired 与 revoked 状态严禁在 HTML 任何位置（含 title / meta / 正文 / 属性 / 脚本）泄露金额、SKU 或买方私密明细
  if (state === 'expired' || state === 'revoked') {
    const isExpired = state === 'expired'
    const neutralTitle = isExpired ? copy.expiredTitle : copy.revokedTitle
    const neutralBadge = isExpired ? copy.expiredBadge : copy.revokedBadge
    const neutralBody = isExpired ? copy.expiredBody : copy.revokedBody
    const contactSafeHref = sanitizeHref(input.contactSafeHref, '/inquiry')

    const neutralMainHtml = [
      `<div class="bt-quote-ac-root" data-quote-ac-root data-quote-state="${escapeHtml(state)}" data-quote-variant="${escapeHtml(variant)}" data-quote-stage="inactive">`,
      `<section class="bt-card" style="max-inline-size:40rem;margin-inline:auto;padding-block:2rem;padding-inline:1.5rem" data-quote-neutral-safe="${escapeHtml(state)}">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowNeutral)}</p>`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(neutralBadge)}</span>`,
      `<h1 style="margin-block-start:0.75rem">${escapeHtml(neutralTitle)}</h1>`,
      `<p style="color:var(--bt-text-muted)">${escapeHtml(neutralBody)}</p>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(contactSafeHref)}" data-primary-action="contact-safe" data-contact-safe-cta="true">${escapeHtml(copy.contactSafeCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId: 'P01_QUOTE_PI',
      figmaNodeId: isExpired ? '237:122015' : '237:122055',
      title: neutralTitle,
      description: neutralBody,
      noindex: true,
      shell: { ...input, activeNav: 'quote', includeStickyMobileBar: false },
      mainHtml: neutralMainHtml,
      extraCss: QUOTE_AC_EXTRA_CSS,
    })
  }

  const lineItems = input.lineItems ?? []
  const currency = input.currency ?? 'USD'
  const grandTotal = input.grandTotal ?? '—'
  const incoterms = input.incoterms ?? ''
  const validUntil = input.validUntil ?? ''
  const buyerCompany = input.buyerCompany ?? ''
  const piNumber = input.piNumber ?? input.quoteNo
  const checkoutHref = sanitizeHref(input.checkoutHref, '#checkout')
  const pdfHref = sanitizeHref(input.pdfHref, '#pdf')
  const revisionHref = sanitizeHref(input.revisionActionHref, '#revision')
  const openQuoteHref = sanitizeHref(input.openQuoteHref, '#quote')

  // A4 打印预览模式（qpdf / qpdfcn / pipdf）
  if (printMode) {
    const printTitle = printMode === 'pipdf' ? copy.printPipdfTitle : printMode === 'qpdfcn' ? copy.printQpdfCnTitle : copy.printQpdfTitle
    const docRefNo = printMode === 'pipdf' ? piNumber : input.quoteNo
    const verifyCode = input.verificationCode ?? `VRF-${docRefNo}-${input.versionLabel}`
    const verifyPath = input.verificationPath ?? `/_api/invoice-verify/${encodeURIComponent(verifyCode)}`

    const printMainHtml = [
      `<div class="bt-quote-ac-root" data-quote-ac-root data-quote-state="${escapeHtml(state)}" data-quote-variant="${escapeHtml(variant)}" data-quote-stage="${printMode === 'pipdf' ? 'pi' : 'quote'}" data-quote-print="${escapeHtml(printMode)}">`,
      `<div class="bt-print-toolbar bt-no-print">`,
      `<span class="bt-badge">${escapeHtml(copy.eyebrowPrint)} · A4 (210mm)</span>`,
      `<div class="bt-actions" style="margin-block-start:0">`,
      `<button type="button" class="bt-btn bt-btn-primary" data-primary-action="print-document" data-print-trigger="true">${escapeHtml(copy.printActionCta)}</button>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(openQuoteHref)}">${escapeHtml(copy.printBackToQuoteCta)}</a>`,
      `</div>`,
      `</div>`,
      `<article class="bt-card bt-print-sheet" data-print-sheet="${escapeHtml(printMode)}" data-print-format="A4">`,
      `<div class="bt-print-header">`,
      `<div>`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowPrint)}</p>`,
      `<h1>${escapeHtml(printTitle)}</h1>`,
      `<p class="bt-mono" style="margin:0;font-weight:700">${escapeHtml(docRefNo)} · ${escapeHtml(input.versionLabel)}</p>`,
      validUntil ? `<p class="bt-field-hint" style="margin-block-start:0.25rem">${escapeHtml(copy.validUntilPrefix)} ${escapeHtml(validUntil)}</p>` : '',
      `</div>`,
      renderPlatformQrPlaceholderHtml(copy, verifyCode, verifyPath),
      `</div>`,
      `<dl class="bt-kv-list" style="margin-block-end:1.25rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.printSellerLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
      buyerCompany ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.printBuyerLabel)}</dt><dd>${escapeHtml(buyerCompany)}</dd></div>` : '',
      incoterms || currency
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.printIncotermsLabel)}</dt><dd>${escapeHtml([incoterms, currency].filter(Boolean).join(' · '))}</dd></div>`
        : '',
      input.termsSummary ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.termsSummaryLabel)}</dt><dd>${escapeHtml(input.termsSummary)}</dd></div>` : '',
      `</dl>`,
      renderLineItemsTableHtml(copy, lineItems, currency, grandTotal),
      `<div style="margin-block-start:1.25rem">`,
      renderMilestonesOrSampleSummaryHtml(input, copy, variant),
      `</div>`,
      `</article>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P01_QUOTE_PI',
      figmaNodeId: '237:124217',
      title: `${printTitle} ${docRefNo}`,
      description: `${docRefNo} (${input.versionLabel})`,
      noindex: true,
      shell: { ...input, activeNav: 'quote', includeStickyMobileBar: false },
      mainHtml: printMainHtml,
      extraCss: QUOTE_AC_EXTRA_CSS,
      inlineJs: buildQuoteAcInlineJs({
        hasAcceptDialog: false,
        hasRevisionForm: false,
        hasPrintTrigger: true,
      }),
    })
  }

  // 状态 5：superseded（历史版本已被 vN 取代）
  if (state === 'superseded') {
    const latestVersion = input.supersededByVersion ?? 'v2'
    const latestQuoteHref = sanitizeHref(input.latestQuoteHref, '#latest-quote')
    const h1Title = copy.supersededTitle(latestVersion)
    const noticeBody = copy.supersededBody(input.versionLabel, latestVersion)

    const supersededMainHtml = [
      `<div class="bt-quote-ac-root" data-quote-ac-root data-quote-state="superseded" data-quote-variant="${escapeHtml(variant)}" data-quote-stage="superseded">`,
      `<section class="bt-page-head">`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.supersededBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.quoteNo)} · ${escapeHtml(input.versionLabel)} → ${escapeHtml(latestVersion)}</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.5rem">${escapeHtml(h1Title)}</h1>`,
      `</section>`,
      `<section class="bt-card" style="max-inline-size:44rem" data-superseded-notice="true">`,
      `<div class="bt-alert bt-alert-warning" role="status"><p style="margin:0">${escapeHtml(noticeBody)}</p></div>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(latestQuoteHref)}" data-primary-action="open-latest-version" data-open-latest-quote="true">${escapeHtml(copy.openLatestVersionCta(latestVersion))}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId: 'P01_QUOTE_PI',
      figmaNodeId: '237:121849',
      title: `${h1Title} · ${input.quoteNo}`,
      description: noticeBody,
      noindex: true,
      shell: { ...input, activeNav: 'quote', includeStickyMobileBar: false },
      mainHtml: supersededMainHtml,
      extraCss: QUOTE_AC_EXTRA_CSS,
      inlineJs: buildQuoteAcInlineJs({
        hasAcceptDialog: false,
        hasRevisionForm: false,
        hasPrintTrigger: false,
        stateSummaryNote: copy.supersededScriptSummary(latestVersion),
      }),
    })
  }

  // 状态 3：revision_form（申请修订表单：数量 / 交期 / 备注）
  if (state === 'revision_form') {
    const revisionAction = sanitizeHref(input.revisionFormAction, '/_api/quote/revision')
    const defaultQty =
      input.revisionDraft?.requestedQuantity !== undefined
        ? String(input.revisionDraft.requestedQuantity)
        : lineItems[0]
          ? String(Math.max(1, Math.trunc(lineItems[0].quantity)))
          : ''
    const defaultLeadTime = input.revisionDraft?.requestedLeadTime ?? ''
    const defaultNotes = input.revisionDraft?.revisionNotes ?? ''

    const revisionFormMainHtml = [
      `<div class="bt-quote-ac-root" data-quote-ac-root data-quote-state="revision_form" data-quote-variant="${escapeHtml(variant)}" data-quote-stage="revision">`,
      `<section class="bt-page-head">`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.quoteNo)} · ${escapeHtml(input.versionLabel)}</span>`,
      variant === 'sample' ? `<span class="bt-badge">${escapeHtml(copy.sampleBadgeLabel)}</span>` : '',
      `</div>`,
      `<h1 style="margin-block-start:0.5rem">${escapeHtml(copy.revisionFormTitle)}</h1>`,
      `<p class="bt-subtitle">${escapeHtml(copy.revisionFormIntro)}</p>`,
      `</section>`,
      `<div class="bt-layout-2col">`,
      `<section class="bt-card" aria-label="${escapeHtml(copy.revisionFormTitle)}">`,
      `<form method="post" action="${escapeHtml(revisionAction)}" data-quote-revision-form="true" novalidate>`,
      `<div class="bt-field">`,
      `<label for="rev-quantity">${escapeHtml(copy.revisionQtyLabel)}</label>`,
      `<input id="rev-quantity" name="requestedQuantity" type="number" min="1" step="1" required value="${escapeHtml(defaultQty)}" placeholder="${escapeHtml(copy.revisionQtyPlaceholder)}" aria-invalid="false" data-error="rev-quantity-error">`,
      `<p id="rev-quantity-error" class="bt-error-msg">${escapeHtml(copy.revisionQtyError)}</p>`,
      `</div>`,
      `<div class="bt-field">`,
      `<label for="rev-lead-time">${escapeHtml(copy.revisionLeadTimeLabel)}</label>`,
      `<input id="rev-lead-time" name="requestedLeadTime" type="text" required value="${escapeHtml(defaultLeadTime)}" placeholder="${escapeHtml(copy.revisionLeadTimePlaceholder)}" aria-invalid="false" data-error="rev-lead-time-error">`,
      `<p id="rev-lead-time-error" class="bt-error-msg">${escapeHtml(copy.revisionLeadTimeError)}</p>`,
      `</div>`,
      `<div class="bt-field">`,
      `<label for="rev-notes">${escapeHtml(copy.revisionNotesLabel)}</label>`,
      `<textarea id="rev-notes" name="revisionNotes" rows="4" required placeholder="${escapeHtml(copy.revisionNotesPlaceholder)}" aria-invalid="false" data-error="rev-notes-error">${escapeHtml(defaultNotes)}</textarea>`,
      `<p id="rev-notes-error" class="bt-error-msg">${escapeHtml(copy.revisionNotesError)}</p>`,
      `</div>`,
      `<div id="quote-rev-live-region" class="bt-visually-hidden" aria-live="polite"></div>`,
      `<div class="bt-actions">`,
      `<button type="submit" class="bt-btn bt-btn-primary bt-btn-block" data-primary-action="submit-revision" data-revision-submit="true">${escapeHtml(copy.submitRevisionCta)}</button>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(openQuoteHref)}">${escapeHtml(copy.cancelRevisionCta)}</a>`,
      `</div>`,
      `</form>`,
      `</section>`,
      `<aside class="bt-card" aria-label="${escapeHtml(copy.lineItemsSectionLabel)}">`,
      renderLineItemsTableHtml(copy, lineItems, currency, grandTotal),
      `</aside>`,
      `</div>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P01_QUOTE_PI',
      figmaNodeId: '237:121787',
      title: `${copy.revisionFormTitle} · ${input.quoteNo}`,
      description: copy.revisionFormIntro,
      noindex: true,
      shell: { ...input, activeNav: 'quote' },
      mainHtml: revisionFormMainHtml,
      extraCss: QUOTE_AC_EXTRA_CSS,
      inlineJs: buildQuoteAcInlineJs({
        hasAcceptDialog: false,
        hasRevisionForm: true,
        hasPrintTrigger: false,
      }),
    })
  }

  // 状态 4：revision_recorded（修订回执已记录）
  if (state === 'revision_recorded') {
    const receiptCode = input.revisionReceiptCode ?? 'REV-PENDING'

    const recordedMainHtml = [
      `<div class="bt-quote-ac-root" data-quote-ac-root data-quote-state="revision_recorded" data-quote-variant="${escapeHtml(variant)}" data-quote-stage="revision_recorded">`,
      `<section class="bt-card" style="max-inline-size:44rem;margin-inline:auto">`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(copy.revisionRecordedBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(input.quoteNo)} · ${escapeHtml(input.versionLabel)}</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.revisionRecordedTitle)}</h1>`,
      `<div class="bt-alert bt-alert-success" role="status">`,
      `<p style="margin:0">${escapeHtml(copy.revisionRecordedBody)}</p>`,
      `<p style="margin:0.45rem 0 0"><strong>${escapeHtml(copy.revisionReceiptLabel)}:</strong> <span class="bt-mono" data-revision-receipt-code="true">${escapeHtml(receiptCode)}</span></p>`,
      `</div>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(openQuoteHref)}" data-primary-action="back-to-quote">${escapeHtml(copy.backToQuoteCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId: 'P01_QUOTE_PI',
      figmaNodeId: '237:121787',
      title: `${copy.revisionRecordedTitle} · ${input.quoteNo}`,
      description: `${copy.revisionReceiptLabel}: ${receiptCode}`,
      noindex: true,
      shell: { ...input, activeNav: 'quote', includeStickyMobileBar: false },
      mainHtml: recordedMainHtml,
      extraCss: QUOTE_AC_EXTRA_CSS,
    })
  }

  // 状态 1 & 2：open / accept_confirm（含标准版与 sample 样品简化版、原生 <dialog> 接受确认与 PI 阶段面板）
  const isPiStage = Boolean(input.piAccepted)
  const autoOpenAccept = state === 'accept_confirm'
  const dueMilestone = (input.milestones ?? []).find((m) => m.status === 'due') ?? (input.milestones ?? [])[0]
  const headingText =
    state === 'accept_confirm' ? copy.acceptConfirmTitle : isPiStage ? copy.piConfirmedTitle : variant === 'sample' ? copy.sampleOpenTitle : copy.openTitle

  const subtitleParts = [
    buyerCompany ? `${input.legalEntityName} → ${buyerCompany}` : input.legalEntityName,
    incoterms,
    currency,
    validUntil ? `${copy.validUntilPrefix} ${validUntil}` : '',
  ].filter(Boolean)

  const termsSummaryCombined = [[incoterms, validUntil ? `${copy.validUntilPrefix} ${validUntil}` : ''].filter(Boolean).join(' · '), input.termsSummary ?? '']
    .filter(Boolean)
    .join(' — ')

  const piPrintHref = sanitizeHref(input.pdfHref, '#pipdf')

  const openOrAcceptMainHtml = [
    `<div class="bt-quote-ac-root" data-quote-ac-root data-quote-state="${escapeHtml(state)}" data-quote-variant="${escapeHtml(variant)}" data-quote-stage="${isPiStage ? 'pi' : 'quote'}"${autoOpenAccept ? ' data-auto-open-accept="true"' : ''} data-pi-confirmed-title="${escapeHtml(copy.piConfirmedTitle)}">`,
    `<section class="bt-page-head">`,
    `<p class="bt-eyebrow">${escapeHtml(variant === 'sample' ? copy.eyebrowSample : copy.eyebrowStandard)}</p>`,
    `<div class="bt-chip-row" style="margin-block-start:0">`,
    input.trustBadgeLabel ? `<span class="bt-badge bt-badge-success">${escapeHtml(input.trustBadgeLabel)}</span>` : '',
    `<span class="bt-badge bt-mono">${escapeHtml(input.quoteNo)} · ${escapeHtml(input.versionLabel)}</span>`,
    variant === 'sample' ? `<span class="bt-badge">${escapeHtml(copy.sampleBadgeLabel)}</span>` : '',
    `</div>`,
    `<h1 style="margin-block-start:0.5rem">${escapeHtml(headingText)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(subtitleParts.join(' · '))}</p>`,
    `</section>`,
    `<section id="quote-pi-confirmed-panel" class="bt-card bt-pi-panel" data-pi-confirmed-panel="true" role="status" aria-live="polite"${isPiStage ? '' : ' hidden'}>`,
    `<div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:0.75rem;align-items:center">`,
    `<div>`,
    `<span class="bt-badge bt-badge-success">${escapeHtml(copy.piConfirmedBadge)}</span>`,
    `<p style="margin:0.5rem 0 0.25rem;font-weight:600">${escapeHtml(copy.piNumberLabel)}: <span class="bt-mono">${escapeHtml(piNumber)} (${escapeHtml(input.versionLabel)})</span></p>`,
    `<p class="bt-field-hint">${escapeHtml(copy.piConfirmedBody)}</p>`,
    `</div>`,
    `<div class="bt-actions" style="margin-block-start:0">`,
    `<a class="bt-btn bt-btn-primary" href="${escapeHtml(checkoutHref)}" data-pi-checkout-cta="true">${escapeHtml(copy.piProceedCheckoutCta)}</a>`,
    `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(piPrintHref)}">${escapeHtml(copy.piPrintCta)}</a>`,
    `</div>`,
    `</div>`,
    `</section>`,
    `<div class="bt-layout-2col">`,
    `<section class="bt-card" aria-label="${escapeHtml(copy.lineItemsSectionLabel)}">`,
    renderLineItemsTableHtml(copy, lineItems, currency, grandTotal),
    input.termsSummary
      ? `<div class="bt-alert" style="margin-block-end:0"><strong>${escapeHtml(copy.termsSummaryLabel)}</strong><p style="margin:0.3rem 0 0">${escapeHtml(input.termsSummary)}</p></div>`
      : '',
    `</section>`,
    `<section class="bt-card" aria-label="${escapeHtml(variant === 'sample' ? copy.sampleSummaryTitle : copy.paymentStagesTitle)}">`,
    renderMilestonesOrSampleSummaryHtml(input, copy, variant),
    `<div class="bt-actions">`,
    `<button type="button" id="quote-accept-trigger" class="bt-btn bt-btn-primary bt-btn-block" data-primary-action="accept-quote" data-quote-accept-trigger="true" command="show-modal" commandfor="quote-accept-dialog">${escapeHtml(copy.acceptQuoteCta)}</button>`,
    `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(pdfHref)}">${escapeHtml(copy.openPrintPreviewCta)}</a>`,
    `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(revisionHref)}">${escapeHtml(copy.requestRevisionCta)}</a>`,
    `</div>`,
    `</section>`,
    `</div>`,
    `<dialog id="quote-accept-dialog" class="bt-quote-dialog" closedby="any" aria-labelledby="quote-accept-dialog-title" data-quote-accept-dialog="true">`,
    `<h2 id="quote-accept-dialog-title" style="margin-block-end:0.25rem">${escapeHtml(copy.dialogTitle)}</h2>`,
    `<p class="bt-field-hint">${escapeHtml(copy.dialogIntro)}</p>`,
    `<dl class="bt-kv-list" data-accept-summary="true">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.dialogQuoteVersionLabel)}</dt><dd class="bt-mono" data-accept-version="true">${escapeHtml(input.quoteNo)} · ${escapeHtml(input.versionLabel)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.dialogTotalAmountLabel)}</dt><dd class="bt-mono" data-accept-amount="true">${escapeHtml(grandTotal)}</dd></div>`,
    variant !== 'sample' && dueMilestone
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.dialogDueNowLabel)}</dt><dd class="bt-mono">${escapeHtml(dueMilestone.title)} · ${escapeHtml(dueMilestone.amount)}</dd></div>`
      : '',
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.dialogTermsLabel)}</dt><dd data-accept-terms="true">${escapeHtml(termsSummaryCombined || incoterms || '—')}</dd></div>`,
    `</dl>`,
    `<form method="dialog" data-accept-dialog-form="true">`,
    `<div class="bt-actions" style="justify-content:flex-end">`,
    `<button type="submit" value="cancel" class="bt-btn bt-btn-secondary" data-accept-cancel="true" autofocus>${escapeHtml(copy.dialogCancelCta)}</button>`,
    `<button type="submit" value="confirm" class="bt-btn bt-btn-primary" data-accept-confirm="true">${escapeHtml(copy.dialogConfirmCta)}</button>`,
    `</div>`,
    `</form>`,
    `</dialog>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return renderBuyerShellDocument({
    pageId: 'P01_QUOTE_PI',
    figmaNodeId: '237:121693',
    title: `${headingText} ${input.quoteNo}`,
    description: `${input.quoteNo} (${input.versionLabel}) · ${grandTotal}`,
    noindex: true,
    shell: { ...input, activeNav: 'quote' },
    mainHtml: openOrAcceptMainHtml,
    extraCss: QUOTE_AC_EXTRA_CSS,
    inlineJs: buildQuoteAcInlineJs({
      hasAcceptDialog: true,
      hasRevisionForm: false,
      hasPrintTrigger: false,
    }),
  })
}
