// QUOTE-PAY-AC-OUTCOME-STATES (UI-PAY-03 / P1) · 买家支付结果与链接失效段 7 状态模块化渲染器
// 对齐 Figma BX /ac_ 7 态 × D1280/M390（14 帧）+ P04（1 帧）：
//   processing / failed / paid / receipt / link_expired / link_disabled / link_used
// 代表节点：237:125238 / 237:125302 / 237:125350 / 237:125420 / 237:125482 / 237:125562
// 核心业务与安全红线：
// 1. processing：无障碍轮询提示区携带 role="status" + aria-live="polite"，明确提示“正在向支付机构确认结果”，
//    严禁任何自动跳转（零 meta refresh、零自动 window.location / 定时器重定向），仅提供手动刷新/查看状态入口；
// 2. failed：展示清晰失败原因摘要与安全重试支付入口，自动对堆栈、内部路径、密钥及银行卡号 PAN/CVV 做严格安全脱敏；
// 3. paid & receipt：paid 展示到账确认、交易参考号与金额摘要；receipt 展示正式电子收款回执、收据编号、平台核验二维码占位与下载收据 PDF 链接；
// 4. link_expired / link_disabled / link_used 三种失效态：统一中性引导“联系销售重新发链接”，
//    HTML 全文（含 title / meta / 正文 / 属性 / 脚本）严禁泄露任何金额或 SKU，且严禁出现任何付款按钮或付款提交表单；
// 5. en / zh-CN / zh-TW（及 ar RTL 兜底）对称文案，桌面 1280 / 手机 390 响应式与 >=44px 触控目标，
//    全页 noindex, nofollow，零第三方脚本，Tokens v2 零硬编码十六进制色值，100% 通过 auditBuyerTemplateHtml。

import type { SiteLocale } from '@platform/core'
import { type BuyerPageShellOptions, type RenderedBuyerPageArtifact, renderBuyerShellDocument } from './buyer-pages-templates.ts'

export const BUYER_OUTCOME_AC_STATES = ['processing', 'failed', 'paid', 'receipt', 'link_expired', 'link_disabled', 'link_used'] as const

export type BuyerOutcomeAcState = (typeof BUYER_OUTCOME_AC_STATES)[number]

export const BUYER_OUTCOME_INVALIDATED_STATES = ['link_expired', 'link_disabled', 'link_used'] as const

export type BuyerOutcomeInvalidatedState = (typeof BUYER_OUTCOME_INVALIDATED_STATES)[number]

export interface BuyerOutcomeLineItemInput {
  readonly sku: string
  readonly description: string
  readonly quantity: number
  readonly unitPrice?: string
  readonly lineTotal?: string
}

export interface BuyerOutcomeFulfillmentStepInput {
  readonly label: string
  readonly state: 'done' | 'active' | 'pending'
}

export interface BuyerOutcomeAcPageInput extends BuyerPageShellOptions {
  readonly outcome: BuyerOutcomeAcState
  readonly piNumber: string
  readonly versionLabel?: string
  readonly amountDisplay?: string
  readonly acMode?: boolean
  readonly trustBadgeLabel?: string
  readonly milestoneLabel?: string
  readonly buyerCompany?: string
  readonly lineItems?: readonly BuyerOutcomeLineItemInput[]
  readonly transactionId?: string
  readonly paymentMethodLabel?: string
  readonly paidAtLabel?: string
  readonly receiptNumber?: string
  readonly receiptViewHref?: string
  readonly receiptPdfHref?: string
  readonly statusRefreshHref?: string
  readonly statusEndpointPath?: string
  readonly failureReason?: string
  readonly failureCode?: string
  readonly retryCheckoutHref?: string
  readonly orderProgressHref?: string
  readonly uploadedSlipFilename?: string
  readonly remittanceRef?: string
  readonly fulfillmentSteps?: readonly BuyerOutcomeFulfillmentStepInput[]
  readonly latestPiHref?: string
  readonly reuploadSlipHref?: string
  readonly contactSalesHref?: string
  readonly verificationCode?: string
  readonly verificationPath?: string
}

type OutcomeCopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

export interface BuyerOutcomeAcCopy {
  readonly eyebrowSettlement: string
  readonly eyebrowReceipt: string
  readonly eyebrowInvalidated: string
  readonly processingBadge: string
  readonly processingTitle: string
  readonly processingLiveAnnouncement: string
  readonly processingHint: string
  readonly processingRefreshCta: string
  readonly processingContactCta: string
  readonly failedBadge: string
  readonly failedTitle: string
  readonly failedSafeFundNotice: string
  readonly failedReasonLabel: string
  readonly failedCodeLabel: string
  readonly failedDefaultReason: string
  readonly failedSanitizedReason: string
  readonly failedRetryCta: string
  readonly failedContactCta: string
  readonly paidBadge: string
  readonly paidTitle: string
  readonly paidIntro: string
  readonly paidViewReceiptCta: string
  readonly paidOrderProgressCta: string
  readonly receiptBadge: string
  readonly receiptTitle: string
  readonly receiptDownloadPdfCta: string
  readonly receiptPrintCta: string
  readonly receiptNoLabel: string
  readonly piNoLabel: string
  readonly milestoneStageLabel: string
  readonly amountSummaryLabel: string
  readonly transactionRefLabel: string
  readonly paymentChannelLabel: string
  readonly paidTimeLabel: string
  readonly sellerEntityLabel: string
  readonly buyerOrgLabel: string
  readonly fulfillmentProgressLabel: string
  readonly qrSectionLabel: string
  readonly qrSvgTitle: string
  readonly qrCaptionPrefix: string
  readonly linkExpiredBadge: string
  readonly linkExpiredTitle: string
  readonly linkExpiredBody: string
  readonly linkDisabledBadge: string
  readonly linkDisabledTitle: string
  readonly linkDisabledBody: string
  readonly linkUsedBadge: string
  readonly linkUsedTitle: string
  readonly linkUsedBody: string
  readonly invalidatedContactSalesCta: string
}

const OUTCOME_AC_COPY: Readonly<Record<OutcomeCopyLang, BuyerOutcomeAcCopy>> = {
  en: {
    eyebrowSettlement: 'Order Settlement Verification · E3-06',
    eyebrowReceipt: 'A4 Electronic Settlement Receipt · P04',
    eyebrowInvalidated: 'Payment Link Status Notice',
    processingBadge: 'Confirming Settlement',
    processingTitle: 'Confirming Payment Result',
    processingLiveAnnouncement: 'Confirming settlement result with the payment institution… Please do not close this page or submit a duplicate payment.',
    processingHint:
      'Final settlement status updates once the signed notification from the payment institution arrives. This page never redirects automatically; use the button below whenever you want to check the latest status.',
    processingRefreshCta: 'Refresh Payment Status Manually',
    processingContactCta: 'Contact Sales Support',
    failedBadge: 'Payment Not Completed',
    failedTitle: 'Payment Could Not Be Completed',
    failedSafeFundNotice: 'No funds were captured for this attempt. You can safely return to checkout to retry or switch to verified bank wire.',
    failedReasonLabel: 'Failure Summary',
    failedCodeLabel: 'Reference Code',
    failedDefaultReason: 'The payment institution could not authorize this payment attempt. Please verify your payment method or try another channel.',
    failedSanitizedReason:
      'The payment institution declined or interrupted this transaction (technical diagnostics hidden for cardholder security). Please retry safely from checkout.',
    failedRetryCta: 'Retry Payment Safely',
    failedContactCta: 'Contact Sales for Alternative Terms',
    paidBadge: 'Paid · Settlement Confirmed',
    paidTitle: 'Payment Confirmed',
    paidIntro: 'Your milestone settlement has been verified and recorded against the locked Proforma Invoice.',
    paidViewReceiptCta: 'Open Official Electronic Receipt',
    paidOrderProgressCta: 'View Order Fulfillment Progress',
    receiptBadge: 'Official Receipt Issued',
    receiptTitle: 'Official Electronic Payment Receipt',
    receiptDownloadPdfCta: 'Download Official Receipt PDF',
    receiptPrintCta: 'Print / Save A4 Receipt',
    receiptNoLabel: 'Receipt No.',
    piNoLabel: 'Proforma Invoice',
    milestoneStageLabel: 'Settlement Stage',
    amountSummaryLabel: 'Confirmed Paid Amount',
    transactionRefLabel: 'Transaction Reference',
    paymentChannelLabel: 'Payment Channel',
    paidTimeLabel: 'Confirmed At',
    sellerEntityLabel: 'Beneficiary Legal Entity',
    buyerOrgLabel: 'Payer Organization',
    fulfillmentProgressLabel: 'Milestone Fulfillment Progress',
    qrSectionLabel: 'Platform Anti-Tamper Verification QR',
    qrSvgTitle: 'Platform payment receipt verification QR placeholder',
    qrCaptionPrefix: 'Verify receipt authenticity & beneficiary fingerprint',
    linkExpiredBadge: 'Validity Window Closed',
    linkExpiredTitle: 'Payment Link Expired',
    linkExpiredBody:
      'This payment link has passed its validity window. Commercial amounts and product models are hidden for trade privacy; please contact sales to request a new payment link.',
    linkDisabledBadge: 'Link Deactivated',
    linkDisabledTitle: 'Payment Link Deactivated',
    linkDisabledBody:
      'This payment link is no longer active because the quotation or settlement schedule was updated. Commercial figures are hidden; please contact sales to receive an updated link.',
    linkUsedBadge: 'Single-Use Link Completed',
    linkUsedTitle: 'Single-Use Payment Link Already Used',
    linkUsedBody:
      'This single-use payment link has already been completed. Payment controls are disabled to prevent duplicate charges, and commercial figures are hidden; contact sales if you need a new link.',
    invalidatedContactSalesCta: 'Contact Sales to Request a New Link',
  },
  'zh-CN': {
    eyebrowSettlement: '订单收款状态核验 · E3-06',
    eyebrowReceipt: 'A4 正式电子收款回执 · P04',
    eyebrowInvalidated: '收款链接状态提示',
    processingBadge: '结果确认中',
    processingTitle: '正在确认付款结果',
    processingLiveAnnouncement: '正在向支付机构确认结果，请勿关闭页面或重复发起付款…',
    processingHint: '最终入账结果以持牌支付机构签名通知为准。本页不会自动跳转，您可随时点击下方按钮手动刷新查看最新确认状态。',
    processingRefreshCta: '手动刷新查看最新状态',
    processingContactCta: '联系销售顾问协助',
    failedBadge: '付款未完成',
    failedTitle: '本次付款未成功 · 请安全重试',
    failedSafeFundNotice: '本次尝试未发生实际扣款。您可安全返回收银台重新发起支付，或改用已核验的银行电汇方式。',
    failedReasonLabel: '失败原因摘要',
    failedCodeLabel: '机构返回码',
    failedDefaultReason: '支付机构未能完成本次交易授权，请核对支付限额或更换付款方式后重试。',
    failedSanitizedReason: '支付机构未能完成本次交易（敏感卡号与底层技术细节已自动安全脱敏），资金未扣除，请返回安全收银台重试。',
    failedRetryCta: '返回安全收银台重试支付',
    failedContactCta: '联系销售获取电汇或新方案',
    paidBadge: '已支付 · 到账已确认',
    paidTitle: '付款已确认到账',
    paidIntro: '您的本期里程碑款项已通过签名核验并记入锁定形式发票台账。',
    paidViewReceiptCta: '查看正式电子收款回执',
    paidOrderProgressCta: '查看订单履约进度',
    receiptBadge: '正式回执已签发',
    receiptTitle: '正式电子收款回执',
    receiptDownloadPdfCta: '下载正式收据 PDF',
    receiptPrintCta: '打印 / 导出 A4 收据',
    receiptNoLabel: '正式收据编号',
    piNoLabel: '对应形式发票号',
    milestoneStageLabel: '结算里程碑阶段',
    amountSummaryLabel: '已确认实付金额',
    transactionRefLabel: '交易参考号',
    paymentChannelLabel: '支付清算通道',
    paidTimeLabel: '入账确认时间',
    sellerEntityLabel: '收款法定主体',
    buyerOrgLabel: '付款买方企业',
    fulfillmentProgressLabel: '订单里程碑履约进度',
    qrSectionLabel: '平台防篡改核验二维码占位',
    qrSvgTitle: '平台正式收款回执核验二维码占位图',
    qrCaptionPrefix: '扫码核对电子收据真伪与锁定收款主体指纹',
    linkExpiredBadge: '链接已过有效期',
    linkExpiredTitle: '收款链接已过有效期',
    linkExpiredBody: '该收款链接已超过约定付款有效期。为保护外贸商业隐私，页面不展示任何金额或产品型号，请联系销售重新发链接。',
    linkDisabledBadge: '链接已停用',
    linkDisabledTitle: '收款链接已停用',
    linkDisabledBody: '该收款链接已随报价版本更新或收款计划调整而停用。页面已隐藏所有金额与产品型号，请联系销售重新发链接。',
    linkUsedBadge: '单次链接已使用',
    linkUsedTitle: '此单次收款链接已使用完毕',
    linkUsedBody: '该单次有效收款链接已完成使命。为防止重复扣款并保护商业隐私，所有付款入口与金额明细均已关闭，如需后续款项链接请联系销售重新发链接。',
    invalidatedContactSalesCta: '联系销售重新发链接',
  },
  'zh-TW': {
    eyebrowSettlement: '訂單收款進度查核 · E3-06',
    eyebrowReceipt: 'A4 正式電子收款憑單 · P04',
    eyebrowInvalidated: '收款連結服務提示',
    processingBadge: '作業查核中',
    processingTitle: '正在確認付款結果',
    processingLiveAnnouncement: '正在向支付機構確認結果，請勿關閉頁面或重複發起付款…',
    processingHint: '最終入帳紀錄以持牌支付機構簽章通知為準。本頁絕不自動跳轉，您可隨時點擊下方按鈕手動重新整理以檢視最新進度。',
    processingRefreshCta: '手動重新整理檢視進度',
    processingContactCta: '聯絡業務專員協助',
    failedBadge: '交易尚未完成',
    failedTitle: '本次付款尚未完成 · 請安全重試',
    failedSafeFundNotice: '本次嘗試並未產生實際扣款。您可安心返回收銀台重新發起付款，或改採經查核的銀行電匯管道。',
    failedReasonLabel: '未完成原因摘要',
    failedCodeLabel: '機構回覆碼',
    failedDefaultReason: '支付機構未能完成本次交易授權，請檢視卡片額度或改用其他付款管道後重試。',
    failedSanitizedReason: '支付機構未能完成本次扣款（敏感卡號與底層技術細節已自動安全遮罩），款項並未扣除，請返回安全收銀台重試。',
    failedRetryCta: '返回安全收銀台重試付款',
    failedContactCta: '聯絡業務取得電匯或替代方案',
    paidBadge: '已付清 · 入帳完成',
    paidTitle: '付款已確認入帳',
    paidIntro: '您的本期分期款項已通過簽章查核，並正式登錄至鎖定形式發票帳冊。',
    paidViewReceiptCta: '檢視正式電子收款憑單',
    paidOrderProgressCta: '檢視訂單履約進度',
    receiptBadge: '正式憑單已核發',
    receiptTitle: '正式電子收款收據',
    receiptDownloadPdfCta: '下載正式收據 PDF',
    receiptPrintCta: '列印 / 儲存 A4 收據',
    receiptNoLabel: '正式收據編號',
    piNoLabel: '對應形式發票號',
    milestoneStageLabel: '結算分期階段',
    amountSummaryLabel: '實付入帳總額',
    transactionRefLabel: '交易參考編號',
    paymentChannelLabel: '支付清算管道',
    paidTimeLabel: '入帳登錄時間',
    sellerEntityLabel: '收款法定主體',
    buyerOrgLabel: '付款買方企業',
    fulfillmentProgressLabel: '訂單分期履約進度',
    qrSectionLabel: '平台防篡改查核行動條碼佔位',
    qrSvgTitle: '平台正式收款憑單查核行動條碼佔位圖',
    qrCaptionPrefix: '掃碼比對收據真偽與鎖定收款主體指紋',
    linkExpiredBadge: '連結逾越時限',
    linkExpiredTitle: '收款連結已逾越付款時限',
    linkExpiredBody: '此收款連結已超過約定付款時限。為守護商務機密與交易隱私，頁面已隱藏所有款項數字與產品型號，請聯絡業務重新發送連結。',
    linkDisabledBadge: '連結已關閉',
    linkDisabledTitle: '收款連結經賣家關閉作廢',
    linkDisabledBody: '此收款連結因報價版本更新或收款排程調整而不再開放。頁面不顯示任何歷史價格或產品型號，請聯絡業務重新發送連結。',
    linkUsedBadge: '單次連結已核銷',
    linkUsedTitle: '此單次收款連結業已核銷完畢',
    linkUsedBody: '此單次專用收款連結已完成核銷。為杜絕重複扣款並保護商務隱私，所有付款入口與款項明細皆已關閉，如需新階段收款請聯絡業務重新發送連結。',
    invalidatedContactSalesCta: '聯絡業務重新發送連結',
  },
  ar: {
    eyebrowSettlement: 'التحقق من تسوية الطلب · E3-06',
    eyebrowReceipt: 'إيصال الدفع الإلكتروني الرسمي · P04',
    eyebrowInvalidated: 'إشعار حالة رابط الدفع',
    processingBadge: 'قيد تأكيد النتيجة',
    processingTitle: 'جاري تأكيد نتيجة الدفع',
    processingLiveAnnouncement: 'جاري تأكيد نتيجة التسوية مع مؤسسة الدفع… يرجى عدم إغلاق الصفحة أو تكرار الدفع.',
    processingHint: 'يتم تحديث الحالة النهائية فور وصول الإشعار الموقّع من مؤسسة الدفع. لا تتم إعادة التوجيه تلقائياً؛ يمكنك التحديث يدوياً أدناه.',
    processingRefreshCta: 'تحديث حالة الدفع يدوياً',
    processingContactCta: 'التواصل مع فريق المبيعات',
    failedBadge: 'لم يكتمل الدفع',
    failedTitle: 'تعذر إتمام عملية الدفع',
    failedSafeFundNotice: 'لم يتم خصم أي مبلغ خلال هذه المحاولة. يمكنك العودة بأمان لإعادة المحاولة أو اختيار التحويل البنكي.',
    failedReasonLabel: 'ملخص السبب',
    failedCodeLabel: 'رمز المرجع',
    failedDefaultReason: 'تعذر على مؤسسة الدفع تفويض هذه العملية. يرجى التحقق من وسيلة الدفع أو المحاولة مجدداً.',
    failedSanitizedReason: 'تعذر إتمام العملية لدى مؤسسة الدفع (تم إخفاء التفاصيل التقنية لحماية حامل البطاقة). يرجى إعادة المحاولة بأمان.',
    failedRetryCta: 'إعادة محاولة الدفع بأمان',
    failedContactCta: 'التواصل مع المبيعات لخيارات بديلة',
    paidBadge: 'مدفوع · تم التأكيد',
    paidTitle: 'تم تأكيد استلام الدفعة',
    paidIntro: 'تم التحقق من تسوية الدفعة المرحلية وتسجيلها مقابل الفاتورة المبدئية المعتمدة.',
    paidViewReceiptCta: 'فتح الإيصال الإلكتروني الرسمي',
    paidOrderProgressCta: 'عرض تقدم تنفيذ الطلب',
    receiptBadge: 'تم إصدار الإيصال الرسمي',
    receiptTitle: 'إيصال الدفع الإلكتروني الرسمي',
    receiptDownloadPdfCta: 'تنزيل الإيصال الرسمي PDF',
    receiptPrintCta: 'طباعة / حفظ إيصال A4',
    receiptNoLabel: 'رقم الإيصال الرسمي',
    piNoLabel: 'رقم الفاتورة المبدئية',
    milestoneStageLabel: 'مرحلة التسوية',
    amountSummaryLabel: 'المبلغ المدفوع المؤكد',
    transactionRefLabel: 'الرقم المرجعي للمعاملة',
    paymentChannelLabel: 'قناة الدفع',
    paidTimeLabel: 'وقت التأكيد',
    sellerEntityLabel: 'الكيان القانوني للمستفيد',
    buyerOrgLabel: 'مؤسسة المشتري',
    fulfillmentProgressLabel: 'تقدم تنفيذ المراحل',
    qrSectionLabel: 'رمز التحقق الرسمي للمنصة',
    qrSvgTitle: 'عنصر نائب لرمز الاستجابة السريعة للتحقق من الإيصال',
    qrCaptionPrefix: 'امسح الرمز للتحقق من صحة الإيصال وبصمة المستفيد',
    linkExpiredBadge: 'انتهت فترة الصلاحية',
    linkExpiredTitle: 'انتهت صلاحية رابط الدفع',
    linkExpiredBody: 'انتهت فترة صلاحية رابط الدفع هذا. تم إخفاء المبالغ والطرازات لحماية الخصوصية التجارية؛ يرجى التواصل مع المبيعات لإعادة إرسال الرابط.',
    linkDisabledBadge: 'تم إيقاف الرابط',
    linkDisabledTitle: 'تم إيقاف رابط الدفع',
    linkDisabledBody: 'لم يعد رابط الدفع هذا نشطاً بعد تحديث عرض السعر. تم إخفاء كافة المبالغ؛ يرجى التواصل مع المبيعات للحصول على رابط محدث.',
    linkUsedBadge: 'رابط لمرة واحدة مكتمل',
    linkUsedTitle: 'تم استخدام رابط الدفع المخصص لمرة واحدة',
    linkUsedBody: 'تم استخدام رابط الدفع هذا مسبقاً. تم تعطيل خيارات الدفع وإخفاء المبالغ لمنع الدفع المكرر؛ تواصل مع المبيعات لطلب رابط جديد.',
    invalidatedContactSalesCta: 'التواصل مع المبيعات لإعادة إرسال الرابط',
  },
}

export function getBuyerOutcomeAcCopy(locale: SiteLocale): BuyerOutcomeAcCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return OUTCOME_AC_COPY[locale]
  }
  return OUTCOME_AC_COPY.en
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

function sanitizeSafeActionHref(raw: string | undefined, fallback = '#outcome-main-card'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if ((trimmed.startsWith('/') && !trimmed.startsWith('//')) || trimmed.startsWith('#') || /^mailto:/i.test(trimmed)) {
    return trimmed
  }
  return fallback
}

const SENSITIVE_FAILURE_PATTERNS: readonly RegExp[] = [
  /(?:\d[ -]*?){12,19}/,
  /\b(?:cvv|cvc|cid|cvv2|pan|card[_-]?number|track[12])\b/i,
  /\bat\s+[\w$.<>[\]]+\s*\(/,
  /\bError:/i,
  /\bnode_modules\b/i,
  /\/(?:app|usr|var|home|working_dir)\//i,
  /\b(?:SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*\bFROM\b/i,
  /\bSQLSTATE\b/i,
  /\.[jt]sx?:\d+:\d+/,
  /\b(?:sk_live_|sk_test_|rk_live_|rk_test_|whsec_|pk_live_|Bearer\s+\S+)/i,
  /[\r\n]/,
]

/**
 * 脱敏支付失败原因摘要（UI-PAY-03）：
 * 自动拦截并替换银行卡号（12–19 位 PAN）、CVV、服务端堆栈、内部路径、SQL 报错与密钥，避免任何敏感信息泄露到买家 HTML。
 */
export function sanitizePaymentFailureReason(rawReason: string | undefined, locale: SiteLocale = 'en'): string {
  const copy = getBuyerOutcomeAcCopy(locale)
  if (!rawReason || typeof rawReason !== 'string') {
    return copy.failedDefaultReason
  }
  const trimmed = rawReason.trim()
  if (trimmed.length === 0) {
    return copy.failedDefaultReason
  }
  for (const pattern of SENSITIVE_FAILURE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return copy.failedSanitizedReason
    }
  }
  return trimmed.slice(0, 240)
}

function sanitizeFailureCode(rawCode: string | undefined): string | null {
  if (!rawCode || typeof rawCode !== 'string') return null
  const trimmed = rawCode.trim()
  if (!/^[A-Za-z0-9_:-]{2,36}$/.test(trimmed)) return null
  if (/\d{8,}/.test(trimmed)) return null
  if (/^(?:sk_|rk_|whsec_|pk_)/i.test(trimmed)) return null
  return trimmed
}

// 组件专属补充样式：严格采用 Tokens v2 CSS 变量（零硬编码十六进制色值、零 100vw、>=44px 触控目标、A4 打印适配与 prefers-reduced-motion 降级）。
const OUTCOME_AC_EXTRA_CSS = [
  '/* quote-ac-outcome-css-start */',
  '.bt-outcome-ac-root { display: grid; gap: 1.25rem; min-inline-size: 0; }',
  '.bt-outcome-card {',
  '  inline-size: 100%;',
  '  max-inline-size: 48rem;',
  '  margin-inline: auto;',
  '  min-inline-size: 0;',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-outcome-card :is(h1, h2) { text-wrap: balance; }',
  '.bt-outcome-polling-box {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  align-items: center;',
  '  gap: 0.75rem;',
  '  border: 1px solid var(--bt-warning);',
  '  background: var(--bt-warning-bg);',
  '  color: var(--bt-text);',
  '  border-radius: var(--bt-radius-md);',
  '  padding-block: 0.9rem;',
  '  padding-inline: 1rem;',
  '  margin-block: 0.85rem;',
  '}',
  '.bt-outcome-pulse {',
  '  inline-size: 0.75rem;',
  '  block-size: 0.75rem;',
  '  border-radius: 999px;',
  '  background: var(--bt-warning);',
  '  flex-shrink: 0;',
  '  animation: bt-outcome-blink 1.6s ease-in-out infinite;',
  '}',
  '@keyframes bt-outcome-blink {',
  '  0%, 100% { opacity: 1; }',
  '  50% { opacity: 0.35; }',
  '}',
  '@media (prefers-reduced-motion: reduce) {',
  '  .bt-outcome-pulse { animation: none; }',
  '}',
  '.bt-outcome-receipt-sheet {',
  '  inline-size: 100%;',
  '  max-inline-size: 210mm;',
  '  margin-inline: auto;',
  '  background: var(--bt-bg);',
  '  border: 1px solid var(--bt-border);',
  '  padding-block: 1.5rem;',
  '  padding-inline: 1.5rem;',
  '  min-inline-size: 0;',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-outcome-receipt-header {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  justify-content: space-between;',
  '  align-items: flex-start;',
  '  gap: 1rem;',
  '  padding-block-end: 1rem;',
  '  margin-block-end: 1rem;',
  '  border-block-end: 2px solid var(--bt-border);',
  '}',
  '.bt-outcome-qr-box {',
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
  '.bt-outcome-ac-root .bt-btn { min-block-size: var(--bt-target-min, 44px); }',
  '@page { size: A4; margin: 12mm; }',
  '@media print {',
  '  .bt-header, .bt-footer, .bt-mobile-sticky-bar, .bt-skip-link, .bt-no-print { display: none !important; }',
  '  body { background: var(--bt-bg); padding-block-end: 0 !important; }',
  '  .bt-main { padding-block: 0; }',
  '  .bt-container { max-inline-size: 210mm; padding-inline: 0; }',
  '  .bt-outcome-receipt-sheet { max-inline-size: 210mm; border: 0; padding-block: 0; padding-inline: 0; }',
  '}',
  '/* quote-ac-outcome-css-end */',
].join('\n')

function renderReceiptQrPlaceholderHtml(copy: BuyerOutcomeAcCopy, verificationCode: string, verificationPath: string): string {
  return [
    `<figure class="bt-outcome-qr-box" data-platform-verify-qr="true">`,
    `<svg viewBox="0 0 96 96" width="88" height="88" role="img" aria-labelledby="outcome-qr-title">`,
    `<title id="outcome-qr-title">${escapeHtml(copy.qrSvgTitle)}</title>`,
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

function renderFulfillmentStepsHtml(copy: BuyerOutcomeAcCopy, steps: readonly BuyerOutcomeFulfillmentStepInput[] | undefined): string {
  if (!steps || steps.length === 0) return ''
  const items = steps
    .map((s) => `<li class="bt-step ${s.state === 'done' ? 'bt-step-done' : s.state === 'active' ? 'bt-step-active' : ''}">${escapeHtml(s.label)}</li>`)
    .join('')
  return `<ol class="bt-steps" aria-label="${escapeHtml(copy.fulfillmentProgressLabel)}">${items}</ol>`
}

/**
 * UI-PAY-03 (`QUOTE-PAY-AC-OUTCOME-STATES`) 买家支付结果与链接失效段 7 状态模板渲染器。
 */
export function renderBuyerOutcomeAcPage(input: BuyerOutcomeAcPageInput): RenderedBuyerPageArtifact {
  const copy = getBuyerOutcomeAcCopy(input.locale)
  const outcome: BuyerOutcomeAcState = input.outcome

  // 最高优先级隐私与防重复付款红线：link_expired / link_disabled / link_used 三种失效态
  // HTML 全文（含 title / meta description / 正文 / 属性 / 脚本）严禁输出任何金额或 SKU，且严禁出现任何付款按钮或提交表单！
  if (outcome === 'link_expired' || outcome === 'link_disabled' || outcome === 'link_used') {
    const neutralMeta =
      outcome === 'link_expired'
        ? {
            figmaNodeId: '237:125482',
            badge: copy.linkExpiredBadge,
            title: copy.linkExpiredTitle,
            body: copy.linkExpiredBody,
          }
        : outcome === 'link_disabled'
          ? {
              figmaNodeId: '237:125522',
              badge: copy.linkDisabledBadge,
              title: copy.linkDisabledTitle,
              body: copy.linkDisabledBody,
            }
          : {
              figmaNodeId: '237:125562',
              badge: copy.linkUsedBadge,
              title: copy.linkUsedTitle,
              body: copy.linkUsedBody,
            }

    const contactSalesHref = sanitizeSafeActionHref(input.contactSalesHref, '/inquiry')

    const invalidatedMainHtml = [
      `<div class="bt-outcome-ac-root" data-outcome-ac-root data-outcome-state="${escapeHtml(outcome)}" data-outcome="${escapeHtml(outcome)}">`,
      `<section id="outcome-main-card" class="bt-card bt-outcome-card" style="padding-block:2rem;padding-inline:1.5rem" data-outcome-invalidated="${escapeHtml(outcome)}">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowInvalidated)}</p>`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(neutralMeta.badge)}</span>`,
      `<h1 style="margin-block-start:0.75rem">${escapeHtml(neutralMeta.title)}</h1>`,
      `<p style="color:var(--bt-text-muted)">${escapeHtml(neutralMeta.body)}</p>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(contactSalesHref)}" data-primary-action="contact-sales-reissue" data-contact-sales-cta="true">${escapeHtml(copy.invalidatedContactSalesCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: neutralMeta.figmaNodeId,
      title: neutralMeta.title,
      description: neutralMeta.body,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: invalidatedMainHtml,
      extraCss: OUTCOME_AC_EXTRA_CSS,
    })
  }

  const versionSuffix = input.versionLabel ? ` (${input.versionLabel})` : ''
  const piDisplay = `${input.piNumber}${versionSuffix}`
  const amountDisplay = input.amountDisplay ?? '—'
  const contactHref = sanitizeSafeActionHref(input.contactSalesHref, '/inquiry')

  // 状态 1：processing（向支付机构确认结果 · role="status" + aria-live="polite" · 严禁任何自动跳转）
  if (outcome === 'processing') {
    const refreshHref = sanitizeSafeActionHref(input.statusRefreshHref, '#outcome-main-card')
    const endpointAttr = input.statusEndpointPath
      ? ` data-status-endpoint="${escapeHtml(sanitizeSafeActionHref(input.statusEndpointPath, '/_api/pay/status'))}"`
      : ''

    const processingMainHtml = [
      `<div class="bt-outcome-ac-root" data-outcome-ac-root data-outcome-state="processing" data-outcome="processing"${endpointAttr}>`,
      `<section id="outcome-main-card" class="bt-card bt-outcome-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowSettlement)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.processingBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      input.trustBadgeLabel ? `<span class="bt-badge bt-badge-success">${escapeHtml(input.trustBadgeLabel)}</span>` : '',
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.processingTitle)}</h1>`,
      `<div class="bt-outcome-polling-box" role="status" aria-live="polite" aria-atomic="true" data-outcome-polling-status="true">`,
      `<span class="bt-outcome-pulse" aria-hidden="true"></span>`,
      `<strong>${escapeHtml(copy.processingLiveAnnouncement)}</strong>`,
      `</div>`,
      `<p class="bt-field-hint">${escapeHtml(copy.processingHint)}</p>`,
      `<dl class="bt-kv-list" style="margin-block:1rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
      input.milestoneLabel ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.milestoneStageLabel)}</dt><dd>${escapeHtml(input.milestoneLabel)}</dd></div>` : '',
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.amountSummaryLabel)}</dt><dd class="bt-mono">${escapeHtml(amountDisplay)}</dd></div>`,
      input.paymentMethodLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.paymentChannelLabel)}</dt><dd>${escapeHtml(input.paymentMethodLabel)}</dd></div>`
        : '',
      input.transactionId
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.transactionRefLabel)}</dt><dd class="bt-mono">${escapeHtml(input.transactionId)}</dd></div>`
        : '',
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(refreshHref)}" data-primary-action="refresh-payment-status" data-manual-status-refresh="true">${escapeHtml(copy.processingRefreshCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(contactHref)}" data-contact-sales-cta="true">${escapeHtml(copy.processingContactCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: '237:125238',
      title: `${copy.processingTitle} · ${input.piNumber}`,
      description: copy.processingLiveAnnouncement,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: processingMainHtml,
      extraCss: OUTCOME_AC_EXTRA_CSS,
    })
  }

  // 状态 2：failed（支付失败重试态 · 自动脱敏堆栈与卡号 · 提供安全重试支付入口）
  if (outcome === 'failed') {
    const safeReason = sanitizePaymentFailureReason(input.failureReason, input.locale)
    const safeCode = sanitizeFailureCode(input.failureCode)
    const retryHref = sanitizeSafeActionHref(input.retryCheckoutHref, '#outcome-main-card')

    const failedMainHtml = [
      `<div class="bt-outcome-ac-root" data-outcome-ac-root data-outcome-state="failed" data-outcome="failed">`,
      `<section id="outcome-main-card" class="bt-card bt-outcome-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowSettlement)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-danger">${escapeHtml(copy.failedBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.failedTitle)}</h1>`,
      `<div class="bt-alert bt-alert-danger" role="alert" data-failure-summary="true">`,
      `<strong>${escapeHtml(copy.failedReasonLabel)}</strong>`,
      `<p style="margin:0.35rem 0 0">${escapeHtml(safeReason)}</p>`,
      safeCode
        ? `<p class="bt-field-hint" style="margin:0.35rem 0 0">${escapeHtml(copy.failedCodeLabel)}: <span class="bt-mono">${escapeHtml(safeCode)}</span></p>`
        : '',
      `</div>`,
      `<p class="bt-field-hint">${escapeHtml(copy.failedSafeFundNotice)}</p>`,
      `<dl class="bt-kv-list" style="margin-block:1rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
      input.milestoneLabel ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.milestoneStageLabel)}</dt><dd>${escapeHtml(input.milestoneLabel)}</dd></div>` : '',
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.amountSummaryLabel)}</dt><dd class="bt-mono">${escapeHtml(amountDisplay)}</dd></div>`,
      `</dl>`,
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(retryHref)}" data-primary-action="retry-payment" data-retry-payment-cta="true">${escapeHtml(copy.failedRetryCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(contactHref)}" data-contact-sales-cta="true">${escapeHtml(copy.failedContactCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: '237:125302',
      title: `${copy.failedTitle} · ${input.piNumber}`,
      description: copy.failedSafeFundNotice,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: failedMainHtml,
      extraCss: OUTCOME_AC_EXTRA_CSS,
    })
  }

  // 状态 3：paid（已支付确认态 · 确认标识、交易参考号与金额摘要）
  if (outcome === 'paid') {
    const openReceiptHref = sanitizeSafeActionHref(input.receiptViewHref ?? input.receiptPdfHref, '#outcome-main-card')
    const pdfDirectHref = input.receiptViewHref && input.receiptPdfHref ? sanitizeSafeActionHref(input.receiptPdfHref, '#outcome-main-card') : null
    const orderProgressHref = input.orderProgressHref ? sanitizeSafeActionHref(input.orderProgressHref, '#outcome-main-card') : null

    const paidMainHtml = [
      `<div class="bt-outcome-ac-root" data-outcome-ac-root data-outcome-state="paid" data-outcome="paid">`,
      `<section id="outcome-main-card" class="bt-card bt-outcome-card">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowSettlement)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(copy.paidBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(piDisplay)}</span>`,
      input.trustBadgeLabel ? `<span class="bt-badge bt-badge-success">${escapeHtml(input.trustBadgeLabel)}</span>` : '',
      `</div>`,
      `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.paidTitle)}</h1>`,
      `<p class="bt-subtitle">${escapeHtml(copy.paidIntro)}</p>`,
      `<p class="bt-kpi-value bt-mono" data-paid-amount="true">${escapeHtml(amountDisplay)}</p>`,
      `<dl class="bt-kv-list" style="margin-block:1rem">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
      input.milestoneLabel ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.milestoneStageLabel)}</dt><dd>${escapeHtml(input.milestoneLabel)}</dd></div>` : '',
      input.transactionId
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.transactionRefLabel)}</dt><dd class="bt-mono" data-transaction-ref="true">${escapeHtml(input.transactionId)}</dd></div>`
        : '',
      input.paymentMethodLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.paymentChannelLabel)}</dt><dd>${escapeHtml(input.paymentMethodLabel)}</dd></div>`
        : '',
      input.paidAtLabel
        ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.paidTimeLabel)}</dt><dd class="bt-mono">${escapeHtml(input.paidAtLabel)}</dd></div>`
        : '',
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.sellerEntityLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
      `</dl>`,
      renderFulfillmentStepsHtml(copy, input.fulfillmentSteps),
      `<div class="bt-actions">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(openReceiptHref)}" data-primary-action="open-receipt" data-open-receipt-cta="true">${escapeHtml(copy.paidViewReceiptCta)}</a>`,
      pdfDirectHref
        ? `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(pdfDirectHref)}" download data-receipt-pdf-link="true">${escapeHtml(copy.receiptDownloadPdfCta)}</a>`
        : '',
      orderProgressHref ? `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(orderProgressHref)}">${escapeHtml(copy.paidOrderProgressCta)}</a>` : '',
      `</div>`,
      `</section>`,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')

    return renderBuyerShellDocument({
      pageId: 'P04_PAYMENT_OUTCOME',
      figmaNodeId: '237:125350',
      title: `${copy.paidTitle} · ${input.piNumber}`,
      description: copy.paidIntro,
      noindex: true,
      shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
      mainHtml: paidMainHtml,
      extraCss: OUTCOME_AC_EXTRA_CSS,
    })
  }

  // 状态 4：receipt（正式电子收款回执态 · 下载收据 PDF 链接 + 平台核验二维码占位 + A4 打印支持）
  const receiptNo = input.receiptNumber ?? `RC-${input.piNumber}`
  const pdfHref = sanitizeSafeActionHref(input.receiptPdfHref, '#outcome-main-card')
  const verifyCode = input.verificationCode ?? `VRF-${receiptNo}`
  const verifyPath = input.verificationPath ?? `/_api/invoice-verify/${encodeURIComponent(verifyCode)}`
  const orderProgressHref = input.orderProgressHref ? sanitizeSafeActionHref(input.orderProgressHref, '#outcome-main-card') : null

  const receiptMainHtml = [
    `<div class="bt-outcome-ac-root" data-outcome-ac-root data-outcome-state="receipt" data-outcome="receipt">`,
    `<article id="outcome-main-card" class="bt-card bt-outcome-receipt-sheet" data-official-receipt="true" data-print-format="A4">`,
    `<div class="bt-outcome-receipt-header">`,
    `<div>`,
    `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowReceipt)}</p>`,
    `<div class="bt-chip-row" style="margin-block-start:0">`,
    `<span class="bt-badge bt-badge-success">${escapeHtml(copy.receiptBadge)}</span>`,
    `<span class="bt-badge bt-mono" data-receipt-number="true">${escapeHtml(receiptNo)}</span>`,
    `</div>`,
    `<h1 style="margin-block-start:0.65rem">${escapeHtml(copy.receiptTitle)}</h1>`,
    `<p class="bt-kpi-value bt-mono" style="margin-block:0.5rem 0" data-paid-amount="true">${escapeHtml(amountDisplay)}</p>`,
    `</div>`,
    renderReceiptQrPlaceholderHtml(copy, verifyCode, verifyPath),
    `</div>`,
    `<dl class="bt-kv-list" style="margin-block:1rem">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.receiptNoLabel)}</dt><dd class="bt-mono">${escapeHtml(receiptNo)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.piNoLabel)}</dt><dd class="bt-mono">${escapeHtml(piDisplay)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.sellerEntityLabel)}</dt><dd>${escapeHtml(input.legalEntityName)}</dd></div>`,
    input.buyerCompany ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.buyerOrgLabel)}</dt><dd>${escapeHtml(input.buyerCompany)}</dd></div>` : '',
    input.milestoneLabel ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.milestoneStageLabel)}</dt><dd>${escapeHtml(input.milestoneLabel)}</dd></div>` : '',
    input.transactionId
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.transactionRefLabel)}</dt><dd class="bt-mono" data-transaction-ref="true">${escapeHtml(input.transactionId)}</dd></div>`
      : '',
    input.paymentMethodLabel
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.paymentChannelLabel)}</dt><dd>${escapeHtml(input.paymentMethodLabel)}</dd></div>`
      : '',
    input.paidAtLabel ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.paidTimeLabel)}</dt><dd class="bt-mono">${escapeHtml(input.paidAtLabel)}</dd></div>` : '',
    `</dl>`,
    renderFulfillmentStepsHtml(copy, input.fulfillmentSteps),
    `<div class="bt-actions bt-no-print">`,
    `<a class="bt-btn bt-btn-primary" href="${escapeHtml(pdfHref)}" download data-primary-action="download-receipt-pdf" data-receipt-pdf-link="true">${escapeHtml(copy.receiptDownloadPdfCta)}</a>`,
    `<button type="button" class="bt-btn bt-btn-secondary" data-print-trigger="true">${escapeHtml(copy.receiptPrintCta)}</button>`,
    orderProgressHref ? `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(orderProgressHref)}">${escapeHtml(copy.paidOrderProgressCta)}</a>` : '',
    `</div>`,
    `</article>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  const printInlineJs = `(()=>{document.querySelector('[data-print-trigger]')?.addEventListener('click',()=>{if(typeof window!=='undefined'&&typeof window.print==='function')window.print();});})();`

  return renderBuyerShellDocument({
    pageId: 'P04_PAYMENT_OUTCOME',
    figmaNodeId: '237:125420',
    title: `${copy.receiptTitle} · ${receiptNo}`,
    description: `${copy.receiptNoLabel}: ${receiptNo}`,
    noindex: true,
    shell: { ...input, activeNav: 'payment', includeStickyMobileBar: false },
    mainHtml: receiptMainHtml,
    extraCss: OUTCOME_AC_EXTRA_CSS,
    inlineJs: printInlineJs,
  })
}
