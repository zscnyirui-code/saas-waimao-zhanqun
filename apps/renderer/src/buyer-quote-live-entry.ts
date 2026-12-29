import { isRtl } from '@platform/core'
// BUYER-QUOTE-CHECKOUT-PG · 买家端动态令牌报价查看页（/quote）与里程碑结账页（/quote/checkout）静态编译入口。
// 遵循 MWG responsive-table（tabindex="0" role="region" aria-labelledby + sticky 表头 + @container 窄屏堆叠）
// 与 MWG dialog（原生 <dialog closedby="any" aria-labelledby>，无冗余 role/aria-modal，overscroll-behavior: contain）。
// 静态 HTML 外壳零商业金额与零买家 PII；同源外置脚本（经 buyer-site-pages 自动外置至 /assets/buyer.<hash>.js）
// 从 ?token= 或 /quote/<token> 解析查看令牌并请求同域只读接口 /_api/quote/<token>，失败/过期/未找到时展示中性安全提示。
// /quote 页读到报价后 POST …/view 记录首次查看；买家填姓名提交表单即 POST …/accept 接受报价（SITE-BUYER-QUOTE-RESPOND-REAL）。

import type { SiteLocale } from '@platform/core'
import { type BuyerPageShellOptions, type RenderedBuyerPageArtifact, renderBuyerShellDocument } from './buyer-pages-templates.ts'
import { buildBankAccountBlockScript } from './buyer-quote-bank-account.ts'
import { buildSlipUploadScript, CURRENCY_DIGITS } from './buyer-quote-slip-upload.ts'

export interface BuyerQuoteCheckoutEntryConfig {
  readonly enabled?: boolean
  readonly apiQuoteBasePath?: string
  readonly wireSlipUploadAction?: string
}

export interface RenderBuyerLiveQuoteEntryParams extends BuyerPageShellOptions {
  readonly mode: 'quote' | 'checkout'
  readonly apiQuoteBasePath?: string
  readonly wireSlipUploadAction?: string
  readonly quoteRouteHref: string
  readonly checkoutRouteHref: string
  readonly safeContactHref: string
}

type EntryLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

interface LiveEntryCopy {
  readonly quoteTitle: string
  readonly quoteDesc: string
  readonly checkoutTitle: string
  readonly checkoutDesc: string
  readonly eyebrowQuote: string
  readonly eyebrowCheckout: string
  readonly loadingNotice: string
  readonly unavailableHeading: string
  readonly unavailableBody: string
  readonly contactSupplierCta: string
  readonly proceedCheckoutCta: string
  /** the same link while no payment is waiting */
  readonly nothingDueCta: string
  readonly backToQuoteCta: string
  readonly sellerLabel: string
  readonly revisionLabel: string
  readonly statusLabel: string
  /** 状态代码对应的买家语言说法；没有的照原样显示代码 */
  readonly statusNames?: Readonly<Record<string, string>>
  /** Payment method and payment request status codes, same fallback */
  readonly paymentNames?: Readonly<Record<string, string>>
  readonly validUntilLabel: string
  readonly incotermLabel: string
  readonly paymentTermsLabel: string
  readonly leadTimeLabel: string
  readonly totalLabel: string
  readonly tableCaption: string
  readonly colItem: string
  readonly colSku: string
  readonly colQty: string
  readonly colUnitPrice: string
  readonly colSubtotal: string
  readonly milestonesHeading: string
  readonly noMilestonesBody: string
  readonly payHostedCta: string
  readonly transferRefLabel: string
  readonly expiresAtLabel: string
  readonly paymentDueLabel: string
  readonly receivedLabel: string
  readonly stillDueLabel: string
  readonly returnedLabel: string
  readonly keptLabel: string
  readonly slipRejectedNotice: string
  readonly overdueNotice: string
  readonly overdueNoAccountNotice: string
  readonly shippedLabel: string
  readonly trackingLabel: string
  /** The platform's own default stage names, translated; a name the merchant typed is shown as it is */
  readonly defaultStages?: { readonly DEPOSIT: string; readonly BALANCE: string; readonly full: string }
  readonly pciSafeNote: string
  readonly wireSectionTitle: string
  readonly wirePayerRefLabel: string
  readonly wirePaidOnLabel: string
  readonly wireSubmitCta: string
  readonly wireSubmittedNotice: string
  readonly dialogTitle: string
  readonly dialogBody: string
  readonly dialogCancel: string
  readonly dialogConfirm: string
  readonly acceptHeading: string
  readonly acceptNameLabel: string
  readonly acceptCta: string
  readonly acceptedNotice: string
  readonly acceptNameMissing: string
  readonly acceptGone: string
  readonly acceptChanged: string
  readonly acceptFailed: string
  readonly messageHeading: string
  readonly messageLabel: string
  readonly messageCta: string
  readonly messageSent: string
  readonly messageListLabel: string
  readonly messageEmpty: string
  readonly messageGone: string
  readonly messageTooMany: string
  readonly messageFailed: string
}

const LIVE_ENTRY_COPY: Readonly<Record<EntryLang, LiveEntryCopy>> = {
  en: {
    quoteTitle: 'Online Quotation & Proforma Invoice',
    quoteDesc: 'Verify issued quotation terms, line items, and milestone settlement schedule.',
    checkoutTitle: 'Milestone Payment Checkout',
    checkoutDesc: 'Complete milestone settlement via licensed hosted checkout or bank transfer.',
    eyebrowQuote: 'Signed Buyer Quotation Link',
    eyebrowCheckout: 'Direct Merchant Milestone Settlement',
    loadingNotice: 'Verifying signed quotation token...',
    unavailableHeading: 'Quotation Link Unavailable or Expired',
    unavailableBody:
      'This quotation link is missing, expired, or has been superseded. Commercial details are withheld for trade privacy; please contact the supplier for an active link.',
    contactSupplierCta: 'Contact Supplier Safely',
    proceedCheckoutCta: 'Proceed to Milestone Checkout',
    nothingDueCta: 'View payment details',
    backToQuoteCta: 'Back to Quotation Details',
    sellerLabel: 'Seller Legal Entity',
    revisionLabel: 'Revision',
    statusLabel: 'Status',
    validUntilLabel: 'Valid Until',
    incotermLabel: 'Incoterms',
    paymentTermsLabel: 'Payment Terms',
    leadTimeLabel: 'Lead Time',
    totalLabel: 'Grand Total',
    tableCaption: 'Issued quotation line items',
    colItem: 'Description',
    colSku: 'Model / SKU',
    colQty: 'Qty',
    colUnitPrice: 'Unit Price',
    colSubtotal: 'Subtotal',
    milestonesHeading: 'Active Milestone Payment Requests',
    noMilestonesBody: 'The seller will send you the payment details.',
    payHostedCta: 'Continue to Hosted Checkout',
    transferRefLabel: 'Bank Transfer Reference',
    expiresAtLabel: 'Expires',
    paymentDueLabel: 'Payment due',
    receivedLabel: 'Received',
    stillDueLabel: 'Still due',
    returnedLabel: 'Returned to you',
    keptLabel: 'Kept by the seller',
    slipRejectedNotice: 'We could not match your bank slip to the payment. Send a clearer file or contact the seller.',
    overdueNotice: 'Overdue: the due date has passed. You can still pay by bank transfer and upload your slip.',
    overdueNoAccountNotice: 'Overdue: the due date has passed. Contact the seller for the account to pay into.',
    shippedLabel: 'Shipped',
    trackingLabel: 'Tracking number',
    statusNames: { SENT: 'Sent', VIEWED: 'Viewed', ACCEPTED: 'Accepted', EXPIRED: 'Expired', REVISED: 'Newer version issued' },
    paymentNames: {
      PSP: 'Online payment',
      BANK_TRANSFER: 'Bank transfer',
      PAYMENT_LINK: 'Payment link',
      PENDING: 'Awaiting payment',
      PROCESSING: 'Processing',
      SUCCEEDED: 'Paid',
      FAILED: 'Payment failed',
      EXPIRED: 'Expired',
      REFUNDED: 'Refunded',
      DISPUTED: 'Disputed',
    },
    pciSafeNote: 'Card details are entered only on the licensed payment provider domain — never on this storefront.',
    wireSectionTitle: 'Submit Bank Wire Remittance Reference',
    wirePayerRefLabel: 'Remittance Reference / Bank Memo',
    wirePaidOnLabel: 'Payment Date (YYYY-MM-DD)',
    wireSubmitCta: 'Record Wire Transfer Notice',
    wireSubmittedNotice: 'Wire remittance notice submitted for merchant finance reconciliation.',
    dialogTitle: 'Confirm Redirect to Payment Provider',
    dialogBody: 'You are leaving this storefront to complete payment on an external licensed payment provider page.',
    dialogCancel: 'Stay on Page',
    dialogConfirm: 'Continue to Provider',
    acceptHeading: 'Accept this quotation',
    acceptNameLabel: 'Your full name',
    acceptCta: 'Accept quotation',
    acceptedNotice: 'You have accepted this quotation.',
    acceptNameMissing: 'Enter your name to accept the quotation.',
    acceptGone: 'This quotation link has expired or been withdrawn, so it was not accepted. Please contact the supplier.',
    acceptChanged: 'The supplier has issued a newer version. Reload this page to review it before accepting.',
    acceptFailed: 'The acceptance could not be sent. Please try again.',
    messageHeading: 'Ask a question or request a change',
    messageLabel: 'Your message to the supplier',
    messageCta: 'Send message',
    messageSent: 'Your message was sent.',
    messageListLabel: 'Your messages on this quotation',
    messageEmpty: 'Write a message before sending.',
    messageGone: 'This quotation link has expired or been withdrawn, so the message was not sent.',
    messageTooMany: 'Too many messages. Please try again later.',
    messageFailed: 'The message could not be sent. Please try again.',
  },
  'zh-CN': {
    quoteTitle: '在线报价单与形式发票',
    quoteDesc: '核验已签发报价单条款、产品明细与分阶段付款计划。',
    checkoutTitle: '里程碑收款结账',
    checkoutDesc: '通过持牌托管结账页或对公银行转账完成里程碑付款。',
    eyebrowQuote: '买家签名报价单链接',
    eyebrowCheckout: '商户直连里程碑结算',
    loadingNotice: '正在核验签名报价访问令牌…',
    unavailableHeading: '报价链接不可用或已过有效期',
    unavailableBody: '该报价链接缺失、已过期或已被新版本替代。为保护商业隐私，金额与明细已隐藏，请联系供应商获取最新有效链接。',
    contactSupplierCta: '安全联系供应商',
    proceedCheckoutCta: '前往里程碑付款结账',
    nothingDueCta: '查看付款信息',
    backToQuoteCta: '返回报价单详情',
    sellerLabel: '卖方法定主体',
    revisionLabel: '版本',
    statusLabel: '状态',
    statusNames: { SENT: '已发送', VIEWED: '已查看', ACCEPTED: '已接受', EXPIRED: '已过期', REVISED: '已有新版本' },
    paymentNames: {
      PSP: '在线支付',
      BANK_TRANSFER: '银行转账',
      PAYMENT_LINK: '付款链接',
      PENDING: '待付款',
      PROCESSING: '处理中',
      SUCCEEDED: '已付款',
      FAILED: '付款失败',
      EXPIRED: '已过期',
      REFUNDED: '已退款',
      DISPUTED: '争议中',
    },
    validUntilLabel: '有效期至',
    incotermLabel: '贸易术语',
    paymentTermsLabel: '付款条款',
    leadTimeLabel: '交期',
    totalLabel: '总计金额',
    tableCaption: '已签发报价产品明细',
    colItem: '规格与项目说明',
    colSku: '型号 / SKU',
    colQty: '数量',
    colUnitPrice: '单价',
    colSubtotal: '小计',
    milestonesHeading: '当前有效里程碑收款单',
    noMilestonesBody: '卖方会把付款信息发给您。',
    payHostedCta: '前往托管收银台支付',
    transferRefLabel: '银行汇款附言码',
    expiresAtLabel: '到期时间',
    paymentDueLabel: '付款期限',
    receivedLabel: '已收到',
    stillDueLabel: '还需支付',
    returnedLabel: '已退还给您',
    keptLabel: '卖家实收',
    slipRejectedNotice: '我们无法将您的转账凭证与款项对上。请发送更清晰的文件，或联系卖家。',
    overdueNotice: '已逾期：付款期限已过。您仍可通过银行转账付款并上传转账凭证。',
    overdueNoAccountNotice: '已逾期：付款期限已过。请联系卖家获取收款账户。',
    shippedLabel: '已发货',
    trackingLabel: '运单号',
    defaultStages: { DEPOSIT: '定金', BALANCE: '尾款', full: '订单全款' },
    pciSafeNote: '银行卡信息仅在持牌支付机构托管页面输入，本站绝不采集或存储卡号。',
    wireSectionTitle: '提交银行电汇付款回执附言',
    wirePayerRefLabel: '汇款附言 / 银行流水参考号',
    wirePaidOnLabel: '付款日期 (YYYY-MM-DD)',
    wireSubmitCta: '提交水单核销申报',
    wireSubmittedNotice: '电汇申报已记录，等待商户财务核对入账。',
    dialogTitle: '确认跳转至外部支付机构',
    dialogBody: '您即将离开当前买家站点，前往外部持牌支付机构托管页面完成付款。',
    dialogCancel: '留在当前页',
    dialogConfirm: '确认前往支付机构',
    acceptHeading: '接受此报价',
    acceptNameLabel: '您的姓名',
    acceptCta: '接受报价',
    acceptedNotice: '您已接受此报价。',
    acceptNameMissing: '请填写姓名后再接受报价。',
    acceptGone: '此报价链接已过期或已撤回，未能接受。请联系供应商。',
    acceptChanged: '供应商已发出新版本。请刷新页面核对后再接受。',
    acceptFailed: '接受请求未能发送，请重试。',
    messageHeading: '提问或要求修改',
    messageLabel: '给供应商的留言',
    messageCta: '发送留言',
    messageSent: '留言已发送。',
    messageListLabel: '您在此报价上的留言',
    messageEmpty: '请先填写留言内容。',
    messageGone: '此报价链接已过期或已撤回，留言未发送。',
    messageTooMany: '留言过于频繁，请稍后再试。',
    messageFailed: '留言未能发送，请重试。',
  },
  'zh-TW': {
    quoteTitle: '線上報價單與形式發票',
    quoteDesc: '核驗已簽發報價單條款、產品明細與分階段付款計畫。',
    checkoutTitle: '里程碑收款結帳',
    checkoutDesc: '透過持牌託管結帳頁或銀行電匯完成里程碑付款。',
    eyebrowQuote: '買家簽名報價單連結',
    eyebrowCheckout: '商戶直連里程碑結算',
    loadingNotice: '正在核驗簽名報價存取權杖…',
    unavailableHeading: '報價連結不可用或已過有效期',
    unavailableBody: '此報價連結缺失、已過期或已被新版本取代。為保護商業隱私，金額與明細已隱藏，請聯絡供應商取得最新有效連結。',
    contactSupplierCta: '安全聯絡供應商',
    proceedCheckoutCta: '前往里程碑付款結帳',
    nothingDueCta: '查看付款資訊',
    backToQuoteCta: '返回報價單詳情',
    sellerLabel: '賣方法定主體',
    revisionLabel: '版本',
    statusLabel: '狀態',
    statusNames: { SENT: '已發送', VIEWED: '已查看', ACCEPTED: '已接受', EXPIRED: '已過期', REVISED: '已有新版本' },
    paymentNames: {
      PSP: '線上支付',
      BANK_TRANSFER: '銀行匯款',
      PAYMENT_LINK: '付款連結',
      PENDING: '待付款',
      PROCESSING: '處理中',
      SUCCEEDED: '已付款',
      FAILED: '付款失敗',
      EXPIRED: '已過期',
      REFUNDED: '已退款',
      DISPUTED: '爭議中',
    },
    validUntilLabel: '有效期至',
    incotermLabel: '貿易術語',
    paymentTermsLabel: '付款條款',
    leadTimeLabel: '交期',
    totalLabel: '總計金額',
    tableCaption: '已簽發報價產品明細',
    colItem: '規格與項目說明',
    colSku: '型號 / SKU',
    colQty: '數量',
    colUnitPrice: '單價',
    colSubtotal: '小計',
    milestonesHeading: '目前有效里程碑收款單',
    noMilestonesBody: '賣方會把付款資訊傳給您。',
    payHostedCta: '前往託管收銀台付款',
    transferRefLabel: '銀行匯款附言碼',
    expiresAtLabel: '到期時間',
    paymentDueLabel: '付款期限',
    receivedLabel: '已收到',
    stillDueLabel: '尚需支付',
    returnedLabel: '已退還給您',
    keptLabel: '賣家實收',
    slipRejectedNotice: '我們無法將您的匯款憑證與款項對上。請傳送更清晰的檔案，或聯絡賣家。',
    defaultStages: { DEPOSIT: '訂金', BALANCE: '尾款', full: '訂單全款' },
    overdueNotice: '已逾期：付款期限已過。您仍可透過銀行匯款付款並上傳匯款憑證。',
    overdueNoAccountNotice: '已逾期：付款期限已過。請聯絡賣家取得收款帳戶。',
    shippedLabel: '已出貨',
    trackingLabel: '運單號',
    pciSafeNote: '信用卡資訊僅於持牌支付機構託管頁面輸入，本站絕不蒐集或儲存卡號。',
    wireSectionTitle: '提交銀行電匯付款回執附言',
    wirePayerRefLabel: '匯款附言 / 銀行流水參考號',
    wirePaidOnLabel: '付款日期 (YYYY-MM-DD)',
    wireSubmitCta: '提交水單核銷申報',
    wireSubmittedNotice: '電匯申報已記錄，等待商戶財務核對入帳。',
    dialogTitle: '確認跳轉至外部支付機構',
    dialogBody: '您即將離開目前買家站點，前往外部持牌支付機構託管頁面完成付款。',
    dialogCancel: '留在目前頁面',
    dialogConfirm: '確認前往支付機構',
    acceptHeading: '接受此報價',
    acceptNameLabel: '您的姓名',
    acceptCta: '接受報價',
    acceptedNotice: '您已接受此報價。',
    acceptNameMissing: '請填寫姓名後再接受報價。',
    acceptGone: '此報價連結已過期或已撤回，未能接受。請聯絡供應商。',
    acceptChanged: '供應商已發出新版本。請重新整理頁面核對後再接受。',
    acceptFailed: '接受請求未能送出，請重試。',
    messageHeading: '提問或要求修改',
    messageLabel: '給供應商的留言',
    messageCta: '送出留言',
    messageSent: '留言已送出。',
    messageListLabel: '您在此報價上的留言',
    messageEmpty: '請先填寫留言內容。',
    messageGone: '此報價連結已過期或已撤回，留言未送出。',
    messageTooMany: '留言過於頻繁，請稍後再試。',
    messageFailed: '留言未能送出，請重試。',
  },
  ar: {
    quoteTitle: 'عرض السعر الإلكتروني والفاتورة المبدئية',
    quoteDesc: 'تحقق من شروط عرض السعر المعتمد والبنود وجدول الدفعات المرحلية.',
    checkoutTitle: 'صفحة دفع المرحلة المالية',
    checkoutDesc: 'أكمل تسوية الدفعة عبر بوابة الدفع المرخصة أو التحويل البنكي.',
    eyebrowQuote: 'رابط عرض سعر موقّع للمشتري',
    eyebrowCheckout: 'تسوية مباشرة للمراحل المالية',
    loadingNotice: 'جارٍ التحقق من رمز عرض السعر الموقّع...',
    unavailableHeading: 'رابط عرض السعر غير متاح أو منتهي الصلاحية',
    unavailableBody: 'رابط عرض السعر مفقود أو منتهي الصلاحية أو تم استبداله بإصدار أحدث. تم إخفاء التفاصيل التجارية لحماية الخصوصية.',
    contactSupplierCta: 'التواصل الآمن مع المورد',
    proceedCheckoutCta: 'المتابعة إلى دفع المراحل',
    nothingDueCta: 'عرض تفاصيل الدفع',
    backToQuoteCta: 'العودة إلى تفاصيل عرض السعر',
    sellerLabel: 'الكيان القانوني للبائع',
    revisionLabel: 'الإصدار',
    statusLabel: 'الحالة',
    statusNames: { SENT: 'تم الإرسال', VIEWED: 'تمت المشاهدة', ACCEPTED: 'مقبول', EXPIRED: 'منتهي الصلاحية', REVISED: 'صدرت نسخة أحدث' },
    paymentNames: {
      PSP: 'دفع إلكتروني',
      BANK_TRANSFER: 'تحويل بنكي',
      PAYMENT_LINK: 'رابط دفع',
      PENDING: 'بانتظار الدفع',
      PROCESSING: 'قيد المعالجة',
      SUCCEEDED: 'تم الدفع',
      FAILED: 'فشل الدفع',
      EXPIRED: 'منتهي الصلاحية',
      REFUNDED: 'تم رد المبلغ',
      DISPUTED: 'قيد النزاع',
    },
    validUntilLabel: 'صالح حتى',
    incotermLabel: 'شروط التجارة الدولية',
    paymentTermsLabel: 'شروط الدفع',
    leadTimeLabel: 'مدة التوريد',
    totalLabel: 'الإجمالي الكلي',
    tableCaption: 'بنود عرض السعر المعتمدة',
    colItem: 'الوصف والمواصفات',
    colSku: 'الطراز / SKU',
    colQty: 'الكمية',
    colUnitPrice: 'سعر الوحدة',
    colSubtotal: 'المجموع الفرعي',
    milestonesHeading: 'طلبات الدفع المرحلية النشطة',
    noMilestonesBody: 'سيرسل لك البائع تفاصيل الدفع.',
    payHostedCta: 'المتابعة إلى صفحة الدفع المستضافة',
    transferRefLabel: 'مرجع التحويل البنكي',
    expiresAtLabel: 'ينتهي في',
    paymentDueLabel: 'تاريخ استحقاق الدفع',
    receivedLabel: 'المبلغ المستلم',
    stillDueLabel: 'المبلغ المتبقي',
    returnedLabel: 'المبلغ المعاد إليك',
    keptLabel: 'المبلغ الذي احتفظ به البائع',
    slipRejectedNotice: 'تعذّرت مطابقة إيصال التحويل مع الدفعة. أرسل ملفًا أوضح أو تواصل مع البائع.',
    defaultStages: { DEPOSIT: 'دفعة مقدمة', BALANCE: 'الرصيد', full: 'كامل قيمة الطلب' },
    overdueNotice: 'متأخرة: انقضى تاريخ الاستحقاق. لا يزال بإمكانك الدفع بتحويل مصرفي ورفع الإيصال.',
    overdueNoAccountNotice: 'متأخرة: انقضى تاريخ الاستحقاق. تواصل مع البائع للحصول على بيانات الحساب.',
    shippedLabel: 'تاريخ الشحن',
    trackingLabel: 'رقم التتبع',
    pciSafeNote: 'يتم إدخال بيانات البطاقة حصراً في صفحة مزود الدفع المرخص ولا يجمع هذا الموقع أي أرقام بطاقات.',
    wireSectionTitle: 'إرسال إشعار مرجع التحويل البنكي',
    wirePayerRefLabel: 'مرجع التحويل / ملاحظة البنك',
    wirePaidOnLabel: 'تاريخ الدفع (YYYY-MM-DD)',
    wireSubmitCta: 'تسجيل إشعار التحويل البنكي',
    wireSubmittedNotice: 'تم تسجيل إشعار التحويل البنكي بانتظار مطابقة قسم المالية.',
    dialogTitle: 'تأكيد الانتقال إلى مزود الدفع',
    dialogBody: 'أنت تغادر هذا الموقع لإتمام الدفع على صفحة خارجية تابعة لمزود دفع مرخص.',
    dialogCancel: 'البقاء في الصفحة',
    dialogConfirm: 'المتابعة إلى مزود الدفع',
    acceptHeading: 'قبول عرض السعر',
    acceptNameLabel: 'اسمك الكامل',
    acceptCta: 'قبول العرض',
    acceptedNotice: 'لقد قبلت عرض السعر هذا.',
    acceptNameMissing: 'أدخل اسمك لقبول عرض السعر.',
    acceptGone: 'انتهت صلاحية رابط عرض السعر أو تم سحبه، ولم يتم القبول. يرجى التواصل مع المورد.',
    acceptChanged: 'أصدر المورد نسخة أحدث. أعد تحميل الصفحة لمراجعتها قبل القبول.',
    acceptFailed: 'تعذر إرسال القبول. يرجى المحاولة مرة أخرى.',
    messageHeading: 'اطرح سؤالاً أو اطلب تعديلاً',
    messageLabel: 'رسالتك إلى المورد',
    messageCta: 'إرسال الرسالة',
    messageSent: 'تم إرسال رسالتك.',
    messageListLabel: 'رسائلك على عرض السعر هذا',
    messageEmpty: 'اكتب رسالة قبل الإرسال.',
    messageGone: 'انتهت صلاحية رابط عرض السعر أو تم سحبه، ولم تُرسل الرسالة.',
    messageTooMany: 'رسائل كثيرة. يرجى المحاولة لاحقاً.',
    messageFailed: 'تعذر إرسال الرسالة. يرجى المحاولة مرة أخرى.',
  },
}

function getLiveEntryCopy(locale: SiteLocale): LiveEntryCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return LIVE_ENTRY_COPY[locale]
  }
  return LIVE_ENTRY_COPY.en
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

// The script writes a message's time as "2026-12-20 08:00 UTC": on a right-to-left page it keeps that order.
const LIVE_ENTRY_RTL_CSS = `
[dir="rtl"] [data-quote-messages] time { display: block; direction: ltr; text-align: end; }
[dir="rtl"] [data-quote-messages] div { text-align: right; }
`

const LIVE_ENTRY_CSS = `
#bt-live-card-note[hidden] { display: none; }
.bt-sr-only {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.bt-live-quote-wrap {
  display: grid;
  gap: 1.5rem;
}
.bt-live-meta-grid {
  display: grid;
  gap: 0.75rem;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  margin-block: 1rem;
}
.bt-live-meta-item {
  padding: 0.75rem 1rem;
  border: 1px solid var(--bt-border);
  border-radius: var(--bt-radius);
  background: var(--bt-surface);
}
.bt-quote-table-wrap {
  overflow: auto;
  max-inline-size: 100%;
  max-block-size: min(32rem, 80vh);
  container-type: inline-size;
  border: 1px solid var(--bt-border);
  border-radius: var(--bt-radius);
}
.bt-quote-table-wrap table {
  inline-size: 100%;
  border-collapse: separate;
  border-spacing: 0;
}
.bt-quote-table-wrap caption {
  text-align: start;
  font-weight: 600;
  padding: 0.75rem 1rem;
}
.bt-quote-table-wrap thead {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  background: var(--bt-surface);
}
.bt-quote-table-wrap th,
.bt-quote-table-wrap td {
  padding: 0.75rem 1rem;
  text-align: start;
  border-block-end: 1px solid var(--bt-border);
}
.bt-quote-table-wrap tbody th {
  position: sticky;
  inset-inline-start: 0;
  background: var(--bt-surface);
}
@container (width < 600px) {
  .bt-quote-table-wrap table,
  .bt-quote-table-wrap caption,
  .bt-quote-table-wrap thead,
  .bt-quote-table-wrap tbody,
  .bt-quote-table-wrap tr,
  .bt-quote-table-wrap th,
  .bt-quote-table-wrap td {
    display: block;
  }
  .bt-quote-table-wrap thead {
    display: none;
  }
  .bt-quote-table-wrap tr {
    margin-block-end: 1rem;
    border-block-end: 2px solid var(--bt-border);
  }
  .bt-quote-table-wrap tbody th {
    position: sticky;
    inset-block-start: 0;
    z-index: 2;
  }
  .bt-quote-table-wrap td[data-col-label]::before {
    content: attr(data-col-label) ": ";
    font-weight: 600;
  }
}
.bt-milestone-list {
  display: grid;
  gap: 1rem;
}
.bt-live-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-block-start: 1rem;
}
.bt-live-actions .bt-btn {
  min-block-size: 2.75rem;
}
.bt-live-accept {
  display: grid;
  gap: 0.5rem;
  max-inline-size: 30rem;
}
.bt-live-accept[hidden] {
  display: none;
}
.bt-live-accept input,
.bt-live-accept textarea {
  box-sizing: border-box;
  inline-size: 100%;
  min-block-size: 2.75rem;
  padding-inline: 0.75rem;
  border: 1px solid var(--bt-border);
  border-radius: var(--bt-radius);
  font: inherit;
}
.bt-live-accept textarea {
  padding-block: 0.5rem;
  resize: vertical;
}
.bt-live-messages {
  margin: 0;
  padding: 0;
  list-style: none;
}
.bt-live-messages li {
  padding-block: 0.5rem;
  border-block-end: 1px solid var(--bt-border);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.bt-live-accept .bt-btn {
  min-block-size: 2.75rem;
  justify-self: start;
}
dialog.bt-leave-dialog {
  max-inline-size: min(30rem, 92vw);
  border: 1px solid var(--bt-border);
  border-radius: var(--bt-radius);
  background: var(--bt-surface);
  color: var(--bt-text);
  padding: 1.5rem;
}
dialog.bt-leave-dialog:modal {
  overscroll-behavior: contain;
}
dialog.bt-leave-dialog::backdrop {
  overflow: hidden;
  overscroll-behavior: contain;
}
`

function buildLiveQuoteEntryScript(locale: SiteLocale): string {
  return `(function () {
  ${buildBankAccountBlockScript(locale)}
  ${buildSlipUploadScript(locale)}
  const root = document.querySelector('[data-live-quote-entry]');
  if (!root) return;
  const mode = root.getAttribute('data-entry-mode') || 'quote';
  const apiBase = (root.getAttribute('data-api-quote-base') || '/_api/quote').replace(/\\/+$/, '');
  const quoteHrefBase = root.getAttribute('data-quote-href') || '/quote';
  const checkoutHrefBase = root.getAttribute('data-checkout-href') || '/quote/checkout';
  const loadingEl = document.getElementById('bt-live-quote-loading');
  const errorEl = document.getElementById('bt-live-quote-unavailable');
  const contentEl = document.getElementById('bt-live-quote-content');
  const liveRegion = document.getElementById('bt-live-quote-status');

  function extractBuyerToken() {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = (params.get('token') || '').trim();
    if (fromQuery.length >= 20 && fromQuery.length <= 256) return fromQuery;
    const m = window.location.pathname.match(/\\/quote\\/([A-Za-z0-9_-]{20,256})(?:\\/checkout)?\\/?$/);
    return m && m[1] ? m[1] : '';
  }

  function formatMinor(currency, minorStr) {
    const upper = String(currency || 'USD').toUpperCase();
    const exponents = ${JSON.stringify(CURRENCY_DIGITS)};
    const digits = Object.prototype.hasOwnProperty.call(exponents, upper) ? exponents[upper] : 2;
    const raw = Number(minorStr || '0');
    if (!Number.isFinite(raw)) return upper + ' 0';
    const val = (raw / Math.pow(10, digits)).toFixed(digits);
    return upper + ' ' + val;
  }

  function showUnavailable() {
    if (loadingEl) loadingEl.hidden = true;
    if (contentEl) contentEl.hidden = true;
    if (errorEl) errorEl.hidden = false;
    if (liveRegion && errorEl) {
      const h = errorEl.querySelector('h2');
      liveRegion.textContent = h ? h.textContent : '';
    }
  }

  // Merchant text, references and amounts keep their own direction, so English is not reordered in a right-to-left page.
  function isolate(parent, value) {
    const part = document.createElement('bdi');
    part.textContent = value;
    parent.appendChild(part);
  }

  // Stored quantities keep three decimals; "100.000" reads as a hundred thousand to many buyers.
  function plainQuantity(value) {
    const text = String(value || '');
    return text.indexOf('.') < 0 ? text : text.replace(/0+$/, '').replace(/\\.$/, '');
  }

  function addMetaItem(grid, label, value) {
    if (!grid || !value) return null;
    const box = document.createElement('div');
    box.className = 'bt-live-meta-item';
    const dt = document.createElement('div');
    dt.className = 'bt-eyebrow';
    dt.textContent = label;
    const dd = document.createElement('div');
    dd.style.fontWeight = '600';
    isolate(dd, value);
    box.appendChild(dt);
    box.appendChild(dd);
    grid.appendChild(box);
    return dd;
  }

  function withQuoteQuery(basePath, code) {
    const qs = new URLSearchParams();
    qs.set('token', code);
    return basePath + '?' + qs.toString();
  }

  const quoteCode = extractBuyerToken();
  if (!quoteCode) {
    showUnavailable();
    return;
  }

  // Another language is another static page: carry this buyer's link over to it (in the browser only, never in the HTML).
  document.querySelectorAll('a.bt-lang-pill').forEach(function (pill) {
    pill.setAttribute('href', withQuoteQuery(pill.getAttribute('href').split('?')[0], quoteCode));
  });

  const checkoutLink = document.getElementById('bt-live-go-checkout');
  if (checkoutLink) {
    checkoutLink.setAttribute('href', withQuoteQuery(checkoutHrefBase, quoteCode));
  }
  const backQuoteLink = document.getElementById('bt-live-back-quote');
  if (backQuoteLink) {
    backQuoteLink.setAttribute('href', withQuoteQuery(quoteHrefBase, quoteCode));
  }

  const quoteApi = apiBase + '/' + encodeURIComponent(quoteCode);
  const acceptForm = document.querySelector('[data-quote-accept-form]');
  const acceptError = document.querySelector('[data-quote-accept-error]');
  const acceptedBox = document.querySelector('[data-quote-accepted]');
  let statusEl = null;
  let shownRevision = 0;
  let accepting = false;

  function postQuote(action, body) {
    return fetch(quoteApi + '/' + action, {
      method: 'POST',
      mode: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function stageName(pr) {
    const label = String(pr.label || pr.milestoneKind);
    const stages = JSON.parse(root.getAttribute('data-default-stages') || 'null');
    if (!stages) return label === '100% Order Settlement' ? 'Full payment' : label;
    if (label === '100% Order Settlement') return stages.full;
    const match = /^([1-9]\\d?)% (deposit|balance)$/.exec(label);
    return match && match[2].toUpperCase() === pr.milestoneKind ? match[1] + '% ' + stages[pr.milestoneKind] : label;
  }

  function statusName(status) {
    const names = JSON.parse(root.getAttribute('data-status-names') || '{}');
    return names[status] || status;
  }

  function showStatus(status) {
    if (statusEl) statusEl.textContent = statusName(status);
    if (acceptForm) acceptForm.hidden = status === 'ACCEPTED';
    if (acceptedBox) acceptedBox.hidden = status !== 'ACCEPTED';
  }

  function showAcceptError(key) {
    if (!acceptError) return;
    acceptError.textContent = key ? acceptForm.getAttribute(key) : '';
    acceptError.hidden = !key;
  }

  if (acceptForm) {
    acceptForm.addEventListener('submit', function (event) {
      event.preventDefault();
      if (accepting) return;
      const input = acceptForm.querySelector('input[name="acceptedByName"]');
      const name = input.value.trim();
      if (!name) {
        showAcceptError('data-msg-name');
        input.focus();
        return;
      }
      accepting = true;
      showAcceptError('');
      postQuote('accept', { acceptedByName: name, revision: shownRevision })
        .then(function (res) {
          if (!res.ok) {
            showAcceptError(res.status === 404 ? 'data-msg-gone' : res.status === 409 ? 'data-msg-changed' : 'data-msg-failed');
            return;
          }
          showStatus('ACCEPTED');
          if (acceptedBox) acceptedBox.focus();
        })
        .catch(function () {
          showAcceptError('data-msg-failed');
        })
        .then(function () {
          accepting = false;
        });
    });
  }

  const messageForm = document.querySelector('[data-quote-message-form]');
  const messageList = document.querySelector('[data-quote-messages]');
  let sendingMessage = false;

  function addMessage(message) {
    const item = document.createElement('li');
    const when = document.createElement('time');
    when.className = 'bt-eyebrow';
    when.dateTime = String(message.createdAtIso);
    when.textContent = String(message.createdAtIso).slice(0, 16).replace('T', ' ') + ' UTC';
    const text = document.createElement('div');
    text.dir = 'auto';
    text.textContent = String(message.body);
    item.appendChild(when);
    item.appendChild(text);
    messageList.appendChild(item);
    messageList.hidden = false;
  }

  function loadMessages() {
    fetch(quoteApi + '/messages', { method: 'GET', mode: 'same-origin', headers: { accept: 'application/json' } })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (!data || !Array.isArray(data.messages)) return;
        messageList.textContent = '';
        data.messages.forEach(addMessage);
      })
      .catch(function () {});
  }

  if (messageForm) {
    const box = messageForm.querySelector('textarea[name="body"]');
    const error = messageForm.querySelector('[data-quote-message-error]');
    const done = messageForm.querySelector('[data-quote-message-sent]');
    const fail = function (key) {
      error.textContent = key ? messageForm.getAttribute(key) : '';
      error.hidden = !key;
    };
    messageForm.addEventListener('submit', function (event) {
      event.preventDefault();
      if (sendingMessage) return;
      const body = box.value.trim();
      done.textContent = '';
      if (!body) {
        fail('data-msg-empty');
        box.focus();
        return;
      }
      sendingMessage = true;
      fail('');
      postQuote('messages', { body: body })
        .then(function (res) {
          if (!res.ok) {
            fail(res.status === 404 ? 'data-msg-gone' : res.status === 429 ? 'data-msg-many' : 'data-msg-failed');
            return null;
          }
          return res.json().then(function (message) {
            addMessage(message);
            box.value = '';
            done.textContent = messageForm.getAttribute('data-msg-sent');
          });
        })
        .catch(function () {
          fail('data-msg-failed');
        })
        .then(function () {
          sendingMessage = false;
        });
    });
  }

  fetch(quoteApi, {
    method: 'GET',
    mode: 'same-origin',
    headers: { accept: 'application/json' }
  })
    .then(function (res) {
      if (!res.ok) throw new Error('quote_not_found');
      return res.json();
    })
    .then(function (data) {
      if (!data || typeof data.quoteNumber !== 'string') {
        showUnavailable();
        return;
      }
      if (loadingEl) loadingEl.hidden = true;
      if (errorEl) errorEl.hidden = true;
      if (contentEl) contentEl.hidden = false;

      const numEl = document.getElementById('bt-live-quote-number');
      if (numEl) numEl.textContent = data.quoteNumber + ' · v' + String(data.revision || 1);

      const metaGrid = document.getElementById('bt-live-meta-grid');
      if (metaGrid) {
        metaGrid.textContent = '';
        addMetaItem(metaGrid, root.getAttribute('data-lbl-seller') || 'Seller', data.sellerLegalName || '');
        statusEl = addMetaItem(metaGrid, root.getAttribute('data-lbl-status') || 'Status', statusName(data.status || ''));
        addMetaItem(metaGrid, root.getAttribute('data-lbl-total') || 'Total', formatMinor(data.currency, data.totalMinor));
        if (data.validUntilIso) {
          addMetaItem(metaGrid, root.getAttribute('data-lbl-valid') || 'Valid Until', String(data.validUntilIso).slice(0, 10));
        }
        if (data.incoterm) {
          const inc = data.incotermPlace ? data.incoterm + ' ' + data.incotermPlace : data.incoterm;
          addMetaItem(metaGrid, root.getAttribute('data-lbl-incoterm') || 'Incoterms', inc);
        }
        if (data.paymentTerms) {
          addMetaItem(metaGrid, root.getAttribute('data-lbl-payterms') || 'Payment Terms', data.paymentTerms);
        }
        if (data.leadTime) {
          addMetaItem(metaGrid, root.getAttribute('data-lbl-leadtime') || 'Lead Time', data.leadTime);
        }
        if (data.shipment) {
          addMetaItem(metaGrid, root.getAttribute('data-lbl-shipped'), String(data.shipment.shippedAtIso).slice(0, 10));
          const tracking = (data.shipment.carrier ? data.shipment.carrier + ' ' : '') + data.shipment.trackingNumber;
          addMetaItem(metaGrid, root.getAttribute('data-lbl-tracking'), tracking);
        }
      }

      const tbody = document.getElementById('bt-live-lines-tbody');
      if (tbody && Array.isArray(data.lines)) {
        tbody.textContent = '';
        const lblSku = root.getAttribute('data-lbl-sku') || 'SKU';
        const lblQty = root.getAttribute('data-lbl-qty') || 'Qty';
        const lblUnit = root.getAttribute('data-lbl-unitprice') || 'Unit Price';
        const lblSub = root.getAttribute('data-lbl-subtotal') || 'Subtotal';
        data.lines.forEach(function (line) {
          const tr = document.createElement('tr');
          const th = document.createElement('th');
          th.scope = 'row';
          isolate(th, String(line.description || ''));
          const tdSku = document.createElement('td');
          tdSku.setAttribute('data-col-label', lblSku);
          isolate(tdSku, String(line.sku || '—'));
          const tdQty = document.createElement('td');
          tdQty.setAttribute('data-col-label', lblQty);
          isolate(tdQty, line.unit ? plainQuantity(line.quantity) + ' ' + String(line.unit) : plainQuantity(line.quantity));
          const tdPrice = document.createElement('td');
          tdPrice.setAttribute('data-col-label', lblUnit);
          isolate(tdPrice, formatMinor(data.currency, line.unitPriceMinor));
          const tdSub = document.createElement('td');
          tdSub.setAttribute('data-col-label', lblSub);
          isolate(tdSub, formatMinor(data.currency, line.amountMinor));
          tr.appendChild(th);
          tr.appendChild(tdSku);
          tr.appendChild(tdQty);
          tr.appendChild(tdPrice);
          tr.appendChild(tdSub);
          tbody.appendChild(tr);
        });
      }

      const msList = document.getElementById('bt-live-milestones');
      const prs = Array.isArray(data.paymentRequests) ? data.paymentRequests : [];
      const goCheckout = document.getElementById('bt-live-go-checkout');
      if (goCheckout && !prs.some(function (pr) { return pr.status === 'PENDING' && pr.stillDueMinor !== '0'; })) {
        goCheckout.className = 'bt-btn bt-btn-secondary';
        goCheckout.textContent = goCheckout.getAttribute('data-lbl-nothing-due');
      }
      // no word about cards unless a request can be paid by one
      const cardNote = document.getElementById('bt-live-card-note');
      if (cardNote) cardNote.hidden = !prs.some(function (pr) { return pr.method === 'PSP' || pr.method === 'PAYMENT_LINK'; });
      if (msList) {
        msList.textContent = '';
        if (prs.length === 0) {
          const emptyP = document.createElement('p');
          emptyP.textContent = root.getAttribute('data-lbl-nomilestones') || '';
          msList.appendChild(emptyP);
        } else {
          const dialog = document.getElementById('checkout-leave-dialog');
          const dialogConfirmLink = document.getElementById('checkout-leave-confirm-link');
          prs.forEach(function (pr) {
            const card = document.createElement('div');
            card.className = 'bt-card';
            const title = document.createElement('h3');
            isolate(title, '#' + String(pr.milestoneSeq) + ' ' + stageName(pr));
            title.appendChild(document.createTextNode(' · '));
            isolate(title, formatMinor(pr.currency, pr.amountMinor));
            card.appendChild(title);
            const meta = document.createElement('p');
            const names = JSON.parse(root.getAttribute('data-payment-names') || '{}');
            meta.textContent = (names[pr.method] || String(pr.method)) + ' · ';
            const state = document.createElement('span');
            state.setAttribute('data-payment-status', '');
            state.textContent = names[pr.status] || String(pr.status);
            meta.appendChild(state);
            card.appendChild(meta);
            if (pr.status === 'PENDING' && typeof pr.expiresAtIso === 'string') {
              const due = document.createElement('p');
              due.setAttribute('data-payment-due', '');
              due.textContent = root.getAttribute('data-lbl-paymentdue') + ': ';
              isolate(due, pr.expiresAtIso.slice(0, 10));
              card.appendChild(due);
            }
            if (pr.overdue === true) {
              const late = document.createElement('p');
              late.setAttribute('data-payment-overdue', '');
              late.textContent = root.getAttribute(pr.bankAccount ? 'data-msg-overdue' : 'data-msg-overdue-noaccount') || '';
              card.appendChild(late);
            }
            const open = pr.status === 'PENDING' || pr.status === 'PROCESSING' || pr.status === 'SUCCEEDED';
            const returned = typeof pr.returnedMinor === 'string' && pr.returnedMinor !== '0' ? pr.returnedMinor : '';
            if (open && typeof pr.receivedMinor === 'string' && pr.receivedMinor !== '0') {
              const paid = document.createElement('p');
              paid.setAttribute('data-payment-received', '');
              paid.textContent = root.getAttribute(returned ? 'data-lbl-kept' : 'data-lbl-received') + ': ';
              isolate(paid, formatMinor(pr.currency, pr.receivedMinor));
              paid.appendChild(document.createTextNode(' · ' + root.getAttribute(returned ? 'data-lbl-returned' : 'data-lbl-stilldue') + ': '));
              isolate(paid, formatMinor(pr.currency, returned || pr.stillDueMinor));
              card.appendChild(paid);
            } else if (returned) {
              const back = document.createElement('p');
              back.setAttribute('data-payment-returned', '');
              back.textContent = root.getAttribute('data-lbl-returned') + ': ';
              isolate(back, formatMinor(pr.currency, returned));
              card.appendChild(back);
            }
            if (pr.slipRejected === true) {
              const refused = document.createElement('p');
              refused.setAttribute('data-slip-rejected', '');
              refused.textContent = root.getAttribute('data-msg-slip-rejected') || '';
              card.appendChild(refused);
            }
            if (pr.bankAccount) btBankAccount(card, pr.bankAccount);
            if (pr.transferReference) {
              const refP = document.createElement('p');
              refP.textContent = (root.getAttribute('data-lbl-transferref') || 'Ref') + ': ';
              isolate(refP, String(pr.transferReference));
              card.appendChild(refP);
            }
            if (pr.method === 'BANK_TRANSFER' && pr.status === 'PENDING') {
              btSlipUpload(card, pr, quoteCode, (root.getAttribute('data-wire-slip-action') || '/_api/payments/wire-slip') + '/file', function () {
                return fetch(quoteApi, { method: 'GET', mode: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
                  .then(function (res) { return res.ok ? res.json() : null; })
                  .then(function (now) {
                    return ((now && now.paymentRequests) || []).filter(function (other) { return other.id === pr.id; })[0] || null;
                  });
              });
            }
            if (mode === 'checkout' && typeof pr.checkoutUrl === 'string' && pr.checkoutUrl.indexOf('https://') === 0) {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'bt-btn bt-btn-primary';
              btn.textContent = root.getAttribute('data-lbl-payhosted') || 'Continue';
              btn.addEventListener('click', function () {
                if (dialogConfirmLink) dialogConfirmLink.setAttribute('href', pr.checkoutUrl);
                if (dialog && typeof dialog.showModal === 'function') {
                  dialog.showModal();
                }
              });
              card.appendChild(btn);
            }
            msList.appendChild(card);
          });
        }
      }

      if (liveRegion) {
        liveRegion.textContent = data.quoteNumber;
      }

      if (messageForm) loadMessages();

      if (acceptForm) {
        shownRevision = data.revision;
        showStatus(data.status);
        // Opening the page is the first view; a failure here must not hide the quote.
        postQuote('view', {})
          .then(function (res) {
            return res.ok ? res.json() : null;
          })
          .then(function (viewed) {
            // An accept that finished first wins over this answer.
            if (viewed && acceptedBox && acceptedBox.hidden) showStatus(viewed.status);
          })
          .catch(function () {});
      }
    })
    .catch(function () {
      showUnavailable();
    });
})();`
}

export function renderBuyerLiveQuoteEntryPage(input: RenderBuyerLiveQuoteEntryParams): RenderedBuyerPageArtifact {
  const copy = getLiveEntryCopy(input.locale)
  const isCheckout = input.mode === 'checkout'
  const apiQuoteBasePath = input.apiQuoteBasePath ?? '/_api/quote'
  const wireSlipAction = input.wireSlipUploadAction ?? '/_api/payments/wire-slip'

  const linesTableHtml = isCheckout
    ? ''
    : [
        `<div tabindex="0" role="region" aria-labelledby="quote-lines-caption" class="bt-quote-table-wrap">`,
        `<table>`,
        `<caption id="quote-lines-caption">${escapeHtml(copy.tableCaption)}</caption>`,
        `<thead>`,
        `<tr>`,
        `<th scope="col">${escapeHtml(copy.colItem)}</th>`,
        `<th scope="col">${escapeHtml(copy.colSku)}</th>`,
        `<th scope="col">${escapeHtml(copy.colQty)}</th>`,
        `<th scope="col">${escapeHtml(copy.colUnitPrice)}</th>`,
        `<th scope="col">${escapeHtml(copy.colSubtotal)}</th>`,
        `</tr>`,
        `</thead>`,
        `<tbody id="bt-live-lines-tbody"></tbody>`,
        `</table>`,
        `</div>`,
      ].join('\n')

  const checkoutExtraHtml = isCheckout
    ? [
        `<div class="bt-card" id="bt-live-card-note" hidden>`,
        `<p style="margin:0">${escapeHtml(copy.pciSafeNote)}</p>`,
        `</div>`,
        `<dialog id="checkout-leave-dialog" class="bt-leave-dialog" closedby="any" aria-labelledby="checkout-leave-dialog-title">`,
        `<h2 id="checkout-leave-dialog-title">${escapeHtml(copy.dialogTitle)}</h2>`,
        `<p>${escapeHtml(copy.dialogBody)}</p>`,
        `<form method="dialog" class="bt-live-actions">`,
        `<button type="submit" value="cancel" class="bt-btn bt-btn-secondary" autofocus>${escapeHtml(copy.dialogCancel)}</button>`,
        `<a id="checkout-leave-confirm-link" href="#" rel="noopener noreferrer" class="bt-btn bt-btn-primary">${escapeHtml(copy.dialogConfirm)}</a>`,
        `</form>`,
        `</dialog>`,
      ].join('\n')
    : ''

  const actionLinksHtml = isCheckout
    ? `<div class="bt-live-actions"><a id="bt-live-back-quote" class="bt-btn bt-btn-secondary" href="${escapeHtml(input.quoteRouteHref)}">${escapeHtml(copy.backToQuoteCta)}</a></div>`
    : `<div class="bt-live-actions"><a id="bt-live-go-checkout" class="bt-btn bt-btn-primary" href="${escapeHtml(input.checkoutRouteHref)}" data-lbl-nothing-due="${escapeHtml(copy.nothingDueCta)}">${escapeHtml(copy.proceedCheckoutCta)}</a></div>`

  const acceptHtml = isCheckout
    ? ''
    : [
        `<p class="bt-card" data-quote-accepted tabindex="-1" hidden>${escapeHtml(copy.acceptedNotice)}</p>`,
        `<form class="bt-card bt-live-accept" data-quote-accept-form data-msg-name="${escapeHtml(copy.acceptNameMissing)}" data-msg-gone="${escapeHtml(copy.acceptGone)}" data-msg-changed="${escapeHtml(copy.acceptChanged)}" data-msg-failed="${escapeHtml(copy.acceptFailed)}">`,
        `<h2>${escapeHtml(copy.acceptHeading)}</h2>`,
        `<label for="bt-live-accept-name">${escapeHtml(copy.acceptNameLabel)}</label>`,
        `<input id="bt-live-accept-name" name="acceptedByName" type="text" dir="auto" autocomplete="name" maxlength="120" required>`,
        `<p data-quote-accept-error role="alert" hidden></p>`,
        `<button type="submit" class="bt-btn bt-btn-primary">${escapeHtml(copy.acceptCta)}</button>`,
        `</form>`,
        `<form class="bt-card bt-live-accept" data-quote-message-form data-msg-empty="${escapeHtml(copy.messageEmpty)}" data-msg-sent="${escapeHtml(copy.messageSent)}" data-msg-gone="${escapeHtml(copy.messageGone)}" data-msg-many="${escapeHtml(copy.messageTooMany)}" data-msg-failed="${escapeHtml(copy.messageFailed)}">`,
        `<h2>${escapeHtml(copy.messageHeading)}</h2>`,
        `<ul class="bt-live-messages" data-quote-messages aria-label="${escapeHtml(copy.messageListLabel)}" hidden></ul>`,
        `<label for="bt-live-message">${escapeHtml(copy.messageLabel)}</label>`,
        `<textarea id="bt-live-message" name="body" rows="4" dir="auto" maxlength="2000" required></textarea>`,
        `<p data-quote-message-error role="alert" hidden></p>`,
        `<p data-quote-message-sent role="status"></p>`,
        `<button type="submit" class="bt-btn bt-btn-secondary">${escapeHtml(copy.messageCta)}</button>`,
        `</form>`,
      ].join('\n')

  const mainHtml = [
    `<section class="bt-live-quote-wrap" data-live-quote-entry="${escapeHtml(input.mode)}" data-entry-mode="${escapeHtml(input.mode)}" data-api-quote-base="${escapeHtml(apiQuoteBasePath)}" data-wire-slip-action="${escapeHtml(wireSlipAction)}" data-quote-href="${escapeHtml(input.quoteRouteHref)}" data-checkout-href="${escapeHtml(input.checkoutRouteHref)}" data-lbl-seller="${escapeHtml(copy.sellerLabel)}" data-lbl-status="${escapeHtml(copy.statusLabel)}" data-status-names="${escapeHtml(JSON.stringify(copy.statusNames ?? {}))}" data-payment-names="${escapeHtml(JSON.stringify(copy.paymentNames ?? {}))}" data-lbl-total="${escapeHtml(copy.totalLabel)}" data-lbl-valid="${escapeHtml(copy.validUntilLabel)}" data-lbl-incoterm="${escapeHtml(copy.incotermLabel)}" data-lbl-payterms="${escapeHtml(copy.paymentTermsLabel)}" data-lbl-leadtime="${escapeHtml(copy.leadTimeLabel)}" data-lbl-sku="${escapeHtml(copy.colSku)}" data-lbl-qty="${escapeHtml(copy.colQty)}" data-lbl-unitprice="${escapeHtml(copy.colUnitPrice)}" data-lbl-subtotal="${escapeHtml(copy.colSubtotal)}" data-lbl-nomilestones="${escapeHtml(copy.noMilestonesBody)}" data-lbl-payhosted="${escapeHtml(copy.payHostedCta)}" data-lbl-transferref="${escapeHtml(copy.transferRefLabel)}" data-lbl-paymentdue="${escapeHtml(copy.paymentDueLabel)}" data-lbl-received="${escapeHtml(copy.receivedLabel)}" data-lbl-stilldue="${escapeHtml(copy.stillDueLabel)}" data-lbl-returned="${escapeHtml(copy.returnedLabel)}" data-lbl-kept="${escapeHtml(copy.keptLabel)}" data-msg-slip-rejected="${escapeHtml(copy.slipRejectedNotice)}" data-msg-overdue="${escapeHtml(copy.overdueNotice)}" data-msg-overdue-noaccount="${escapeHtml(copy.overdueNoAccountNotice)}" data-lbl-shipped="${escapeHtml(copy.shippedLabel)}" data-lbl-tracking="${escapeHtml(copy.trackingLabel)}" data-default-stages="${escapeHtml(JSON.stringify(copy.defaultStages ?? null))}">`,
    `<header>`,
    `<p class="bt-eyebrow">${escapeHtml(isCheckout ? copy.eyebrowCheckout : copy.eyebrowQuote)}</p>`,
    `<h1>${escapeHtml(isCheckout ? copy.checkoutTitle : copy.quoteTitle)}</h1>`,
    `</header>`,
    `<div id="bt-live-quote-status" class="bt-sr-only" aria-live="polite"></div>`,
    `<div id="bt-live-quote-loading" class="bt-card"><p style="margin:0">${escapeHtml(copy.loadingNotice)}</p></div>`,
    `<div id="bt-live-quote-unavailable" class="bt-card" hidden>`,
    `<h2>${escapeHtml(copy.unavailableHeading)}</h2>`,
    `<p>${escapeHtml(copy.unavailableBody)}</p>`,
    `<div class="bt-live-actions"><a class="bt-btn bt-btn-primary" href="${escapeHtml(input.safeContactHref)}">${escapeHtml(copy.contactSupplierCta)}</a></div>`,
    `</div>`,
    `<div id="bt-live-quote-content" hidden>`,
    `<div class="bt-card">`,
    `<h2 id="bt-live-quote-number"></h2>`,
    `<div id="bt-live-meta-grid" class="bt-live-meta-grid"></div>`,
    actionLinksHtml,
    `</div>`,
    linesTableHtml,
    `<section class="bt-card">`,
    `<h2>${escapeHtml(copy.milestonesHeading)}</h2>`,
    `<div id="bt-live-milestones" class="bt-milestone-list"></div>`,
    `</section>`,
    acceptHtml,
    checkoutExtraHtml,
    `</div>`,
    `</section>`,
  ]
    .filter(Boolean)
    .join('\n')

  return renderBuyerShellDocument({
    pageId: isCheckout ? 'P02_MILESTONE_CHECKOUT' : 'P01_QUOTE_PI',
    figmaNodeId: isCheckout ? '45:2-P02-LIVE' : '45:2-P01-LIVE',
    title: isCheckout ? copy.checkoutTitle : copy.quoteTitle,
    description: isCheckout ? copy.checkoutDesc : copy.quoteDesc,
    noindex: true,
    shell: {
      ...input,
      activeNav: isCheckout ? 'payment' : 'quote',
      includeStickyMobileBar: false,
    },
    mainHtml,
    extraCss: isRtl(input.locale) ? LIVE_ENTRY_CSS + LIVE_ENTRY_RTL_CSS : LIVE_ENTRY_CSS,
    inlineJs: buildLiveQuoteEntryScript(input.locale),
  })
}
