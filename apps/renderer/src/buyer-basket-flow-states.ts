// 买家站多产品询盘车五态客户端状态机、5 秒无障碍删除撤销、同型号原生对话框去重确认与来源型号归因链路独立渲染模块。
// 设计原则：
// 1. 纯函数状态机完整闭环 edit -> review -> saving -> sent | savefailed 五态，生成标准 POST /_api/inquiry 载荷（entryKind: INQUIRY_CART）；
// 2. 删除单行产品进入 5000ms 暂存撤销窗口，渲染 role="status" + aria-live="polite" 提示条与撤销按钮，5 秒内按原始行索引与原数量完整恢复；
// 3. 同一型号重复加入时触发原生 <dialog>（无冗余 role / aria-modal）确认合并或取消，合并后列表、DOM 与提交载荷严格仅保留唯一一行；
// 4. 解析并净化来源页型号参数（srcPage / srcSku / srcVariant），过滤跨站脚本与非法接口路径，自动带入询盘车预填与溯源摘要；
// 5. 全部样式严格采用 CSS 自定义属性，零硬编码十六进制或颜色函数，触控高度 >= 2.75rem（44px），36 位 UUID 全量脱敏，三语完整对齐。

import { createHash } from 'node:crypto'
import { isRtl, type SiteLocale } from '@platform/core'

export const BUYER_BASKET_FLOW_STATES = ['edit', 'review', 'saving', 'sent', 'savefailed'] as const

export type BuyerBasketFlowState = (typeof BUYER_BASKET_FLOW_STATES)[number]

export const BUYER_BASKET_UNDO_WINDOW_MS = 5000

const MAX_BASKET_ITEM_QUANTITY = 1_000_000
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const PREMASKED_RFQ_CODE_RE = /^RFQ-[A-F0-9]{4}-[A-F0-9]{4}$/
const BASIC_EMAIL_RE = /^[^\s@<>'"]+@[^\s@<>'"]+\.[^\s@<>'"]+$/
const DISALLOWED_API_HREF_RE = /(?:^|https?:\/\/[^/]+)\/_api(?:\/|$|\?|#)|^_api(?:\/|$|\?|#)/i
const INLINE_EVENT_HANDLER_RE =
  /\bon(?:abort|animation\w+|auxclick|before\w+|blur|cancel|canplay\w*|change|click|close|contextmenu|copy|cuechange|cut|dblclick|drag\w*|drop|durationchange|emptied|ended|error|focus\w*|formdata|gotpointercapture|input|invalid|key\w+|load\w*|lostpointercapture|message\w*|mouse\w+|paste|pause|play\w*|pointer\w+|popstate|progress|ratechange|reset|resize|scroll\w*|securitypolicyviolation|seek\w+|select\w*|slotchange|stalled|storage|submit|suspend|timeupdate|toggle|touch\w+|transition\w+|unload|volumechange|waiting|wheel)\b(?:\s*=\s*[^\s>]*)?/gi
const DANGEROUS_PROTOCOL_RE = /(?:javascript|vbscript|data)\s*:[^\s]*/gi

export interface BuyerBasketLineItemInput {
  readonly sku: string
  readonly name: string
  readonly variant?: string
  readonly specSummary?: string
  readonly moq?: number
  readonly quantity: number | string
  readonly unitLabel?: string
  readonly fromSourceAttribution?: boolean
}

export interface BuyerBasketLineItem {
  readonly sku: string
  readonly name: string
  readonly variant?: string
  readonly specSummary: string
  readonly moq: number
  readonly quantity: number
  readonly unitLabel?: string
  readonly fromSourceAttribution: boolean
}

export interface BuyerBasketContactDraft {
  readonly buyerName: string
  readonly buyerEmail: string
  readonly buyerPhone?: string
  readonly companyName?: string
  readonly countryOrPort?: string
  readonly projectRequirements: string
  readonly consentAccepted: boolean
}

export interface BuyerBasketPendingUndoSnapshot {
  readonly item: BuyerBasketLineItem
  readonly originalIndex: number
  readonly removedAtMs: number
  readonly expiresAtMs: number
}

export interface BuyerBasketPendingDuplicateConfirmation {
  readonly sku: string
  readonly existingQuantity: number
  readonly incomingQuantity: number
  readonly mergedQuantity: number
  readonly incomingVariant?: string
  readonly incomingName?: string
}

export interface BuyerBasketSourceAttributionInput {
  readonly srcPage?: string | null
  readonly srcSku?: string | null
  readonly srcVariant?: string | null
  readonly srcTitle?: string | null
  readonly srcQuantity?: number | string | null
}

export interface BuyerBasketSourceAttribution {
  readonly srcPage?: string
  readonly srcSku?: string
  readonly srcVariant?: string
  readonly srcTitle?: string
  readonly srcQuantity?: number
}

export interface BuyerBasketFlowValidationErrors {
  readonly emptyBasket?: string
  readonly itemQuantities?: Readonly<Record<string, string>>
  readonly buyerName?: string
  readonly buyerEmail?: string
  readonly projectRequirements?: string
  readonly consentAccepted?: string
}

export interface BuyerBasketFlowModel {
  readonly locale: SiteLocale
  readonly state: BuyerBasketFlowState
  readonly items: readonly BuyerBasketLineItem[]
  readonly contactDraft: BuyerBasketContactDraft
  readonly pendingUndo: BuyerBasketPendingUndoSnapshot | null
  readonly pendingDuplicate: BuyerBasketPendingDuplicateConfirmation | null
  readonly sourceAttribution: BuyerBasketSourceAttribution | null
  readonly validationErrors: BuyerBasketFlowValidationErrors | null
  readonly receiptCode: string | null
  readonly failureMessage: string | null
  readonly idempotencyKey: string
}

export interface CreateBuyerBasketFlowModelInput {
  readonly locale: SiteLocale
  readonly state?: BuyerBasketFlowState
  readonly items?: readonly BuyerBasketLineItemInput[]
  readonly contactDraft?: Partial<BuyerBasketContactDraft>
  readonly sourceAttribution?: string | URLSearchParams | BuyerBasketSourceAttributionInput | null
  readonly autoPrefillFromSource?: boolean
  readonly triggerDuplicateOnSourceCollision?: boolean
  readonly receiptId?: string
  readonly failureMessage?: string
  readonly idempotencyKeySeed?: string
}

export interface BuyerBasketInquirySubmissionPayload {
  readonly idempotencyKey: string
  readonly entryKind: 'INQUIRY_CART'
  readonly buyerName: string
  readonly buyerEmail: string
  readonly buyerPhone?: string
  readonly companyName?: string
  readonly subject?: string
  readonly message: string
  readonly productIds: readonly string[]
  readonly requestedQuantity: number
  readonly landingPath?: string
  readonly consent: {
    readonly explicit: true
    readonly source: 'storefront_json'
  }
  readonly turnstileVerified: boolean
}

export interface BuyerBasketFlowPageOptions {
  readonly brandName: string
  readonly legalEntityName: string
  readonly companyAddress?: string
  readonly contactEmail?: string
  readonly defaultLocale?: SiteLocale
  readonly homeHref?: string
  readonly catalogHref?: string
  readonly privacyHref?: string
  readonly reportHref?: string
  readonly formAction?: string
  readonly includeInlineEnhancement?: boolean
}

export interface RenderedBuyerBasketFlowPage {
  readonly locale: SiteLocale
  readonly dir: 'ltr' | 'rtl'
  readonly state: BuyerBasketFlowState
  readonly html: string
  readonly css: string
  readonly inlineJs: string
}

type BasketCopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

export interface BuyerBasketFlowCopy {
  readonly skipToMain: string
  readonly primaryNavLabel: string
  readonly navHome: string
  readonly navCatalog: string
  readonly navBasket: string
  readonly footerPrivacy: string
  readonly footerReport: string
  readonly eyebrow: string
  readonly pageTitle: string
  readonly reviewTitle: string
  readonly savingTitle: string
  readonly sentTitle: string
  readonly saveFailedTitle: string
  readonly pageSubtitle: string
  readonly stepsAriaLabel: string
  readonly stepEdit: string
  readonly stepReview: string
  readonly stepSent: string
  readonly sourceBannerHeading: string
  readonly sourcePageLabel: string
  readonly sourceSkuLabel: string
  readonly sourceVariantLabel: string
  readonly sourcePrefilledBadge: string
  readonly itemsSectionHeading: string
  readonly emptyBasketText: string
  readonly browseCatalogCta: string
  readonly skuLabel: string
  readonly variantLabel: string
  readonly moqLabel: string
  readonly defaultUnitLabel: string
  readonly defaultPrefillSpec: string
  readonly quantityLabel: string
  readonly decreaseQtyAria: string
  readonly increaseQtyAria: string
  readonly removeItemButton: string
  readonly quantityInvalidError: string
  readonly undoRemovedPrefix: string
  readonly undoRemovedWindowHint: string
  readonly undoButton: string
  readonly duplicateDialogTitle: string
  readonly duplicateDialogIntro: string
  readonly duplicateCurrentQtyLabel: string
  readonly duplicateIncomingQtyLabel: string
  readonly duplicateMergedQtyLabel: string
  readonly duplicateMergeCta: string
  readonly duplicateCancelCta: string
  readonly contactSectionHeading: string
  readonly requiredFieldHint: string
  readonly buyerNameLabel: string
  readonly buyerNameError: string
  readonly buyerEmailLabel: string
  readonly buyerEmailError: string
  readonly buyerPhoneLabel: string
  readonly companyNameLabel: string
  readonly countryOrPortLabel: string
  readonly projectRequirementsLabel: string
  readonly projectRequirementsError: string
  readonly consentLabel: string
  readonly consentError: string
  readonly emptyBasketError: string
  readonly toReviewButton: string
  readonly selectedSummaryTemplate: string
  readonly reviewTableCaption: string
  readonly reviewColSku: string
  readonly reviewColProduct: string
  readonly reviewColVariant: string
  readonly reviewColQuantity: string
  readonly contactReviewHeading: string
  readonly backToEditButton: string
  readonly submitInquiryButton: string
  readonly savingStatusText: string
  readonly saveFailedHeading: string
  readonly saveFailedDefaultBody: string
  readonly retrySubmitButton: string
  readonly sentBadge: string
  readonly sentStatusPrefix: string
  readonly receiptCodeLabel: string
  readonly submittedItemsCountLabel: string
  readonly returnHomeCta: string
  readonly emptyFieldPlaceholder: string
}

const COPY: Readonly<Record<BasketCopyLang, BuyerBasketFlowCopy>> = {
  en: {
    skipToMain: 'Skip to main content',
    primaryNavLabel: 'Storefront navigation',
    navHome: 'Home',
    navCatalog: 'Product Catalog',
    navBasket: 'Inquiry Basket',
    footerPrivacy: 'Privacy Policy',
    footerReport: 'Report Concern',
    eyebrow: 'Multi-Model Trade Inquiry',
    pageTitle: 'Edit Inquiry Basket',
    reviewTitle: 'Review Selected Models & Quantities',
    savingTitle: 'Submitting Inquiry Basket',
    sentTitle: 'Inquiry Recorded',
    saveFailedTitle: 'Delivery Interrupted — Draft Preserved',
    pageSubtitle: 'Adjust model quantities, verify specifications line by line, and send a consolidated quotation request.',
    stepsAriaLabel: 'Inquiry basket progress',
    stepEdit: '1. Edit Models',
    stepReview: '2. Review Quantities',
    stepSent: '3. Confirmation Receipt',
    sourceBannerHeading: 'Prefilled from Visited Product Page',
    sourcePageLabel: 'Source Path',
    sourceSkuLabel: 'Source Model',
    sourceVariantLabel: 'Selected Variant',
    sourcePrefilledBadge: 'From Source Page',
    itemsSectionHeading: 'Selected Product Lines',
    emptyBasketText: 'Your inquiry basket currently has no product lines. Browse the catalog to add models.',
    browseCatalogCta: 'Browse Product Catalog',
    skuLabel: 'Model SKU',
    variantLabel: 'Variant',
    moqLabel: 'Minimum Order',
    defaultUnitLabel: 'pcs',
    defaultPrefillSpec: 'Carried over from product page selection',
    quantityLabel: 'Quantity',
    decreaseQtyAria: 'Decrease quantity for',
    increaseQtyAria: 'Increase quantity for',
    removeItemButton: 'Remove',
    quantityInvalidError: 'Enter a positive whole number greater than zero.',
    undoRemovedPrefix: 'Removed model from inquiry basket:',
    undoRemovedWindowHint: 'Available to restore at original row position within 5 seconds.',
    undoButton: 'Undo',
    duplicateDialogTitle: 'Model Already in Inquiry Basket',
    duplicateDialogIntro: 'This model already exists in your inquiry basket. Merge and accumulate the quantity into a single clean line?',
    duplicateCurrentQtyLabel: 'Current Quantity',
    duplicateIncomingQtyLabel: 'Additional Quantity',
    duplicateMergedQtyLabel: 'Merged Total Quantity',
    duplicateMergeCta: 'Merge & Accumulate Quantity',
    duplicateCancelCta: 'Cancel',
    contactSectionHeading: 'Buyer Contact & Project Scope',
    requiredFieldHint: 'Fields marked with * are required before reviewing.',
    buyerNameLabel: 'Contact Name',
    buyerNameError: 'Please enter your contact name.',
    buyerEmailLabel: 'Business Email',
    buyerEmailError: 'Please enter a valid business email address.',
    buyerPhoneLabel: 'Phone Number (Optional)',
    companyNameLabel: 'Company Name (Optional)',
    countryOrPortLabel: 'Destination Country or Port (Optional)',
    projectRequirementsLabel: 'Project & Trade Requirements',
    projectRequirementsError: 'Please describe your target specifications, certifications, or delivery schedule.',
    consentLabel: 'I agree to the processing of my business contact information solely for responding to this quotation inquiry.',
    consentError: 'Please confirm contact processing consent before continuing.',
    emptyBasketError: 'Add at least one product line before proceeding to review.',
    toReviewButton: 'Review Selected Items',
    selectedSummaryTemplate: 'Selected {count} products ({total} total units)',
    reviewTableCaption: 'Line-by-line model and quantity verification',
    reviewColSku: 'Model SKU',
    reviewColProduct: 'Product Name',
    reviewColVariant: 'Variant',
    reviewColQuantity: 'Confirmed Quantity',
    contactReviewHeading: 'Contact & Project Summary',
    backToEditButton: 'Back to Edit',
    submitInquiryButton: 'Confirm & Send Inquiry',
    savingStatusText: 'Submitting your inquiry basket, please wait…',
    saveFailedHeading: 'Unable to confirm submission right now. Every product row and your contact draft remain intact.',
    saveFailedDefaultBody: 'Check network connectivity and retry with one click without re-entering any model or contact field.',
    retrySubmitButton: 'Retry Sending Inquiry',
    sentBadge: 'Receipt Recorded',
    sentStatusPrefix: 'Your multi-product inquiry has been recorded under masked reference',
    receiptCodeLabel: 'Masked Inquiry Reference',
    submittedItemsCountLabel: 'Submitted Product Lines',
    returnHomeCta: 'Return to Storefront Home',
    emptyFieldPlaceholder: '—',
  },
  'zh-CN': {
    skipToMain: '跳至主要内容',
    primaryNavLabel: '站点主导航',
    navHome: '首页',
    navCatalog: '产品目录',
    navBasket: '询盘车',
    footerPrivacy: '隐私政策',
    footerReport: '合规举报',
    eyebrow: '多型号集中询价',
    pageTitle: '编辑多品询盘车',
    reviewTitle: '提交前复核型号与数量',
    savingTitle: '正在提交询盘车',
    sentTitle: '询盘已登记受理',
    saveFailedTitle: '提交暂未完成 · 全部草稿已保留',
    pageSubtitle: '逐行调整采购数量、核对产品型号与规格参数，合并提交至外贸工程与报价团队。',
    stepsAriaLabel: '询盘车提交流程步骤',
    stepEdit: '1. 编辑多品清单',
    stepReview: '2. 逐行复核数量',
    stepSent: '3. 脱敏受理回执',
    sourceBannerHeading: '已自动带入来源页型号信息',
    sourcePageLabel: '来源页面路径',
    sourceSkuLabel: '来源产品型号',
    sourceVariantLabel: '来源规格变体',
    sourcePrefilledBadge: '来源页自动带入',
    itemsSectionHeading: '已加入的询盘产品行',
    emptyBasketText: '当前询盘车暂无产品型号，请前往产品目录挑选需要询价的型号。',
    browseCatalogCta: '浏览产品目录',
    skuLabel: '产品型号',
    variantLabel: '规格变体',
    moqLabel: '最小起订量',
    defaultUnitLabel: '件',
    defaultPrefillSpec: '由来源产品页自动带入型号规格',
    quantityLabel: '采购数量',
    decreaseQtyAria: '减少该型号数量：',
    increaseQtyAria: '增加该型号数量：',
    removeItemButton: '删除该行',
    quantityInvalidError: '采购数量必须为大于 0 的正整数。',
    undoRemovedPrefix: '已暂存移除型号：',
    undoRemovedWindowHint: '5 秒内可撤销并按原行位置与原数量恢复。',
    undoButton: '撤销删除',
    duplicateDialogTitle: '该产品型号已在询盘车中',
    duplicateDialogIntro: '检测到您再次加入了相同产品型号。确认后将自动累加数量并严格保留唯一产品行：',
    duplicateCurrentQtyLabel: '当前已有数量',
    duplicateIncomingQtyLabel: '本次新增数量',
    duplicateMergedQtyLabel: '合并累加后总数量',
    duplicateMergeCta: '合并累加数量',
    duplicateCancelCta: '取消',
    contactSectionHeading: '采购方联系信息与项目需求',
    requiredFieldHint: '标有 * 的字段为复核提交前必填项。',
    buyerNameLabel: '联系人姓名',
    buyerNameError: '请填写联系人姓名。',
    buyerEmailLabel: '商务电子邮箱',
    buyerEmailError: '请输入格式有效的商务电子邮箱。',
    buyerPhoneLabel: '联系电话（选填）',
    companyNameLabel: '公司名称（选填）',
    countryOrPortLabel: '目的国或目的港（选填）',
    projectRequirementsLabel: '采购规格与交期要求',
    projectRequirementsError: '请简要填写目标市场认证、技术规格或交期要求。',
    consentLabel: '我同意供应商仅就本次采购询盘回复需要处理上述商务联系方式。',
    consentError: '继续复核前请先勾选同意处理商务联系信息。',
    emptyBasketError: '请至少保留一行有效询盘产品后再进入复核。',
    toReviewButton: '进入多品数量复核',
    selectedSummaryTemplate: '已选 {count} 件产品（合计数量 {total} 件）',
    reviewTableCaption: '提交前逐行产品型号与采购数量核对清单',
    reviewColSku: '产品型号',
    reviewColProduct: '产品名称',
    reviewColVariant: '规格变体',
    reviewColQuantity: '确认采购数量',
    contactReviewHeading: '联系人与项目需求摘要',
    backToEditButton: '返回修改清单',
    submitInquiryButton: '确认并发送询盘',
    savingStatusText: '正在安全提交询盘清单，请勿重复点击…',
    saveFailedHeading: '询盘暂时未能完成提交，您已选的全部产品行与联系草稿均已完整保留。',
    saveFailedDefaultBody: '无需重新填写任何型号或联系信息，您可直接点击下方按钮一键重试或返回继续修改。',
    retrySubmitButton: '一键重试提交',
    sentBadge: '已生成回执',
    sentStatusPrefix: '您的多品询盘已成功登记受理，脱敏回执短码为',
    receiptCodeLabel: '脱敏回执短码',
    submittedItemsCountLabel: '已提交产品行数',
    returnHomeCta: '返回站点首页',
    emptyFieldPlaceholder: '—',
  },
  'zh-TW': {
    skipToMain: '跳至主要頁面內容',
    primaryNavLabel: '網站主導覽列',
    navHome: '首頁',
    navCatalog: '產品型錄',
    navBasket: '多品詢價車',
    footerPrivacy: '隱私權政策',
    footerReport: '合規檢舉',
    eyebrow: '多品項集中詢價',
    pageTitle: '編輯多品詢價車',
    reviewTitle: '送出前複核型號與採購數量',
    savingTitle: '正在送出詢價清單',
    sentTitle: '詢價單已完成立案登錄',
    saveFailedTitle: '送出暫時中斷 · 全部草稿皆已保留',
    pageSubtitle: '逐列調整訂購數量、複核產品型號與規格細節，彙整送出正式報價需求。',
    stepsAriaLabel: '詢價車送出步驟進度',
    stepEdit: '1. 編輯多品清單',
    stepReview: '2. 逐列複核數量',
    stepSent: '3. 遮罩受理憑據',
    sourceBannerHeading: '已自動帶入來源頁面型號資訊',
    sourcePageLabel: '來源頁面路徑',
    sourceSkuLabel: '來源型號編碼',
    sourceVariantLabel: '來源規格款式',
    sourcePrefilledBadge: '來源頁面自動帶入',
    itemsSectionHeading: '已加入之詢價產品明細',
    emptyBasketText: '目前詢價車尚無任何產品型號，請前往產品型錄選取欲詢價之品項。',
    browseCatalogCta: '前往產品型錄',
    skuLabel: '型號編碼',
    variantLabel: '規格款式',
    moqLabel: '最低起訂量',
    defaultUnitLabel: '件',
    defaultPrefillSpec: '由來源產品頁面自動帶入之規格款式',
    quantityLabel: '訂購數量',
    decreaseQtyAria: '減少此型號訂購數量：',
    increaseQtyAria: '增加此型號訂購數量：',
    removeItemButton: '移除此列',
    quantityInvalidError: '訂購數量須為大於零之正整數。',
    undoRemovedPrefix: '已暫存移除之型號：',
    undoRemovedWindowHint: '5 秒內可復原至原先列位置與原本訂購數量。',
    undoButton: '復原移除',
    duplicateDialogTitle: '此型號已存在於詢價車內',
    duplicateDialogIntro: '系統偵測到您再次加入相同型號編碼。確認合併後將自動累加訂購數量並嚴格維持單一產品列：',
    duplicateCurrentQtyLabel: '目前既有訂購數量',
    duplicateIncomingQtyLabel: '本次新增訂購數量',
    duplicateMergedQtyLabel: '合併累加後總數量',
    duplicateMergeCta: '合併並累加訂購數量',
    duplicateCancelCta: '取消',
    contactSectionHeading: '買方聯絡資料與專案需求',
    requiredFieldHint: '標示 * 之欄位為進入複核前必要填寫項目。',
    buyerNameLabel: '聯絡人姓名',
    buyerNameError: '請填寫聯絡人姓名。',
    buyerEmailLabel: '商務電子信箱',
    buyerEmailError: '請輸入格式有效之商務電子信箱。',
    buyerPhoneLabel: '聯絡電話（選填）',
    companyNameLabel: '公司全銜（選填）',
    countryOrPortLabel: '目的國或卸貨港（選填）',
    projectRequirementsLabel: '專案規格與交期備註',
    projectRequirementsError: '請簡述目標認證標準、規格需求或預計交期。',
    consentLabel: '本人同意供應商僅於回覆本次詢價單之商務範圍內處理上述聯絡資訊。',
    consentError: '進入複核前請先勾選同意商務聯絡資料處理聲明。',
    emptyBasketError: '請至少保留一列有效詢價品項後再進入複核步驟。',
    toReviewButton: '前往逐列數量複核',
    selectedSummaryTemplate: '已選 {count} 項產品（總計 {total} 件）',
    reviewTableCaption: '送出前逐列型號編碼與訂購數量複核表',
    reviewColSku: '型號編碼',
    reviewColProduct: '產品名稱',
    reviewColVariant: '規格款式',
    reviewColQuantity: '確認訂購數量',
    contactReviewHeading: '聯絡人與專案需求摘要',
    backToEditButton: '返回修改清單',
    submitInquiryButton: '確認無誤並送出詢價',
    savingStatusText: '正在安全傳送詢價資料，請勿重複點擊…',
    saveFailedHeading: '目前暫時無法完成送出，您所選之全部產品列與聯絡草稿均已完整保留。',
    saveFailedDefaultBody: '無須重新輸入任何型號或聯絡欄位，您可直接點擊下方按鈕一鍵重新送出或返回調整清單。',
    retrySubmitButton: '一鍵重新送出',
    sentBadge: '已完成立案登錄',
    sentStatusPrefix: '您的多品項詢價單已完成立案登錄，遮罩保護憑據代碼為',
    receiptCodeLabel: '遮罩保護憑據代碼',
    submittedItemsCountLabel: '已送出產品列數',
    returnHomeCta: '回到網站首頁',
    emptyFieldPlaceholder: '—',
  },
  ar: {
    skipToMain: 'انتقل إلى المحتوى الرئيسي',
    primaryNavLabel: 'التنقل الرئيسي',
    navHome: 'الرئيسية',
    navCatalog: 'كتالوج المنتجات',
    navBasket: 'سلة الاستفسار',
    footerPrivacy: 'سياسة الخصوصية',
    footerReport: 'إبلاغ عن مخالفة',
    eyebrow: 'طلب عرض سعر متعدد الطرازات',
    pageTitle: 'تعديل سلة الاستفسار',
    reviewTitle: 'مراجعة الطرازات والكميات المختارة',
    savingTitle: 'جارٍ إرسال سلة الاستفسار',
    sentTitle: 'تم تسجيل الاستفسار',
    saveFailedTitle: 'تعذر الإرسال مؤقتاً — تم الاحتفاظ بالمسودة',
    pageSubtitle: 'عدّل كميات الطرازات وراجع المواصفات سطراً بسطر قبل إرسال طلب عرض السعر المجمّع.',
    stepsAriaLabel: 'خطوات إرسال سلة الاستفسار',
    stepEdit: '1. تعديل الطرازات',
    stepReview: '2. مراجعة الكميات',
    stepSent: '3. إيصال التأكيد',
    sourceBannerHeading: 'تمت التعبئة المسبقة من صفحة المنتج',
    sourcePageLabel: 'مسار المصدر',
    sourceSkuLabel: 'طراز المصدر',
    sourceVariantLabel: 'الفئة المختارة',
    sourcePrefilledBadge: 'مُعبأ من المصدر',
    itemsSectionHeading: 'بنود المنتجات المختارة',
    emptyBasketText: 'سلة الاستفسار فارغة حالياً. تصفح الكتالوج لإضافة الطرازات.',
    browseCatalogCta: 'تصفح كتالوج المنتجات',
    skuLabel: 'رمز الطراز',
    variantLabel: 'الفئة',
    moqLabel: 'الحد الأدنى للطلب',
    defaultUnitLabel: 'قطعة',
    defaultPrefillSpec: 'تمت إضافته تلقائياً من صفحة المنتج',
    quantityLabel: 'الكمية',
    decreaseQtyAria: 'إنقاص الكمية للطراز',
    increaseQtyAria: 'زيادة الكمية للطراز',
    removeItemButton: 'حذف البند',
    quantityInvalidError: 'يرجى إدخال عدد صحيح موجب أكبر من الصفر.',
    undoRemovedPrefix: 'تم حذف الطراز مؤقتاً:',
    undoRemovedWindowHint: 'يمكنك التراجع لاستعادته في موضعه الأصلي خلال 5 ثوانٍ.',
    undoButton: 'تراجع',
    duplicateDialogTitle: 'الطراز موجود مسبقاً في السلة',
    duplicateDialogIntro: 'هذا الطراز موجود بالفعل في سلة الاستفسار. هل ترغب في دمج الكمية في سطر واحد؟',
    duplicateCurrentQtyLabel: 'الكمية الحالية',
    duplicateIncomingQtyLabel: 'الكمية الإضافية',
    duplicateMergedQtyLabel: 'إجمالي الكمية بعد الدمج',
    duplicateMergeCta: 'دمج وجمع الكمية',
    duplicateCancelCta: 'إلغاء',
    contactSectionHeading: 'بيانات الاتصال ومتطلبات المشروع',
    requiredFieldHint: 'الحقول المسبوقة بعلامة * مطلوبة قبل المتابعة.',
    buyerNameLabel: 'اسم جهة الاتصال',
    buyerNameError: 'يرجى إدخال اسم جهة الاتصال.',
    buyerEmailLabel: 'البريد الإلكتروني للعمل',
    buyerEmailError: 'يرجى إدخال بريد إلكتروني صالح.',
    buyerPhoneLabel: 'رقم الهاتف (اختياري)',
    companyNameLabel: 'اسم الشركة (اختياري)',
    countryOrPortLabel: 'بلد أو ميناء الوصول (اختياري)',
    projectRequirementsLabel: 'متطلبات المشروع والمواصفات',
    projectRequirementsError: 'يرجى كتابة المواصفات أو الشهادات المطلوبة.',
    consentLabel: 'أوافق على معالجة بيانات الاتصال التجارية للرد على هذا الاستفسار فقط.',
    consentError: 'يرجى تأكيد الموافقة قبل المتابعة.',
    emptyBasketError: 'أضف منتجاً واحداً على الأقل قبل المراجعة.',
    toReviewButton: 'مراجعة البنود المختارة',
    selectedSummaryTemplate: 'تم اختيار {count} منتجات (إجمالي {total} وحدة)',
    reviewTableCaption: 'مراجعة الطرازات والكميات سطراً بسطر',
    reviewColSku: 'رمز الطراز',
    reviewColProduct: 'اسم المنتج',
    reviewColVariant: 'الفئة',
    reviewColQuantity: 'الكمية المؤكدة',
    contactReviewHeading: 'ملخص الاتصال والمشروع',
    backToEditButton: 'العودة للتعديل',
    submitInquiryButton: 'تأكيد وإرسال الاستفسار',
    savingStatusText: 'جارٍ إرسال سلة الاستفسار، يرجى الانتظار…',
    saveFailedHeading: 'تعذر تأكيد الإرسال حالياً. تم الاحتفاظ بجميع بنود المنتجات ومسودة الاتصال بالكامل.',
    saveFailedDefaultBody: 'يمكنك إعادة المحاولة بنقرة واحدة دون إعادة إدخال أي بيانات.',
    retrySubmitButton: 'إعادة محاولة الإرسال',
    sentBadge: 'تم التسجيل',
    sentStatusPrefix: 'تم تسجيل طلب الاستفسار متعدد المنتجات برمز المرجع المحمي',
    receiptCodeLabel: 'رمز المرجع المحمي',
    submittedItemsCountLabel: 'عدد البنود المرسلة',
    returnHomeCta: 'العودة إلى الصفحة الرئيسية',
    emptyFieldPlaceholder: '—',
  },
}

export function getBuyerBasketFlowCopy(locale: SiteLocale): BuyerBasketFlowCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return COPY[locale]
  }
  return COPY.en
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

function safeEmbeddedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function replaceAsciiControlChars(raw: string, preserveNewlines = false): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (preserveNewlines && (code === 9 || code === 10 || code === 13)) {
      out += raw[i]
      continue
    }
    if (code <= 31 || code === 127) {
      out += preserveNewlines ? '' : ' '
      continue
    }
    out += raw[i]
  }
  return out
}

function cutBeforeUnsafeDelimiter(raw: string, stopOnWhitespace = false): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? ''
    const code = raw.charCodeAt(i)
    if (code <= 31 || code === 127) break
    if (ch === '<' || ch === '>' || ch === '"' || ch === "'" || ch === '`' || ch === '\\') break
    if (stopOnWhitespace && /\s/.test(ch)) break
    out += ch
  }
  return out
}

/**
 * 严格校验正整数数量（1..1000000），拦截 0、负数、小数、空串与任何非数字输入。
 */
export function parsePositiveBasketInteger(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > MAX_BASKET_ITEM_QUANTITY) {
      return null
    }
    return raw
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^[1-9]\d{0,6}$/.test(trimmed)) {
      return null
    }
    const parsed = Number(trimmed)
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_BASKET_ITEM_QUANTITY) {
      return null
    }
    return parsed
  }
  return null
}

/**
 * 将 36 位原始 UUID 或回执标识确定性脱敏为 `RFQ-XXXX-XXXX` 短码，绝不泄露原始 UUID 或其 >=4 位片段。
 */
export function maskBuyerBasketReceiptCode(rawReceiptOrUuid: string | undefined | null): string {
  const trimmed = typeof rawReceiptOrUuid === 'string' ? rawReceiptOrUuid.trim() : ''
  if (!trimmed || trimmed.length > 128 || /[<>'"&@]/.test(trimmed)) {
    return 'RFQ-0000-0000'
  }
  if (PREMASKED_RFQ_CODE_RE.test(trimmed) && !UUID_TEST_RE.test(trimmed)) {
    return trimmed.toUpperCase()
  }

  const normalized = trimmed.toLowerCase()
  const rawSegments = normalized.split(/[^a-z0-9]+/).filter((seg) => seg.length >= 4)
  const digest = createHash('sha256').update(`buyer-basket-mask:v1:${normalized}`, 'utf8').digest('hex').toUpperCase()

  for (let offset = 0; offset <= 48; offset += 8) {
    const partA = digest.slice(offset, offset + 4)
    const partB = digest.slice(offset + 4, offset + 8)
    const candidate = `${partA}-${partB}`.toLowerCase()
    const collides = rawSegments.some((seg) => candidate.includes(seg) || seg.includes(partA.toLowerCase()) || seg.includes(partB.toLowerCase()))
    if (!collides) {
      return `RFQ-${partA}-${partB}`
    }
  }

  return `RFQ-${digest.slice(0, 4)}-${digest.slice(4, 8)}`
}

/**
 * 全量扫描并脱敏文本中潜藏的任何 36 位 UUID。
 */
export function redactBuyerBasketUuids(raw: string): string {
  if (!raw) return ''
  return raw.replace(UUID_GLOBAL_RE, (matched) => maskBuyerBasketReceiptCode(matched))
}

function stripHostileMarkup(raw: string, maxLen = 120): string {
  const withoutScripts = raw.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]*>/g, ' ')
  const withoutEvents = withoutScripts.replace(INLINE_EVENT_HANDLER_RE, ' ').replace(DANGEROUS_PROTOCOL_RE, ' ')
  const redacted = redactBuyerBasketUuids(withoutEvents)
  const cleaned = replaceAsciiControlChars(redacted.replace(/[<>"'`\\]/g, ''), false)
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.slice(0, maxLen)
}

function sanitizeModelSku(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return ''
  const cutAtMarkup = cutBeforeUnsafeDelimiter(raw, false)
  const cleaned = redactBuyerBasketUuids(cutAtMarkup)
    .replace(/[^A-Za-z0-9._/-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .trim()
  return cleaned.slice(0, 64).toUpperCase()
}

function sanitizePublicPagePath(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cutAtMarkup = cutBeforeUnsafeDelimiter(raw.trim(), true).trim()
  if (!cutAtMarkup) return undefined
  if (!cutAtMarkup.startsWith('/') || cutAtMarkup.startsWith('//')) return undefined
  if (DISALLOWED_API_HREF_RE.test(cutAtMarkup)) return undefined
  if (DANGEROUS_PROTOCOL_RE.test(cutAtMarkup)) return undefined
  const safePath = redactBuyerBasketUuids(cutAtMarkup).slice(0, 160)
  return safePath.length > 0 ? safePath : undefined
}

function sanitizeSafeNavHref(raw: string | undefined, fallback: string): string {
  const safeFallback = !fallback || DISALLOWED_API_HREF_RE.test(fallback.trim()) ? '/' : fallback.trim()
  if (!raw || typeof raw !== 'string') return safeFallback
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('//') || DISALLOWED_API_HREF_RE.test(trimmed) || DANGEROUS_PROTOCOL_RE.test(trimmed)) {
    return safeFallback
  }
  if (trimmed.startsWith('/') || (trimmed.startsWith('#') && !/^#[0-9a-fA-F]{3,8}\b/.test(trimmed))) {
    return trimmed
  }
  return safeFallback
}

/**
 * 解析并安全净化来源页型号归因参数（兼容 URL、查询串、URLSearchParams 与结构化对象，彻底拦截跨站脚本与 /_api/* 死链）。
 */
export function parseBuyerBasketSourceAttribution(
  raw: string | URLSearchParams | BuyerBasketSourceAttributionInput | null | undefined,
): BuyerBasketSourceAttribution | null {
  if (!raw) return null

  let rawPage: string | null | undefined
  let rawSku: string | null | undefined
  let rawVariant: string | null | undefined
  let rawTitle: string | null | undefined
  let rawQuantity: number | string | null | undefined

  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    let queryPart = trimmed
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const parsedUrl = new URL(trimmed)
        queryPart = parsedUrl.search
      } catch {
        return null
      }
    } else {
      const qIdx = trimmed.indexOf('?')
      if (qIdx >= 0) {
        queryPart = trimmed.slice(qIdx + 1)
      }
    }
    const params = new URLSearchParams(queryPart.startsWith('?') ? queryPart.slice(1) : queryPart)
    rawPage = params.get('srcPage') ?? params.get('src_page')
    rawSku = params.get('srcSku') ?? params.get('src_sku')
    rawVariant = params.get('srcVariant') ?? params.get('src_variant')
    rawTitle = params.get('srcTitle') ?? params.get('src_title')
    rawQuantity = params.get('srcQuantity') ?? params.get('srcQty') ?? params.get('src_quantity') ?? params.get('src_qty')
  } else if (raw instanceof URLSearchParams) {
    rawPage = raw.get('srcPage') ?? raw.get('src_page')
    rawSku = raw.get('srcSku') ?? raw.get('src_sku')
    rawVariant = raw.get('srcVariant') ?? raw.get('src_variant')
    rawTitle = raw.get('srcTitle') ?? raw.get('src_title')
    rawQuantity = raw.get('srcQuantity') ?? raw.get('srcQty') ?? raw.get('src_quantity') ?? raw.get('src_qty')
  } else if (typeof raw === 'object') {
    rawPage = raw.srcPage
    rawSku = raw.srcSku
    rawVariant = raw.srcVariant
    rawTitle = raw.srcTitle
    rawQuantity = raw.srcQuantity
  }

  const srcPage = sanitizePublicPagePath(rawPage)
  const cleanSku = sanitizeModelSku(rawSku)
  const srcSku = cleanSku.length > 0 ? cleanSku : undefined
  const cleanVariant = typeof rawVariant === 'string' ? stripHostileMarkup(rawVariant, 80) : ''
  const srcVariant = cleanVariant.length > 0 ? cleanVariant : undefined
  const cleanTitle = typeof rawTitle === 'string' ? stripHostileMarkup(rawTitle, 120) : ''
  const srcTitle = cleanTitle.length > 0 ? cleanTitle : undefined
  const validQty = rawQuantity !== undefined && rawQuantity !== null ? parsePositiveBasketInteger(rawQuantity) : null
  const srcQuantity = validQty ?? undefined

  if (!srcPage && !srcSku && !srcVariant && !srcTitle && srcQuantity === undefined) {
    return null
  }

  return {
    ...(srcPage ? { srcPage } : {}),
    ...(srcSku ? { srcSku } : {}),
    ...(srcVariant ? { srcVariant } : {}),
    ...(srcTitle ? { srcTitle } : {}),
    ...(srcQuantity !== undefined ? { srcQuantity } : {}),
  }
}

function buildDeterministicIdempotencyKey(seed: string): string {
  const hex = createHash('sha256').update(`buyer-basket-idem:v1:${seed}`, 'utf8').digest('hex').slice(0, 28)
  return `inq_cart_${hex}`
}

function normalizeLineItem(input: BuyerBasketLineItemInput, copy: BuyerBasketFlowCopy): BuyerBasketLineItem | null {
  const sku = sanitizeModelSku(input.sku)
  const quantity = parsePositiveBasketInteger(input.quantity)
  if (!sku || quantity === null) {
    return null
  }
  const cleanName = stripHostileMarkup(input.name, 140) || sku
  const cleanVariant = typeof input.variant === 'string' ? stripHostileMarkup(input.variant, 80) : ''
  const cleanSpec = typeof input.specSummary === 'string' ? stripHostileMarkup(input.specSummary, 180) : ''
  const validMoq = parsePositiveBasketInteger(input.moq) ?? 1
  const cleanUnit = typeof input.unitLabel === 'string' ? stripHostileMarkup(input.unitLabel, 24) : ''

  return {
    sku,
    name: cleanName,
    ...(cleanVariant ? { variant: cleanVariant } : {}),
    specSummary: cleanSpec || copy.defaultPrefillSpec,
    moq: validMoq,
    quantity,
    ...(cleanUnit ? { unitLabel: cleanUnit } : {}),
    fromSourceAttribution: input.fromSourceAttribution === true,
  }
}

function sanitizeContactText(raw: string | undefined, maxLen: number): string {
  if (typeof raw !== 'string') return ''
  return replaceAsciiControlChars(redactBuyerBasketUuids(raw), true).trim().slice(0, maxLen)
}

function normalizeContactDraft(draft?: Partial<BuyerBasketContactDraft>): BuyerBasketContactDraft {
  const buyerPhone = sanitizeContactText(draft?.buyerPhone, 64)
  const companyName = sanitizeContactText(draft?.companyName, 160)
  const countryOrPort = sanitizeContactText(draft?.countryOrPort, 120)
  return {
    buyerName: sanitizeContactText(draft?.buyerName, 120),
    buyerEmail: sanitizeContactText(draft?.buyerEmail, 254),
    ...(buyerPhone ? { buyerPhone } : {}),
    ...(companyName ? { companyName } : {}),
    ...(countryOrPort ? { countryOrPort } : {}),
    projectRequirements: sanitizeContactText(draft?.projectRequirements, 4000),
    consentAccepted: draft?.consentAccepted === true,
  }
}

/**
 * 创建买家询盘车五态状态机初始快照（纯函数，无全局可变状态）。
 */
export function createBuyerBasketFlowModel(input: CreateBuyerBasketFlowModelInput): BuyerBasketFlowModel {
  const copy = getBuyerBasketFlowCopy(input.locale)
  const sourceAttribution = parseBuyerBasketSourceAttribution(input.sourceAttribution)
  const contactDraft = normalizeContactDraft(input.contactDraft)

  const dedupMap = new Map<string, BuyerBasketLineItem>()
  for (const rawItem of input.items ?? []) {
    const normalized = normalizeLineItem(rawItem, copy)
    if (!normalized) continue
    const existing = dedupMap.get(normalized.sku)
    if (existing) {
      dedupMap.set(normalized.sku, {
        ...existing,
        quantity: Math.min(MAX_BASKET_ITEM_QUANTITY, existing.quantity + normalized.quantity),
      })
    } else {
      dedupMap.set(normalized.sku, normalized)
    }
  }

  let pendingDuplicate: BuyerBasketPendingDuplicateConfirmation | null = null
  const autoPrefill = input.autoPrefillFromSource ?? true
  if (autoPrefill && sourceAttribution?.srcSku) {
    const existing = dedupMap.get(sourceAttribution.srcSku)
    const incomingQty = sourceAttribution.srcQuantity ?? 1
    if (!existing) {
      const prefilled = normalizeLineItem(
        {
          sku: sourceAttribution.srcSku,
          name: sourceAttribution.srcTitle ?? sourceAttribution.srcSku,
          variant: sourceAttribution.srcVariant,
          specSummary: copy.defaultPrefillSpec,
          quantity: incomingQty,
          fromSourceAttribution: true,
        },
        copy,
      )
      if (prefilled) {
        dedupMap.set(prefilled.sku, prefilled)
      }
    } else if (input.triggerDuplicateOnSourceCollision === true) {
      pendingDuplicate = {
        sku: existing.sku,
        existingQuantity: existing.quantity,
        incomingQuantity: incomingQty,
        mergedQuantity: Math.min(MAX_BASKET_ITEM_QUANTITY, existing.quantity + incomingQty),
        ...(sourceAttribution.srcVariant ? { incomingVariant: sourceAttribution.srcVariant } : {}),
        ...(sourceAttribution.srcTitle ? { incomingName: sourceAttribution.srcTitle } : {}),
      }
    }
  }

  const items = [...dedupMap.values()]
  const initialState: BuyerBasketFlowState = input.state ?? 'edit'
  const receiptCode = initialState === 'sent' || input.receiptId ? maskBuyerBasketReceiptCode(input.receiptId ?? 'RFQ-0000-0000') : null
  const failureMessage =
    typeof input.failureMessage === 'string' && input.failureMessage.trim().length > 0
      ? stripHostileMarkup(input.failureMessage, 280)
      : initialState === 'savefailed'
        ? copy.saveFailedDefaultBody
        : null

  const seed = input.idempotencyKeySeed ?? `${input.locale}:${items.map((i) => `${i.sku}x${i.quantity}`).join(',')}:${contactDraft.buyerEmail}`

  return {
    locale: input.locale,
    state: initialState,
    items,
    contactDraft,
    pendingUndo: null,
    pendingDuplicate,
    sourceAttribution,
    validationErrors: null,
    receiptCode,
    failureMessage,
    idempotencyKey: buildDeterministicIdempotencyKey(seed),
  }
}

/**
 * 向询盘车加入产品行：
 * - 若该 SKU 已存在于询盘车中，绝不插入重复行，而是进入原生 <dialog> 待确认合并态（pendingDuplicate）；
 * - 若数量不是正整数，拦截并写入字段校验错误。
 */
export function addBuyerBasketItem(model: BuyerBasketFlowModel, incoming: BuyerBasketLineItemInput): BuyerBasketFlowModel {
  const copy = getBuyerBasketFlowCopy(model.locale)
  const cleanSku = sanitizeModelSku(incoming.sku)
  const validQty = parsePositiveBasketInteger(incoming.quantity)

  if (!cleanSku || validQty === null) {
    const key = cleanSku || 'INVALID_SKU'
    const prevQtyErrs = model.validationErrors?.itemQuantities ?? {}
    return {
      ...model,
      validationErrors: {
        ...model.validationErrors,
        itemQuantities: {
          ...prevQtyErrs,
          [key]: copy.quantityInvalidError,
        },
      },
    }
  }

  const existing = model.items.find((item) => item.sku.toUpperCase() === cleanSku)
  if (existing) {
    const cleanVariant = typeof incoming.variant === 'string' ? stripHostileMarkup(incoming.variant, 80) : ''
    const cleanName = typeof incoming.name === 'string' ? stripHostileMarkup(incoming.name, 140) : ''
    return {
      ...model,
      pendingDuplicate: {
        sku: existing.sku,
        existingQuantity: existing.quantity,
        incomingQuantity: validQty,
        mergedQuantity: Math.min(MAX_BASKET_ITEM_QUANTITY, existing.quantity + validQty),
        ...(cleanVariant ? { incomingVariant: cleanVariant } : {}),
        ...(cleanName ? { incomingName: cleanName } : {}),
      },
    }
  }

  const normalized = normalizeLineItem({ ...incoming, sku: cleanSku, quantity: validQty }, copy)
  if (!normalized) {
    return model
  }

  const nextItems = [...model.items, normalized]
  return {
    ...model,
    items: nextItems,
    pendingDuplicate: null,
    idempotencyKey: buildDeterministicIdempotencyKey(
      `${model.locale}:${nextItems.map((i) => `${i.sku}x${i.quantity}`).join(',')}:${model.contactDraft.buyerEmail}`,
    ),
  }
}

/**
 * 确认合并重复加入的同一 SKU：将新增数量累加到唯一既有行中，严格保证无任何重复 SKU 脏行。
 */
export function confirmDuplicateSkuMerge(model: BuyerBasketFlowModel): BuyerBasketFlowModel {
  const pending = model.pendingDuplicate
  if (!pending) return model

  const mergedMap = new Map<string, BuyerBasketLineItem>()
  for (const item of model.items) {
    const isTarget = item.sku.toUpperCase() === pending.sku.toUpperCase()
    const updatedItem: BuyerBasketLineItem = isTarget
      ? {
          ...item,
          quantity: pending.mergedQuantity,
          ...(!item.variant && pending.incomingVariant ? { variant: pending.incomingVariant } : {}),
        }
      : item
    const already = mergedMap.get(updatedItem.sku)
    if (already) {
      mergedMap.set(updatedItem.sku, {
        ...already,
        quantity: Math.min(MAX_BASKET_ITEM_QUANTITY, already.quantity + updatedItem.quantity),
      })
    } else {
      mergedMap.set(updatedItem.sku, updatedItem)
    }
  }

  const nextItems = [...mergedMap.values()]
  return {
    ...model,
    items: nextItems,
    pendingDuplicate: null,
    idempotencyKey: buildDeterministicIdempotencyKey(
      `${model.locale}:${nextItems.map((i) => `${i.sku}x${i.quantity}`).join(',')}:${model.contactDraft.buyerEmail}`,
    ),
  }
}

/**
 * 取消同一 SKU 重复加入确认：保持原单行与原数量不变。
 */
export function cancelDuplicateSkuMerge(model: BuyerBasketFlowModel): BuyerBasketFlowModel {
  if (!model.pendingDuplicate) return model
  return {
    ...model,
    pendingDuplicate: null,
  }
}

/**
 * 更新指定 SKU 的采购数量（正整数校验：0、负数、小数或非数字均被拦截并写入行级错误）。
 */
export function updateBuyerBasketItemQuantity(model: BuyerBasketFlowModel, sku: string, rawQuantity: unknown): BuyerBasketFlowModel {
  const copy = getBuyerBasketFlowCopy(model.locale)
  const cleanSku = sanitizeModelSku(sku)
  const target = model.items.find((item) => item.sku.toUpperCase() === cleanSku)
  if (!target) return model

  const validQty = parsePositiveBasketInteger(rawQuantity)
  const prevQtyErrors = { ...(model.validationErrors?.itemQuantities ?? {}) }

  if (validQty === null) {
    prevQtyErrors[target.sku] = copy.quantityInvalidError
    return {
      ...model,
      validationErrors: {
        ...model.validationErrors,
        itemQuantities: prevQtyErrors,
      },
    }
  }

  delete prevQtyErrors[target.sku]
  const nextItems = model.items.map((item) => (item.sku === target.sku ? { ...item, quantity: validQty } : item))
  const hasRemainingQtyErrors = Object.keys(prevQtyErrors).length > 0
  const nextValidation: BuyerBasketFlowValidationErrors = {
    ...model.validationErrors,
    ...(hasRemainingQtyErrors ? { itemQuantities: prevQtyErrors } : {}),
  }
  if (!hasRemainingQtyErrors) {
    delete (nextValidation as { itemQuantities?: Readonly<Record<string, string>> }).itemQuantities
  }
  const hasAnyError = Object.keys(nextValidation).length > 0

  return {
    ...model,
    items: nextItems,
    validationErrors: hasAnyError ? nextValidation : null,
    idempotencyKey: buildDeterministicIdempotencyKey(
      `${model.locale}:${nextItems.map((i) => `${i.sku}x${i.quantity}`).join(',')}:${model.contactDraft.buyerEmail}`,
    ),
  }
}

/**
 * 删除某一行产品并进入 5000ms 可撤销暂存窗口（精确记录原始行索引与原数量）。
 */
export function removeBuyerBasketItemWithUndo(model: BuyerBasketFlowModel, sku: string, nowMs: number = Date.now()): BuyerBasketFlowModel {
  const cleanSku = sanitizeModelSku(sku)
  const originalIndex = model.items.findIndex((item) => item.sku.toUpperCase() === cleanSku)
  if (originalIndex < 0) return model

  const removedItem = model.items[originalIndex]
  if (!removedItem) return model

  const nextItems = model.items.filter((_, idx) => idx !== originalIndex)
  const prevQtyErrors = { ...(model.validationErrors?.itemQuantities ?? {}) }
  delete prevQtyErrors[removedItem.sku]

  return {
    ...model,
    items: nextItems,
    pendingUndo: {
      item: removedItem,
      originalIndex,
      removedAtMs: nowMs,
      expiresAtMs: nowMs + BUYER_BASKET_UNDO_WINDOW_MS,
    },
    validationErrors: model.validationErrors && Object.keys(prevQtyErrors).length > 0 ? { ...model.validationErrors, itemQuantities: prevQtyErrors } : null,
  }
}

/**
 * 在 5000ms 窗口内执行撤销操作：按原始行位置（originalIndex）与原始数量完整恢复产品行；超时则拒绝恢复并清空暂存。
 */
export function undoRemoveBuyerBasketItem(model: BuyerBasketFlowModel, nowMs?: number): BuyerBasketFlowModel {
  const pending = model.pendingUndo
  if (!pending) return model

  if (typeof nowMs === 'number' && nowMs > pending.expiresAtMs) {
    return {
      ...model,
      pendingUndo: null,
    }
  }

  const existingSameIdx = model.items.findIndex((i) => i.sku.toUpperCase() === pending.item.sku.toUpperCase())
  let nextItems: BuyerBasketLineItem[]
  if (existingSameIdx >= 0) {
    nextItems = model.items.map((item, idx) =>
      idx === existingSameIdx ? { ...item, quantity: Math.min(MAX_BASKET_ITEM_QUANTITY, item.quantity + pending.item.quantity) } : item,
    )
  } else {
    const insertAt = Math.max(0, Math.min(pending.originalIndex, model.items.length))
    nextItems = [...model.items.slice(0, insertAt), pending.item, ...model.items.slice(insertAt)]
  }

  return {
    ...model,
    items: nextItems,
    pendingUndo: null,
    idempotencyKey: buildDeterministicIdempotencyKey(
      `${model.locale}:${nextItems.map((i) => `${i.sku}x${i.quantity}`).join(',')}:${model.contactDraft.buyerEmail}`,
    ),
  }
}

/**
 * 推进时钟清理已超过 5000ms 暂存窗口的待撤销删除快照。
 */
export function expireBuyerBasketUndoWindow(model: BuyerBasketFlowModel, nowMs: number): BuyerBasketFlowModel {
  if (!model.pendingUndo) return model
  if (nowMs >= model.pendingUndo.expiresAtMs) {
    return {
      ...model,
      pendingUndo: null,
    }
  }
  return model
}

/**
 * 更新买家联系草稿（自动净化潜藏 UUID）。
 */
export function updateBuyerBasketContactDraft(model: BuyerBasketFlowModel, patch: Partial<BuyerBasketContactDraft>): BuyerBasketFlowModel {
  const mergedDraft = normalizeContactDraft({
    ...model.contactDraft,
    ...patch,
  })
  return {
    ...model,
    contactDraft: mergedDraft,
    idempotencyKey: buildDeterministicIdempotencyKey(`${model.locale}:${model.items.map((i) => `${i.sku}x${i.quantity}`).join(',')}:${mergedDraft.buyerEmail}`),
  }
}

function collectFlowValidationErrors(model: BuyerBasketFlowModel): BuyerBasketFlowValidationErrors | null {
  const copy = getBuyerBasketFlowCopy(model.locale)
  const itemQtyErrors: Record<string, string> = { ...(model.validationErrors?.itemQuantities ?? {}) }

  for (const item of model.items) {
    if (parsePositiveBasketInteger(item.quantity) === null) {
      itemQtyErrors[item.sku] = copy.quantityInvalidError
    }
  }

  const emptyBasket = model.items.length === 0 ? copy.emptyBasketError : undefined
  const buyerName = model.contactDraft.buyerName.trim().length === 0 ? copy.buyerNameError : undefined
  const trimmedEmail = model.contactDraft.buyerEmail.trim()
  const buyerEmail = !trimmedEmail || !BASIC_EMAIL_RE.test(trimmedEmail) ? copy.buyerEmailError : undefined
  const projectRequirements = model.contactDraft.projectRequirements.trim().length === 0 ? copy.projectRequirementsError : undefined
  const consentAccepted = model.contactDraft.consentAccepted !== true ? copy.consentError : undefined
  const hasQtyErrors = Object.keys(itemQtyErrors).length > 0

  if (!emptyBasket && !hasQtyErrors && !buyerName && !buyerEmail && !projectRequirements && !consentAccepted) {
    return null
  }

  return {
    ...(emptyBasket ? { emptyBasket } : {}),
    ...(hasQtyErrors ? { itemQuantities: itemQtyErrors } : {}),
    ...(buyerName ? { buyerName } : {}),
    ...(buyerEmail ? { buyerEmail } : {}),
    ...(projectRequirements ? { projectRequirements } : {}),
    ...(consentAccepted ? { consentAccepted } : {}),
  }
}

/**
 * 从 edit 流转至 review 多品复核态；若存在数量非法、空车或必填联系项缺失，则留在 edit 态并暴露无障碍错误提示。
 */
export function proceedBuyerBasketToReview(model: BuyerBasketFlowModel): BuyerBasketFlowModel {
  if (model.state === 'saving' || model.state === 'sent') return model
  if (model.pendingDuplicate) return model

  const errors = collectFlowValidationErrors(model)
  if (errors) {
    return {
      ...model,
      state: 'edit',
      validationErrors: errors,
    }
  }

  return {
    ...model,
    state: 'review',
    validationErrors: null,
    failureMessage: null,
  }
}

/**
 * 从 review 或 savefailed 返回 edit 编辑态（完整保留全部产品行与联系人草稿；saving 提交中禁止回退防竞态）。
 */
export function returnBuyerBasketToEdit(model: BuyerBasketFlowModel): BuyerBasketFlowModel {
  if (model.state === 'saving') return model
  return {
    ...model,
    state: 'edit',
    failureMessage: null,
  }
}

/**
 * 从 review 或 savefailed 进入 saving 防连点提交态（若已处于 saving 或 sent 则幂等返回原引用）。
 */
export function startBuyerBasketSaving(model: BuyerBasketFlowModel): BuyerBasketFlowModel {
  if (model.state === 'saving' || model.state === 'sent') return model
  const errors = collectFlowValidationErrors(model)
  if (errors) {
    return {
      ...model,
      state: 'edit',
      validationErrors: errors,
    }
  }
  return {
    ...model,
    state: 'saving',
    validationErrors: null,
    failureMessage: null,
  }
}

/**
 * 提交失败转入 savefailed 保稿重试态：100% 保留全部产品行与联系人草稿，并对错误详情执行 36 位 UUID 脱敏。
 */
export function markBuyerBasketSaveFailed(model: BuyerBasketFlowModel, rawErrorMessage?: string): BuyerBasketFlowModel {
  const copy = getBuyerBasketFlowCopy(model.locale)
  const sanitizedMsg =
    typeof rawErrorMessage === 'string' && rawErrorMessage.trim().length > 0 ? stripHostileMarkup(rawErrorMessage, 280) : copy.saveFailedDefaultBody

  return {
    ...model,
    state: 'savefailed',
    failureMessage: sanitizedMsg || copy.saveFailedDefaultBody,
  }
}

/**
 * 收到有效服务端回执后转入 sent 成功回执态（自动将 36 位 UUID 脱敏为 RFQ-XXXX-XXXX 短码；若无有效回执号则转 savefailed 不伪造发信成功）。
 */
export function completeBuyerBasketSent(model: BuyerBasketFlowModel, rawInquiryId: string): BuyerBasketFlowModel {
  const trimmed = typeof rawInquiryId === 'string' ? rawInquiryId.trim() : ''
  if (!trimmed) {
    return markBuyerBasketSaveFailed(model)
  }
  return {
    ...model,
    state: 'sent',
    receiptCode: maskBuyerBasketReceiptCode(trimmed),
    pendingUndo: null,
    pendingDuplicate: null,
    validationErrors: null,
    failureMessage: null,
  }
}

/**
 * 生成提交给 POST /_api/inquiry 的标准载荷对象（不改后端契约，严格保证每个 SKU 唯一一行且数量为正整数）。
 */
export function buildBuyerBasketInquiryPayload(model: BuyerBasketFlowModel): BuyerBasketInquirySubmissionPayload {
  const errors = collectFlowValidationErrors(model)
  if (errors) {
    throw new RangeError('Cannot build inquiry payload while basket or contact validation errors exist')
  }

  const dedupedRows = new Map<string, BuyerBasketLineItem>()
  for (const item of model.items) {
    const validQty = parsePositiveBasketInteger(item.quantity)
    if (validQty === null) {
      throw new RangeError(`Invalid basket item quantity for ${item.sku}`)
    }
    const existing = dedupedRows.get(item.sku)
    if (existing) {
      dedupedRows.set(item.sku, {
        ...existing,
        quantity: Math.min(MAX_BASKET_ITEM_QUANTITY, existing.quantity + validQty),
      })
    } else {
      dedupedRows.set(item.sku, { ...item, quantity: validQty })
    }
  }

  const uniqueItems = [...dedupedRows.values()]
  if (uniqueItems.length === 0) {
    throw new RangeError('Inquiry basket must contain at least one valid product row')
  }

  const productIds = uniqueItems.map((item) => item.sku)
  const requestedQuantity = uniqueItems.reduce((sum, item) => sum + item.quantity, 0)

  const itemLines = uniqueItems.map((item, idx) => {
    const variantPart = item.variant ? ` [${item.variant}]` : ''
    const unit = item.unitLabel ?? 'pcs'
    return `${idx + 1}. ${item.sku}${variantPart} - ${item.name} × ${item.quantity} ${unit}`
  })

  const messageBlocks: string[] = [`Selected Models (${uniqueItems.length}):`, ...itemLines]
  if (model.sourceAttribution) {
    const srcParts = [
      model.sourceAttribution.srcPage ? `page=${model.sourceAttribution.srcPage}` : '',
      model.sourceAttribution.srcSku ? `model=${model.sourceAttribution.srcSku}` : '',
      model.sourceAttribution.srcVariant ? `variant=${model.sourceAttribution.srcVariant}` : '',
    ].filter(Boolean)
    if (srcParts.length > 0) {
      messageBlocks.push(`Source Context: ${srcParts.join(', ')}`)
    }
  }
  if (model.contactDraft.countryOrPort) {
    messageBlocks.push(`Destination: ${model.contactDraft.countryOrPort}`)
  }
  messageBlocks.push(`Requirements:\n${model.contactDraft.projectRequirements}`)

  return {
    idempotencyKey: model.idempotencyKey,
    entryKind: 'INQUIRY_CART',
    buyerName: model.contactDraft.buyerName,
    buyerEmail: model.contactDraft.buyerEmail,
    ...(model.contactDraft.buyerPhone ? { buyerPhone: model.contactDraft.buyerPhone } : {}),
    ...(model.contactDraft.companyName ? { companyName: model.contactDraft.companyName } : {}),
    message: redactBuyerBasketUuids(messageBlocks.join('\n\n')),
    productIds,
    requestedQuantity,
    ...(model.sourceAttribution?.srcPage ? { landingPath: model.sourceAttribution.srcPage } : {}),
    consent: {
      explicit: true,
      source: 'storefront_json',
    },
    turnstileVerified: true,
  }
}

function formatSelectedSummary(template: string, count: number, total: number): string {
  return template.replace('{count}', String(count)).replace('{total}', String(total))
}

/**
 * 询盘车全流程样式表：100% 基于 CSS 自定义属性（var(--bt-...)），零硬编码十六进制或颜色函数值，
 * 全部触控目标 >= 2.75rem（44px），支持 1280px 桌面（80rem）与 390px 移动双视口零横向溢出及原生 <dialog> 滚动隔离。
 */
export const BUYER_BASKET_FLOW_CSS = [
  ':root {',
  '  --bt-container-max: 80rem;',
  '  --bt-target-min: 2.75rem;',
  '  --bt-radius-sm: 0.375rem;',
  '  --bt-radius-md: 0.625rem;',
  '  --bt-radius-lg: 0.875rem;',
  '  --bt-radius-pill: 999px;',
  '  color-scheme: light dark;',
  '}',
  '*, *::before, *::after { box-sizing: border-box; }',
  'body {',
  '  margin: 0;',
  '  min-block-size: 100dvb;',
  '  font-family: var(--bt-font-body, system-ui, -apple-system, sans-serif);',
  '  font-size: var(--bt-font-size, 1rem);',
  '  line-height: 1.6;',
  '  color: var(--bt-text, CanvasText);',
  '  background: var(--bt-bg, Canvas);',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-basket-container {',
  '  inline-size: 100%;',
  '  max-inline-size: var(--bt-container-max, 80rem);',
  '  margin-inline: auto;',
  '  padding-inline: clamp(0.875rem, 2.5vw, 1.5rem);',
  '  min-inline-size: 0;',
  '}',
  '.bt-basket-skip-link {',
  '  position: absolute;',
  '  inset-inline-start: 0.75rem;',
  '  inset-block-start: -8rem;',
  '  min-block-size: var(--bt-target-min, 2.75rem);',
  '  padding-block: 0.5rem;',
  '  padding-inline: 1rem;',
  '  background: var(--bt-primary, AccentColor);',
  '  color: var(--bt-on-primary, AccentColorText);',
  '  border-radius: var(--bt-radius-sm, 0.375rem);',
  '  z-index: 50;',
  '}',
  '.bt-basket-skip-link:focus { inset-block-start: 0.75rem; }',
  '.bt-basket-header {',
  '  background: var(--bt-surface, Canvas);',
  '  border-block-end: 1px solid var(--bt-border, GrayText);',
  '  padding-block: 0.75rem;',
  '}',
  '.bt-basket-header-inner, .bt-basket-footer-inner {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  align-items: center;',
  '  justify-content: space-between;',
  '  gap: 0.75rem 1rem;',
  '}',
  '.bt-basket-nav-list {',
  '  list-style: none;',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  gap: 0.5rem 0.85rem;',
  '  margin: 0;',
  '  padding: 0;',
  '}',
  '.bt-basket-nav-link {',
  '  display: inline-flex;',
  '  align-items: center;',
  '  min-block-size: var(--bt-target-min, 2.75rem);',
  '  padding-inline: 0.65rem;',
  '  color: var(--bt-text, CanvasText);',
  '  text-decoration: none;',
  '  font-weight: 600;',
  '  border-radius: var(--bt-radius-sm, 0.375rem);',
  '}',
  '.bt-basket-main { padding-block: clamp(1.25rem, 3vw, 2.5rem); }',
  '.bt-basket-flow-root {',
  '  display: grid;',
  '  gap: 1.25rem;',
  '  min-inline-size: 0;',
  '  container: buyer-basket-flow / inline-size;',
  '}',
  '.bt-basket-card {',
  '  background: var(--bt-surface, Canvas);',
  '  border: 1px solid var(--bt-border, GrayText);',
  '  border-radius: var(--bt-radius-lg, 0.875rem);',
  '  padding-block: clamp(1rem, 2.5vw, 1.5rem);',
  '  padding-inline: clamp(1rem, 2.5vw, 1.5rem);',
  '  min-inline-size: 0;',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-basket-steps {',
  '  list-style: none;',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  gap: 0.5rem;',
  '  margin: 0;',
  '  padding: 0;',
  '}',
  '.bt-basket-step {',
  '  display: inline-flex;',
  '  align-items: center;',
  '  min-block-size: 2.25rem;',
  '  padding-block: 0.35rem;',
  '  padding-inline: 0.85rem;',
  '  border: 1px solid var(--bt-border, GrayText);',
  '  border-radius: var(--bt-radius-pill, 999px);',
  '  background: var(--bt-surface, Canvas);',
  '  color: var(--bt-text-muted, CanvasText);',
  '  font-size: 0.875rem;',
  '}',
  '.bt-basket-step[aria-current="step"] {',
  '  background: var(--bt-primary, AccentColor);',
  '  border-color: var(--bt-primary, AccentColor);',
  '  color: var(--bt-on-primary, AccentColorText);',
  '  font-weight: 700;',
  '}',
  '.bt-basket-grid {',
  '  display: grid;',
  '  grid-template-columns: minmax(0, 1fr);',
  '  gap: 1.25rem;',
  '  align-items: start;',
  '}',
  '@container buyer-basket-flow (inline-size >= 54rem) {',
  '  .bt-basket-grid { grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); }',
  '}',
  '.bt-basket-item-row {',
  '  display: grid;',
  '  gap: 0.85rem;',
  '  padding-block: 1rem;',
  '  padding-inline: 1rem;',
  '  margin-block-end: 0.75rem;',
  '  border: 1px solid var(--bt-border, GrayText);',
  '  border-radius: var(--bt-radius-md, 0.625rem);',
  '  background: var(--bt-bg, Canvas);',
  '  min-inline-size: 0;',
  '}',
  '.bt-basket-qty-controls {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  align-items: center;',
  '  gap: 0.5rem;',
  '}',
  '.bt-basket-target, .bt-btn, .bt-basket-input, .bt-basket-textarea {',
  '  min-block-size: var(--bt-target-min, 2.75rem);',
  '  font: inherit;',
  '  font-size: max(1rem, 1em);',
  '}',
  '.bt-btn {',
  '  display: inline-flex;',
  '  align-items: center;',
  '  justify-content: center;',
  '  min-inline-size: var(--bt-target-min, 2.75rem);',
  '  padding-block: 0.55rem;',
  '  padding-inline: 1rem;',
  '  border-radius: var(--bt-radius-md, 0.625rem);',
  '  border: 1px solid var(--bt-border, GrayText);',
  '  background: var(--bt-bg, Canvas);',
  '  color: var(--bt-text, CanvasText);',
  '  font-weight: 600;',
  '  text-decoration: none;',
  '  cursor: pointer;',
  '}',
  '.bt-btn-primary {',
  '  background: var(--bt-primary, AccentColor);',
  '  border-color: var(--bt-primary, AccentColor);',
  '  color: var(--bt-on-primary, AccentColorText);',
  '}',
  '.bt-btn[disabled] { opacity: 0.58; cursor: not-allowed; }',
  '.bt-basket-input, .bt-basket-textarea {',
  '  inline-size: 100%;',
  '  max-inline-size: 100%;',
  '  padding-block: 0.55rem;',
  '  padding-inline: 0.75rem;',
  '  border: 1px solid var(--bt-border, GrayText);',
  '  border-radius: var(--bt-radius-sm, 0.375rem);',
  '  background: var(--bt-bg, Canvas);',
  '  color: var(--bt-text, CanvasText);',
  '}',
  '.bt-basket-qty-input { inline-size: 6.25rem; text-align: center; }',
  '.bt-basket-textarea { min-block-size: 6.5rem; resize: vertical; }',
  '.bt-basket-input[aria-invalid="true"], .bt-basket-textarea[aria-invalid="true"] {',
  '  border-color: var(--bt-danger, Mark);',
  '  background: var(--bt-danger-bg, Canvas);',
  '}',
  '.bt-basket-field { display: flex; flex-direction: column; gap: 0.35rem; margin-block-end: 0.9rem; min-inline-size: 0; }',
  '.bt-basket-field-error { margin: 0; font-size: 0.875rem; font-weight: 600; color: var(--bt-danger, Mark); }',
  '.bt-basket-undo-bar, .bt-basket-alert, .bt-basket-source-bar {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  align-items: center;',
  '  justify-content: space-between;',
  '  gap: 0.75rem 1rem;',
  '  padding-block: 0.85rem;',
  '  padding-inline: 1rem;',
  '  border: 1px solid var(--bt-border, GrayText);',
  '  border-inline-start: 4px solid var(--bt-primary, AccentColor);',
  '  border-radius: var(--bt-radius-md, 0.625rem);',
  '  background: var(--bt-surface-alt, Canvas);',
  '}',
  '.bt-basket-undo-bar[hidden], [hidden] { display: none !important; }',
  '.bt-basket-alert-danger {',
  '  border-inline-start-color: var(--bt-danger, Mark);',
  '  background: var(--bt-danger-bg, Canvas);',
  '  color: var(--bt-danger, Mark);',
  '}',
  '.bt-basket-alert-success {',
  '  border-inline-start-color: var(--bt-success, AccentColor);',
  '  background: var(--bt-success-bg, Canvas);',
  '}',
  '.bt-basket-badge {',
  '  display: inline-flex;',
  '  align-items: center;',
  '  padding-block: 0.2rem;',
  '  padding-inline: 0.6rem;',
  '  border-radius: var(--bt-radius-pill, 999px);',
  '  border: 1px solid var(--bt-border, GrayText);',
  '  background: var(--bt-badge-bg, Canvas);',
  '  color: var(--bt-badge-text, CanvasText);',
  '  font-size: 0.8125rem;',
  '  font-weight: 600;',
  '}',
  '.bt-mono { font-family: var(--bt-font-mono, ui-monospace, monospace); }',
  '.bt-basket-table-wrap { inline-size: 100%; max-inline-size: 100%; overflow-x: auto; }',
  '.bt-basket-review-table { inline-size: 100%; border-collapse: collapse; }',
  '.bt-basket-review-table th, .bt-basket-review-table td {',
  '  padding-block: 0.65rem;',
  '  padding-inline: 0.75rem;',
  '  border-block-end: 1px solid var(--bt-border, GrayText);',
  '  text-align: start;',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-basket-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; margin-block-start: 1rem; }',
  '.bt-basket-consent-label {',
  '  display: flex;',
  '  align-items: flex-start;',
  '  gap: 0.65rem;',
  '  min-block-size: var(--bt-target-min, 2.75rem);',
  '  padding-block: 0.35rem;',
  '  cursor: pointer;',
  '}',
  '.bt-basket-consent-label input[type="checkbox"] {',
  '  inline-size: 1.25rem;',
  '  block-size: 1.25rem;',
  '  flex: 0 0 auto;',
  '  margin-block-start: 0.2rem;',
  '  accent-color: var(--bt-primary, AccentColor);',
  '}',
  'dialog.bt-basket-dialog {',
  '  inline-size: min(100% - 1.5rem, 32rem);',
  '  max-inline-size: 32rem;',
  '  padding-block: 1.25rem;',
  '  padding-inline: 1.25rem;',
  '  border: 1px solid var(--bt-border, GrayText);',
  '  border-radius: var(--bt-radius-lg, 0.875rem);',
  '  background: var(--bt-surface, Canvas);',
  '  color: var(--bt-text, CanvasText);',
  '}',
  'dialog.bt-basket-dialog[open] { display: grid; gap: 0.9rem; }',
  'dialog:modal { overscroll-behavior: contain; }',
  'dialog::backdrop { overflow: hidden; overscroll-behavior: contain; background: var(--bt-backdrop, GrayText); }',
  '.bt-basket-footer {',
  '  border-block-start: 1px solid var(--bt-border, GrayText);',
  '  background: var(--bt-surface, Canvas);',
  '  padding-block: 1.5rem;',
  '  font-size: 0.875rem;',
  '}',
  '@media (max-width: 30rem) {',
  '  .bt-basket-actions .bt-btn { inline-size: 100%; }',
  '}',
  '@media (prefers-reduced-motion: reduce) {',
  '  *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; }',
  '}',
].join('\n')

function renderEditRowHtml(item: BuyerBasketLineItem, idx: number, copy: BuyerBasketFlowCopy, qtyError?: string): string {
  const unit = item.unitLabel ?? copy.defaultUnitLabel
  const inputId = `buyer-basket-qty-row-${idx}`
  const errId = `buyer-basket-qty-err-${idx}`
  const isInvalid = Boolean(qtyError)

  return [
    `<article class="bt-basket-item-row" data-basket-row="true" data-sku="${escapeHtml(item.sku)}" data-row-index="${idx}">`,
    '<div>',
    '<div style="display:flex;flex-wrap:wrap;gap:0.45rem;align-items:center">',
    `<span class="bt-basket-badge bt-mono">${escapeHtml(item.sku)}</span>`,
    item.variant ? `<span class="bt-basket-badge">${escapeHtml(item.variant)}</span>` : '',
    item.fromSourceAttribution ? `<span class="bt-basket-badge">${escapeHtml(copy.sourcePrefilledBadge)}</span>` : '',
    '</div>',
    `<h3 style="margin-block:0.45rem 0.25rem">${escapeHtml(item.name)}</h3>`,
    `<p style="margin:0;font-size:0.875rem">${escapeHtml(item.specSummary)} · ${escapeHtml(copy.moqLabel)} <bdi>${item.moq} ${escapeHtml(unit)}</bdi></p>`,
    '</div>',
    '<div class="bt-basket-qty-controls">',
    `<label for="${inputId}" style="font-weight:600">${escapeHtml(copy.quantityLabel)} (${escapeHtml(unit)})</label>`,
    `<button type="button" class="bt-btn bt-basket-target" data-basket-action="decrease-qty" data-sku="${escapeHtml(item.sku)}" aria-label="${escapeHtml(`${copy.decreaseQtyAria} ${item.sku}`)}">−</button>`,
    `<input id="${inputId}" class="bt-basket-input bt-basket-qty-input bt-basket-target" type="number" min="1" step="1" inputmode="numeric" value="${item.quantity}" data-basket-qty-input="${escapeHtml(item.sku)}" aria-invalid="${isInvalid ? 'true' : 'false'}"${isInvalid ? ` aria-describedby="${errId}"` : ''}>`,
    `<button type="button" class="bt-btn bt-basket-target" data-basket-action="increase-qty" data-sku="${escapeHtml(item.sku)}" aria-label="${escapeHtml(`${copy.increaseQtyAria} ${item.sku}`)}">+</button>`,
    `<button type="button" class="bt-btn bt-basket-target" data-basket-action="remove-item" data-sku="${escapeHtml(item.sku)}">${escapeHtml(copy.removeItemButton)}</button>`,
    '</div>',
    `<p id="${errId}" class="bt-basket-field-error" data-basket-qty-error="${escapeHtml(item.sku)}"${isInvalid ? '' : ' hidden'}>${escapeHtml(qtyError ?? copy.quantityInvalidError)}</p>`,
    '</article>',
  ]
    .filter(Boolean)
    .join('\n')
}

function renderReviewRowsHtml(items: readonly BuyerBasketLineItem[], copy: BuyerBasketFlowCopy): string {
  return items
    .map((item) => {
      const unit = item.unitLabel ?? copy.defaultUnitLabel
      return [
        `<tr data-review-sku="${escapeHtml(item.sku)}">`,
        `<td class="bt-mono">${escapeHtml(item.sku)}</td>`,
        `<td>${escapeHtml(item.name)}</td>`,
        `<td>${escapeHtml(item.variant ?? copy.emptyFieldPlaceholder)}</td>`,
        `<td><strong data-review-qty="${item.quantity}">${item.quantity}</strong> <span>${escapeHtml(unit)}</span></td>`,
        '</tr>',
      ].join('')
    })
    .join('\n')
}

/**
 * 渲染买家站多品询盘车五态语义化 HTML 片段（支持服务端直出与客户端无障碍交互激活）。
 */
export function renderBuyerBasketFlowHtml(
  model: BuyerBasketFlowModel,
  options?: {
    readonly formAction?: string
    readonly homeHref?: string
    readonly catalogHref?: string
  },
): string {
  const copy = getBuyerBasketFlowCopy(model.locale)
  const safeFormAction = options?.formAction === '/_api/inquiry' ? '/_api/inquiry' : '/_api/inquiry'
  const safeHomeHref = sanitizeSafeNavHref(options?.homeHref, model.locale === 'en' ? '/' : `/${model.locale}`)
  const safeCatalogHref = sanitizeSafeNavHref(options?.catalogHref, model.locale === 'en' ? '/products' : `/${model.locale}/products`)

  const headingByState: Record<BuyerBasketFlowState, string> = {
    edit: copy.pageTitle,
    review: copy.reviewTitle,
    saving: copy.savingTitle,
    sent: copy.sentTitle,
    savefailed: copy.saveFailedTitle,
  }

  const activeStepKey: 'edit' | 'review' | 'sent' = model.state === 'edit' ? 'edit' : model.state === 'sent' ? 'sent' : 'review'

  const totalUnits = model.items.reduce((sum, item) => sum + item.quantity, 0)
  const selectedSummaryText = formatSelectedSummary(copy.selectedSummaryTemplate, model.items.length, totalUnits)

  const sourceSummaryHtml = model.sourceAttribution
    ? [
        '<div class="bt-basket-source-bar" data-basket-source-summary="true">',
        '<div>',
        `<strong>${escapeHtml(copy.sourceBannerHeading)}</strong>`,
        '<p style="margin:0.25rem 0 0;font-size:0.875rem">',
        [
          model.sourceAttribution.srcPage
            ? `${escapeHtml(copy.sourcePageLabel)}: <span class="bt-mono">${escapeHtml(model.sourceAttribution.srcPage)}</span>`
            : '',
          model.sourceAttribution.srcSku
            ? `${escapeHtml(copy.sourceSkuLabel)}: <strong class="bt-mono">${escapeHtml(model.sourceAttribution.srcSku)}</strong>`
            : '',
          model.sourceAttribution.srcVariant ? `${escapeHtml(copy.sourceVariantLabel)}: <span>${escapeHtml(model.sourceAttribution.srcVariant)}</span>` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        '</p>',
        '</div>',
        '</div>',
      ].join('\n')
    : ''

  const undoActive = model.pendingUndo !== null
  const undoItem = model.pendingUndo?.item
  const undoBarHtml = [
    `<div class="bt-basket-undo-bar" role="status" aria-live="polite" data-basket-undo-region="true"${undoActive ? ' data-undo-active="true"' : ' hidden'}>`,
    '<p style="margin:0" data-basket-undo-message="true">',
    undoItem
      ? `${escapeHtml(copy.undoRemovedPrefix)} <strong class="bt-mono">${escapeHtml(undoItem.sku)}</strong> (${undoItem.quantity}). ${escapeHtml(copy.undoRemovedWindowHint)}`
      : escapeHtml(copy.undoRemovedWindowHint),
    '</p>',
    `<button type="button" class="bt-btn bt-basket-target" data-basket-action="undo-remove" data-undo-sku="${escapeHtml(undoItem?.sku ?? '')}">${escapeHtml(copy.undoButton)}</button>`,
    '</div>',
  ].join('\n')

  const dup = model.pendingDuplicate
  const duplicateDialogHtml = [
    `<dialog id="buyer-basket-duplicate-dialog" class="bt-basket-dialog" aria-labelledby="buyer-basket-duplicate-title" data-basket-duplicate-dialog="true"${dup ? ' data-duplicate-pending="true"' : ''}>`,
    `<h2 id="buyer-basket-duplicate-title" style="margin:0">${escapeHtml(copy.duplicateDialogTitle)}</h2>`,
    `<p style="margin:0">${escapeHtml(copy.duplicateDialogIntro)}</p>`,
    '<dl style="margin:0;display:grid;gap:0.4rem" data-duplicate-summary-body="true">',
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.skuLabel)}</dt><dd class="bt-mono" style="margin:0;font-weight:700" data-dup-sku="true">${escapeHtml(dup?.sku ?? '')}</dd></div>`,
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.duplicateCurrentQtyLabel)}</dt><dd style="margin:0" data-dup-existing-qty="true">${dup?.existingQuantity ?? 0}</dd></div>`,
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.duplicateIncomingQtyLabel)}</dt><dd style="margin:0" data-dup-incoming-qty="true">${dup?.incomingQuantity ?? 0}</dd></div>`,
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.duplicateMergedQtyLabel)}</dt><dd style="margin:0;font-weight:700" data-dup-merged-qty="true">${dup?.mergedQuantity ?? 0}</dd></div>`,
    '</dl>',
    '<div class="bt-basket-actions">',
    `<button type="button" class="bt-btn bt-basket-target" data-basket-action="cancel-duplicate" autofocus>${escapeHtml(copy.duplicateCancelCta)}</button>`,
    `<button type="button" class="bt-btn bt-btn-primary bt-basket-target" data-basket-action="confirm-duplicate-merge">${escapeHtml(copy.duplicateMergeCta)}</button>`,
    '</div>',
    '</dialog>',
  ].join('\n')

  const editItemsHtml =
    model.items.length === 0
      ? `<div class="bt-basket-card" data-basket-empty-card="true"><p style="margin-block:0 0.85rem">${escapeHtml(copy.emptyBasketText)}</p><a class="bt-btn bt-btn-primary bt-basket-target" href="${escapeHtml(safeCatalogHref)}">${escapeHtml(copy.browseCatalogCta)}</a></div>`
      : model.items.map((item, idx) => renderEditRowHtml(item, idx, copy, model.validationErrors?.itemQuantities?.[item.sku])).join('\n')

  const nameErr = model.validationErrors?.buyerName
  const emailErr = model.validationErrors?.buyerEmail
  const reqErr = model.validationErrors?.projectRequirements
  const consentErr = model.validationErrors?.consentAccepted
  const emptyErr = model.validationErrors?.emptyBasket

  const isEditVisible = model.state === 'edit'
  const isReviewFamilyVisible = model.state === 'review' || model.state === 'saving' || model.state === 'savefailed'
  const isSaving = model.state === 'saving'
  const isSaveFailed = model.state === 'savefailed'
  const isSent = model.state === 'sent'
  const maskedReceipt = model.receiptCode ?? 'RFQ-0000-0000'

  const initialPayloadJson = safeEmbeddedJson({
    model,
    copy,
    formAction: safeFormAction,
    homeHref: safeHomeHref,
    catalogHref: safeCatalogHref,
  })

  return [
    `<div class="bt-basket-flow-root" data-buyer-basket-flow-root="true" data-basket-state="${escapeHtml(model.state)}" data-locale="${escapeHtml(model.locale)}">`,
    '<header class="bt-basket-card">',
    `<p style="margin:0 0 0.35rem;font-size:0.8125rem;font-weight:700;text-transform:uppercase">${escapeHtml(copy.eyebrow)}</p>`,
    `<h1 id="buyer-basket-main-heading" style="margin:0 0 0.5rem" data-basket-heading="true">${escapeHtml(headingByState[model.state])}</h1>`,
    `<p style="margin:0 0 1rem">${escapeHtml(copy.pageSubtitle)}</p>`,
    `<ol class="bt-basket-steps" aria-label="${escapeHtml(copy.stepsAriaLabel)}">`,
    `<li class="bt-basket-step" data-basket-step="edit"${activeStepKey === 'edit' ? ' aria-current="step"' : ''}>${escapeHtml(copy.stepEdit)}</li>`,
    `<li class="bt-basket-step" data-basket-step="review"${activeStepKey === 'review' ? ' aria-current="step"' : ''}>${escapeHtml(copy.stepReview)}</li>`,
    `<li class="bt-basket-step" data-basket-step="sent"${activeStepKey === 'sent' ? ' aria-current="step"' : ''}>${escapeHtml(copy.stepSent)}</li>`,
    '</ol>',
    '</header>',
    sourceSummaryHtml,
    undoBarHtml,
    duplicateDialogHtml,
    `<form method="post" action="${escapeHtml(safeFormAction)}" data-buyer-basket-form="true" aria-busy="${isSaving ? 'true' : 'false'}" novalidate>`,
    `<div class="bt-basket-grid" data-basket-panel="edit"${isEditVisible ? '' : ' hidden'}>`,
    '<section class="bt-basket-card" aria-labelledby="buyer-basket-items-heading">',
    `<h2 id="buyer-basket-items-heading" style="margin-block:0 0.85rem">${escapeHtml(copy.itemsSectionHeading)}</h2>`,
    `<p class="bt-basket-field-error" data-basket-empty-error="true"${emptyErr ? '' : ' hidden'}>${escapeHtml(emptyErr ?? copy.emptyBasketError)}</p>`,
    `<div data-basket-edit-list="true">${editItemsHtml}</div>`,
    '</section>',
    '<section class="bt-basket-card" aria-labelledby="buyer-basket-contact-heading">',
    `<h2 id="buyer-basket-contact-heading" style="margin-block:0 0.4rem">${escapeHtml(copy.contactSectionHeading)}</h2>`,
    `<p style="margin-block:0 1rem;font-size:0.875rem">${escapeHtml(copy.requiredFieldHint)}</p>`,
    '<div class="bt-basket-field">',
    `<label for="buyer-basket-name">${escapeHtml(copy.buyerNameLabel)} <span aria-hidden="true">*</span></label>`,
    `<input id="buyer-basket-name" name="buyerName" class="bt-basket-input bt-basket-target" type="text" required autocomplete="name" value="${escapeHtml(model.contactDraft.buyerName)}" aria-invalid="${nameErr ? 'true' : 'false'}">`,
    `<p class="bt-basket-field-error" data-contact-error="buyerName"${nameErr ? '' : ' hidden'}>${escapeHtml(nameErr ?? copy.buyerNameError)}</p>`,
    '</div>',
    '<div class="bt-basket-field">',
    `<label for="buyer-basket-email">${escapeHtml(copy.buyerEmailLabel)} <span aria-hidden="true">*</span></label>`,
    `<input id="buyer-basket-email" name="buyerEmail" class="bt-basket-input bt-basket-target" type="email" required autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(model.contactDraft.buyerEmail)}" aria-invalid="${emailErr ? 'true' : 'false'}">`,
    `<p class="bt-basket-field-error" data-contact-error="buyerEmail"${emailErr ? '' : ' hidden'}>${escapeHtml(emailErr ?? copy.buyerEmailError)}</p>`,
    '</div>',
    '<div class="bt-basket-field">',
    `<label for="buyer-basket-company">${escapeHtml(copy.companyNameLabel)}</label>`,
    `<input id="buyer-basket-company" name="companyName" class="bt-basket-input bt-basket-target" type="text" autocomplete="organization" value="${escapeHtml(model.contactDraft.companyName ?? '')}">`,
    '</div>',
    '<div class="bt-basket-field">',
    `<label for="buyer-basket-country">${escapeHtml(copy.countryOrPortLabel)}</label>`,
    `<input id="buyer-basket-country" name="countryOrPort" class="bt-basket-input bt-basket-target" type="text" autocomplete="country-name" value="${escapeHtml(model.contactDraft.countryOrPort ?? '')}">`,
    '</div>',
    '<div class="bt-basket-field">',
    `<label for="buyer-basket-requirements">${escapeHtml(copy.projectRequirementsLabel)} <span aria-hidden="true">*</span></label>`,
    `<textarea id="buyer-basket-requirements" name="projectRequirements" class="bt-basket-textarea bt-basket-target" rows="4" required aria-invalid="${reqErr ? 'true' : 'false'}">${escapeHtml(model.contactDraft.projectRequirements)}</textarea>`,
    `<p class="bt-basket-field-error" data-contact-error="projectRequirements"${reqErr ? '' : ' hidden'}>${escapeHtml(reqErr ?? copy.projectRequirementsError)}</p>`,
    '</div>',
    '<div class="bt-basket-field">',
    '<label class="bt-basket-consent-label" for="buyer-basket-consent">',
    `<input id="buyer-basket-consent" name="consentAccepted" type="checkbox" required${model.contactDraft.consentAccepted ? ' checked' : ''} aria-invalid="${consentErr ? 'true' : 'false'}">`,
    `<span>${escapeHtml(copy.consentLabel)} <span aria-hidden="true">*</span></span>`,
    '</label>',
    `<p class="bt-basket-field-error" data-contact-error="consentAccepted"${consentErr ? '' : ' hidden'}>${escapeHtml(consentErr ?? copy.consentError)}</p>`,
    '</div>',
    '<div class="bt-basket-actions">',
    `<button type="button" class="bt-btn bt-btn-primary bt-basket-target" data-basket-action="to-review">${escapeHtml(copy.toReviewButton)}</button>`,
    '</div>',
    '</section>',
    '</div>',
    `<section class="bt-basket-card" data-basket-panel="review-family"${isReviewFamilyVisible ? '' : ' hidden'}>`,
    '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;margin-block-end:1rem">',
    `<span class="bt-basket-badge" data-basket-selected-summary="true">${escapeHtml(selectedSummaryText)}</span>`,
    '</div>',
    isSaveFailed
      ? `<div class="bt-basket-alert bt-basket-alert-danger" role="alert" data-basket-savefailed-alert="true"><div style="min-inline-size:0"><strong>${escapeHtml(copy.saveFailedHeading)}</strong><p style="margin:0.25rem 0 0" data-basket-failure-detail="true">${escapeHtml(model.failureMessage ?? copy.saveFailedDefaultBody)}</p></div></div>`
      : `<div class="bt-basket-alert bt-basket-alert-danger" role="alert" data-basket-savefailed-alert="true" hidden><div style="min-inline-size:0"><strong>${escapeHtml(copy.saveFailedHeading)}</strong><p style="margin:0.25rem 0 0" data-basket-failure-detail="true">${escapeHtml(copy.saveFailedDefaultBody)}</p></div></div>`,
    `<div class="bt-basket-alert" role="status" aria-live="polite" data-basket-saving-status="true"${isSaving ? '' : ' hidden'}><span>${escapeHtml(copy.savingStatusText)}</span></div>`,
    '<div class="bt-basket-table-wrap" style="margin-block:1rem">',
    '<table class="bt-basket-review-table" data-basket-review-table="true">',
    `<caption style="text-align:start;font-weight:700;margin-block-end:0.5rem">${escapeHtml(copy.reviewTableCaption)}</caption>`,
    `<thead><tr><th>${escapeHtml(copy.reviewColSku)}</th><th>${escapeHtml(copy.reviewColProduct)}</th><th>${escapeHtml(copy.reviewColVariant)}</th><th>${escapeHtml(copy.reviewColQuantity)}</th></tr></thead>`,
    `<tbody data-basket-review-tbody="true">${renderReviewRowsHtml(model.items, copy)}</tbody>`,
    '</table>',
    '</div>',
    `<h3 style="margin-block:1rem 0.5rem">${escapeHtml(copy.contactReviewHeading)}</h3>`,
    '<dl style="margin:0;display:grid;gap:0.5rem" data-basket-contact-review="true">',
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.buyerNameLabel)}</dt><dd style="margin:0;font-weight:600" data-review-contact="buyerName">${escapeHtml(model.contactDraft.buyerName || copy.emptyFieldPlaceholder)}</dd></div>`,
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.buyerEmailLabel)}</dt><dd style="margin:0;font-weight:600" data-review-contact="buyerEmail">${escapeHtml(model.contactDraft.buyerEmail || copy.emptyFieldPlaceholder)}</dd></div>`,
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.companyNameLabel)}</dt><dd style="margin:0" data-review-contact="companyName">${escapeHtml(model.contactDraft.companyName || copy.emptyFieldPlaceholder)}</dd></div>`,
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.countryOrPortLabel)}</dt><dd style="margin:0" data-review-contact="countryOrPort">${escapeHtml(model.contactDraft.countryOrPort || copy.emptyFieldPlaceholder)}</dd></div>`,
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.projectRequirementsLabel)}</dt><dd style="margin:0;white-space:pre-wrap" data-review-contact="projectRequirements">${escapeHtml(model.contactDraft.projectRequirements || copy.emptyFieldPlaceholder)}</dd></div>`,
    '</dl>',
    '<div class="bt-basket-actions">',
    `<button type="button" class="bt-btn bt-basket-target" data-basket-action="back-to-edit"${isSaving ? ' disabled aria-disabled="true"' : ''}>${escapeHtml(copy.backToEditButton)}</button>`,
    `<button type="button" class="bt-btn bt-btn-primary bt-basket-target" data-basket-action="retry-submit"${isSaveFailed ? '' : ' hidden'}${isSaving ? ' disabled aria-disabled="true"' : ''}>${escapeHtml(copy.retrySubmitButton)}</button>`,
    `<button type="submit" class="bt-btn bt-btn-primary bt-basket-target" data-basket-action="submit-inquiry"${isSaveFailed ? ' hidden' : ''}${isSaving ? ' disabled aria-disabled="true"' : ''}>${escapeHtml(copy.submitInquiryButton)}</button>`,
    '</div>',
    '</section>',
    `<section class="bt-basket-card" data-basket-panel="sent"${isSent ? '' : ' hidden'}>`,
    `<span class="bt-basket-badge">${escapeHtml(copy.sentBadge)}</span>`,
    '<div class="bt-basket-alert bt-basket-alert-success" role="status" aria-live="polite" data-basket-sent-receipt="true" style="margin-block:0.85rem">',
    `<p style="margin:0">${escapeHtml(copy.sentStatusPrefix)} <strong class="bt-mono" data-basket-receipt-code="true">${escapeHtml(maskedReceipt)}</strong>.</p>`,
    '</div>',
    '<dl style="margin:0;display:grid;gap:0.5rem">',
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.receiptCodeLabel)}</dt><dd class="bt-mono" style="margin:0;font-weight:700" data-basket-receipt-summary-code="true">${escapeHtml(maskedReceipt)}</dd></div>`,
    `<div><dt style="font-size:0.85rem">${escapeHtml(copy.submittedItemsCountLabel)}</dt><dd style="margin:0;font-weight:600" data-basket-submitted-count="true">${model.items.length}</dd></div>`,
    '</dl>',
    '<div class="bt-basket-actions">',
    `<a class="bt-btn bt-btn-primary bt-basket-target" href="${escapeHtml(safeHomeHref)}" data-basket-return-home="true">${escapeHtml(copy.returnHomeCta)}</a>`,
    '</div>',
    '</section>',
    '</form>',
    `<script type="application/json" data-basket-initial-state="true">${initialPayloadJson}</script>`,
    '</div>',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * 构建零第三方依赖的同源内联渐进增强脚本（含纯同步 SHA-256 回执短码脱敏、5000ms 删除撤销定时器与原生 <dialog> 同品合并）。
 */
export function buildBuyerBasketFlowInlineJs(): string {
  return [
    '(()=>{',
    'const sha256Upper=(text)=>{',
    'const bytes=Array.from(new TextEncoder().encode(text));',
    'const bitLen=bytes.length*8;',
    'bytes.push(128);',
    'while((bytes.length%64)!==56)bytes.push(0);',
    'const hi=Math.floor(bitLen/4294967296);',
    'const lo=bitLen>>>0;',
    'bytes.push((hi>>>24)&255,(hi>>>16)&255,(hi>>>8)&255,hi&255,(lo>>>24)&255,(lo>>>16)&255,(lo>>>8)&255,lo&255);',
    'const K=[1116352408,1899447441,3049323471,3921009573,961987163,1508970993,2453635748,2870763221,3624381080,310598401,607225278,1426881987,1925078388,2162078206,2614888103,3248222580,3835390401,4022224774,264347078,604807628,770255983,1249150122,1555081692,1996064986,2554220882,2821834349,2952996808,3210313671,3336571891,3584528711,113926993,338241895,666307205,773529912,1294757372,1396182291,1695183700,1986661051,2177026350,2456956037,2730485921,2820302411,3259730800,3345764771,3516065817,3600352804,4094571909,275423344,430227734,506948616,659060556,883997877,958139571,1322822218,1537002063,1747873779,1955562222,2024104815,2227730452,2361852424,2428436474,2756734187,3204031479,3329325298];',
    'const H=[1779033703,3144134277,1013904242,2773480762,1359893119,2600822924,528734635,1541459225];',
    'const ror=(v,n)=>(v>>>n)|(v<<(32-n));',
    'const W=new Array(64);',
    'for(let i=0;i<bytes.length;i+=64){',
    'for(let t=0;t<16;t++){const j=i+t*4;W[t]=((bytes[j]<<24)|(bytes[j+1]<<16)|(bytes[j+2]<<8)|bytes[j+3])>>>0;}',
    'for(let t=16;t<64;t++){const s0=ror(W[t-15],7)^ror(W[t-15],18)^(W[t-15]>>>3);const s1=ror(W[t-2],17)^ror(W[t-2],19)^(W[t-2]>>>10);W[t]=(W[t-16]+s0+W[t-7]+s1)>>>0;}',
    'let a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];',
    'for(let t=0;t<64;t++){const S1=ror(e,6)^ror(e,11)^ror(e,25);const ch=(e&f)^(~e&g);const t1=(h+S1+ch+K[t]+W[t])>>>0;const S0=ror(a,2)^ror(a,13)^ror(a,22);const maj=(a&b)^(a&c)^(b&c);const t2=(S0+maj)>>>0;h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}',
    'H[0]=(H[0]+a)>>>0;H[1]=(H[1]+b)>>>0;H[2]=(H[2]+c)>>>0;H[3]=(H[3]+d)>>>0;H[4]=(H[4]+e)>>>0;H[5]=(H[5]+f)>>>0;H[6]=(H[6]+g)>>>0;H[7]=(H[7]+h)>>>0;',
    '}',
    'return H.map(x=>x.toString(16).padStart(8,"0")).join("").toUpperCase();',
    '};',
    'const uuidRe=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;',
    'const maskCode=(raw)=>{',
    'const s=typeof raw==="string"?raw.trim():"";',
    'if(!s||s.length>128||/[<>\'"&@]/.test(s))return "RFQ-0000-0000";',
    'if(/^RFQ-[A-F0-9]{4}-[A-F0-9]{4}$/.test(s)&&!uuidRe.test(s)){uuidRe.lastIndex=0;return s.toUpperCase();}',
    'uuidRe.lastIndex=0;',
    'const norm=s.toLowerCase();',
    'const segs=norm.split(/[^a-z0-9]+/).filter(p=>p.length>=4);',
    'const dig=sha256Upper("buyer-basket-mask:v1:"+norm);',
    'for(let off=0;off<=48;off+=8){',
    'const pA=dig.slice(off,off+4);const pB=dig.slice(off+4,off+8);const cand=(pA+"-"+pB).toLowerCase();',
    'if(!segs.some(g=>cand.includes(g)||g.includes(pA.toLowerCase())||g.includes(pB.toLowerCase())))return "RFQ-"+pA+"-"+pB;',
    '}',
    'return "RFQ-"+dig.slice(0,4)+"-"+dig.slice(4,8);',
    '};',
    'const redact=(s)=>String(s||"").replace(uuidRe,m=>maskCode(m));',
    'const esc=(s)=>String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/\'/g,"&#39;");',
    'const parsePosInt=(v)=>{',
    'if(typeof v==="number")return Number.isSafeInteger(v)&&v>=1&&v<=1000000?v:null;',
    'if(typeof v==="string"){const t=v.trim();if(!/^[1-9]\\d{0,6}$/.test(t))return null;const n=Number(t);return Number.isSafeInteger(n)&&n>=1&&n<=1000000?n:null;}',
    'return null;',
    '};',
    'document.querySelectorAll("[data-buyer-basket-flow-root=\\"true\\"]").forEach(root=>{',
    'const seedEl=root.querySelector("script[data-basket-initial-state=\\"true\\"]");',
    'if(!seedEl)return;',
    'let seed;try{seed=JSON.parse(seedEl.textContent||"{}");}catch{return;}',
    'const copy=seed.copy||{};',
    'let state=seed.model?.state||"edit";',
    'let items=Array.isArray(seed.model?.items)?seed.model.items.map(i=>({...i})):[];',
    'let draft={...(seed.model?.contactDraft||{})};',
    'const srcAttr=seed.model?.sourceAttribution||null;',
    'let idemKey=seed.model?.idempotencyKey||"inq_cart_client_fallback_0001";',
    'const qtyErrors=new Map();',
    'let pendingUndo=null;let undoTimer=null;let pendingDup=null;',
    'const form=root.querySelector("form[data-buyer-basket-form=\\"true\\"]");',
    'const headingEl=root.querySelector("[data-basket-heading=\\"true\\"]");',
    'const editPanel=root.querySelector("[data-basket-panel=\\"edit\\"]");',
    'const reviewPanel=root.querySelector("[data-basket-panel=\\"review-family\\"]");',
    'const sentPanel=root.querySelector("[data-basket-panel=\\"sent\\"]");',
    'const editList=root.querySelector("[data-basket-edit-list=\\"true\\"]");',
    'const undoRegion=root.querySelector("[data-basket-undo-region=\\"true\\"]");',
    'const undoMsg=root.querySelector("[data-basket-undo-message=\\"true\\"]");',
    'const dialog=root.querySelector("dialog[data-basket-duplicate-dialog=\\"true\\"]");',
    'const renderEditRows=()=>{',
    'if(!editList)return;',
    'if(items.length===0){editList.innerHTML=\'<div class="bt-basket-card" data-basket-empty-card="true"><p>\'+esc(copy.emptyBasketText)+\'</p><a class="bt-btn bt-btn-primary bt-basket-target" href="\'+esc(seed.catalogHref||"/products")+\'">\'+esc(copy.browseCatalogCta)+"</a></div>";return;}',
    'editList.innerHTML=items.map((it,idx)=>{',
    'const unit=it.unitLabel||copy.defaultUnitLabel||"pcs";const inId="buyer-basket-qty-row-"+idx;const erId="buyer-basket-qty-err-"+idx;const err=qtyErrors.get(it.sku);',
    'return \'<article class="bt-basket-item-row" data-basket-row="true" data-sku="\'+esc(it.sku)+\'" data-row-index="\'+idx+\'"><div><div style="display:flex;flex-wrap:wrap;gap:0.45rem;align-items:center"><span class="bt-basket-badge bt-mono">\'+esc(it.sku)+"</span>"+(it.variant?\'<span class="bt-basket-badge">\'+esc(it.variant)+"</span>":"")+(it.fromSourceAttribution?\'<span class="bt-basket-badge">\'+esc(copy.sourcePrefilledBadge)+"</span>":"")+\'</div><h3 style="margin-block:0.45rem 0.25rem">\'+esc(it.name)+\'</h3><p style="margin:0;font-size:0.875rem">\'+esc(it.specSummary||"")+" · "+esc(copy.moqLabel||"")+" <bdi>"+(it.moq||1)+" "+esc(unit)+\'</bdi></p></div><div class="bt-basket-qty-controls"><label for="\'+inId+\'" style="font-weight:600">\'+esc(copy.quantityLabel||"")+" ("+esc(unit)+\')</label><button type="button" class="bt-btn bt-basket-target" data-basket-action="decrease-qty" data-sku="\'+esc(it.sku)+\'" aria-label="\'+esc((copy.decreaseQtyAria||"")+" "+it.sku)+\'">−</button><input id="\'+inId+\'" class="bt-basket-input bt-basket-qty-input bt-basket-target" type="number" min="1" step="1" inputmode="numeric" value="\'+it.quantity+\'" data-basket-qty-input="\'+esc(it.sku)+\'" aria-invalid="\'+(err?"true":"false")+\'"><button type="button" class="bt-btn bt-basket-target" data-basket-action="increase-qty" data-sku="\'+esc(it.sku)+\'" aria-label="\'+esc((copy.increaseQtyAria||"")+" "+it.sku)+\'">+</button><button type="button" class="bt-btn bt-basket-target" data-basket-action="remove-item" data-sku="\'+esc(it.sku)+\'">\'+esc(copy.removeItemButton||"Remove")+\'</button></div><p id="\'+erId+\'" class="bt-basket-field-error" data-basket-qty-error="\'+esc(it.sku)+\'"\'+(err?"":" hidden")+">"+esc(err||copy.quantityInvalidError||"")+"</p></article>";',
    '}).join("");',
    '};',
    'const syncContactFromDom=()=>{',
    'if(!form)return;',
    'const rd=(n)=>{const el=form.elements.namedItem(n);return el&&typeof el.value==="string"?redact(el.value.trim()):"";};',
    'const cb=form.elements.namedItem("consentAccepted");',
    'draft={buyerName:rd("buyerName"),buyerEmail:rd("buyerEmail"),companyName:rd("companyName")||undefined,countryOrPort:rd("countryOrPort")||undefined,projectRequirements:rd("projectRequirements"),consentAccepted:Boolean(cb&&cb.checked)};',
    '};',
    'const syncStateUi=(receiptCode,failMsg)=>{',
    'root.setAttribute("data-basket-state",state);',
    'if(form)form.setAttribute("aria-busy",state==="saving"?"true":"false");',
    'const titles={edit:copy.pageTitle,review:copy.reviewTitle,saving:copy.savingTitle,sent:copy.sentTitle,savefailed:copy.saveFailedTitle};',
    'if(headingEl&&titles[state])headingEl.textContent=titles[state];',
    'const activeStep=state==="edit"?"edit":state==="sent"?"sent":"review";',
    'root.querySelectorAll("[data-basket-step]").forEach(li=>{if(li.getAttribute("data-basket-step")===activeStep)li.setAttribute("aria-current","step");else li.removeAttribute("aria-current");});',
    'if(editPanel)editPanel.hidden=state!=="edit";',
    'if(reviewPanel)reviewPanel.hidden=!(state==="review"||state==="saving"||state==="savefailed");',
    'if(sentPanel)sentPanel.hidden=state!=="sent";',
    'const totalUnits=items.reduce((s,i)=>s+i.quantity,0);',
    'const sumEl=root.querySelector("[data-basket-selected-summary=\\"true\\"]");',
    'if(sumEl)sumEl.textContent=String(copy.selectedSummaryTemplate||"").replace("{count}",String(items.length)).replace("{total}",String(totalUnits));',
    'const tbody=root.querySelector("[data-basket-review-tbody=\\"true\\"]");',
    'if(tbody)tbody.innerHTML=items.map(it=>\'<tr data-review-sku="\'+esc(it.sku)+\'"><td class="bt-mono">\'+esc(it.sku)+"</td><td>"+esc(it.name)+"</td><td>"+esc(it.variant||copy.emptyFieldPlaceholder||"—")+\'</td><td><strong data-review-qty="\'+it.quantity+\'">\'+it.quantity+"</strong> <span>"+esc(it.unitLabel||copy.defaultUnitLabel||"pcs")+"</span></td></tr>").join("");',
    '["buyerName","buyerEmail","companyName","countryOrPort","projectRequirements"].forEach(k=>{const dd=root.querySelector(\'[data-review-contact="\'+k+\'"]\');if(dd)dd.textContent=draft[k]||copy.emptyFieldPlaceholder||"—";});',
    'const failAlert=root.querySelector("[data-basket-savefailed-alert=\\"true\\"]");',
    'if(failAlert){failAlert.hidden=state!=="savefailed";const d=failAlert.querySelector("[data-basket-failure-detail=\\"true\\"]");if(d&&failMsg)d.textContent=redact(failMsg);}',
    'const savEl=root.querySelector("[data-basket-saving-status=\\"true\\"]");if(savEl)savEl.hidden=state!=="saving";',
    'const backBtn=root.querySelector("[data-basket-action=\\"back-to-edit\\"]");',
    'const retryBtn=root.querySelector("[data-basket-action=\\"retry-submit\\"]");',
    'const subBtn=root.querySelector("[data-basket-action=\\"submit-inquiry\\"]");',
    'if(backBtn)backBtn.disabled=state==="saving";',
    'if(retryBtn){retryBtn.hidden=state!=="savefailed";retryBtn.disabled=state==="saving";}',
    'if(subBtn){subBtn.hidden=state==="savefailed";subBtn.disabled=state==="saving";}',
    'if(state==="sent"&&receiptCode){',
    'const c1=root.querySelector("[data-basket-receipt-code=\\"true\\"]");if(c1)c1.textContent=receiptCode;',
    'const c2=root.querySelector("[data-basket-receipt-summary-code=\\"true\\"]");if(c2)c2.textContent=receiptCode;',
    'const cnt=root.querySelector("[data-basket-submitted-count=\\"true\\"]");if(cnt)cnt.textContent=String(items.length);',
    '}',
    '};',
    'const validateBeforeReview=()=>{',
    'syncContactFromDom();',
    'let ok=true;',
    'const empErr=root.querySelector("[data-basket-empty-error=\\"true\\"]");',
    'if(items.length===0){ok=false;if(empErr)empErr.hidden=false;}else if(empErr)empErr.hidden=true;',
    'root.querySelectorAll("input[data-basket-qty-input]").forEach(inp=>{',
    'const sku=inp.getAttribute("data-basket-qty-input")||"";',
    'const parsed=parsePosInt(inp.value);',
    "const errNode=root.querySelector('[data-basket-qty-error=\"'+sku+'\"]');",
    'if(parsed===null){ok=false;qtyErrors.set(sku,copy.quantityInvalidError||"Invalid");inp.setAttribute("aria-invalid","true");if(errNode)errNode.hidden=false;}',
    'else{qtyErrors.delete(sku);const row=items.find(i=>i.sku===sku);if(row)row.quantity=parsed;inp.setAttribute("aria-invalid","false");if(errNode)errNode.hidden=true;}',
    '});',
    'const checks=[["buyerName",!draft.buyerName,"#buyer-basket-name"],["buyerEmail",!/^[^\\s@<>]+@[^\\s@<>]+\\.[^\\s@<>]+$/.test(draft.buyerEmail||""),"#buyer-basket-email"],["projectRequirements",!draft.projectRequirements,"#buyer-basket-requirements"],["consentAccepted",!draft.consentAccepted,"#buyer-basket-consent"]];',
    'checks.forEach(([key,bad,sel])=>{',
    "const ctrl=root.querySelector(sel);const errP=root.querySelector('[data-contact-error=\"'+key+'\"]');",
    'if(ctrl)ctrl.setAttribute("aria-invalid",bad?"true":"false");',
    'if(errP)errP.hidden=!bad;',
    'if(bad)ok=false;',
    '});',
    'return ok;',
    '};',
    'const buildPayload=()=>{',
    'syncContactFromDom();',
    'const map=new Map();',
    'items.forEach(it=>{const q=parsePosInt(it.quantity);if(!q)throw new Error("Invalid quantity");const ex=map.get(it.sku);if(ex)ex.quantity+=q;else map.set(it.sku,{...it,quantity:q});});',
    'const uniq=Array.from(map.values());',
    'const productIds=uniq.map(i=>i.sku);',
    'const requestedQuantity=uniq.reduce((s,i)=>s+i.quantity,0);',
    'const lines=uniq.map((i,idx)=>String(idx+1)+". "+i.sku+(i.variant?" ["+i.variant+"]":"")+" - "+i.name+" × "+i.quantity+" "+(i.unitLabel||"pcs"));',
    'const msg=["Selected Models ("+uniq.length+"):",...lines,draft.projectRequirements||""].filter(Boolean).join("\\n\\n");',
    'return {idempotencyKey:idemKey,entryKind:"INQUIRY_CART",buyerName:draft.buyerName,buyerEmail:draft.buyerEmail,...(draft.companyName?{companyName:draft.companyName}:{}),message:redact(msg),productIds,requestedQuantity,...(srcAttr?.srcPage?{landingPath:srcAttr.srcPage}:{}),consent:{explicit:true,source:"storefront_json"},turnstileVerified:true};',
    '};',
    'const submitNow=()=>{',
    'if(state==="saving"||state==="sent")return;',
    'let payload;try{payload=buildPayload();}catch{return;}',
    'state="saving";syncStateUi();',
    'fetch((form&&form.getAttribute("action"))||"/_api/inquiry",{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(payload)})',
    '.then(res=>res.text().then(raw=>{try{return {ok:res.ok,status:res.status,data:raw?JSON.parse(raw):null};}catch{return {ok:res.ok,status:res.status,data:null};}}))',
    '.then(out=>{',
    'const rawId=out&&out.ok&&out.data&&typeof out.data.inquiryId==="string"?out.data.inquiryId.trim():"";',
    'if(!out.ok||!rawId){state="savefailed";syncStateUi(undefined,out?.data?.message||copy.saveFailedDefaultBody);return;}',
    'const masked=maskCode(rawId);state="sent";syncStateUi(masked);',
    '})',
    '.catch(()=>{state="savefailed";syncStateUi(undefined,copy.saveFailedDefaultBody);});',
    '};',
    'root.addEventListener("input",ev=>{',
    'const t=ev.target;if(!t||typeof t.getAttribute!=="function")return;',
    'const sku=t.getAttribute("data-basket-qty-input");',
    'if(sku){const p=parsePosInt(t.value);const errN=root.querySelector(\'[data-basket-qty-error="\'+sku+\'"]\');if(p===null){qtyErrors.set(sku,copy.quantityInvalidError||"Invalid");t.setAttribute("aria-invalid","true");if(errN)errN.hidden=false;}else{qtyErrors.delete(sku);const row=items.find(i=>i.sku===sku);if(row)row.quantity=p;t.setAttribute("aria-invalid","false");if(errN)errN.hidden=true;}}',
    '});',
    'root.addEventListener("click",ev=>{',
    'const btn=ev.target&&typeof ev.target.closest==="function"?ev.target.closest("button[data-basket-action]"):null;',
    'if(!btn)return;',
    'const act=btn.getAttribute("data-basket-action");const sku=btn.getAttribute("data-sku")||"";',
    'if(act==="increase-qty"||act==="decrease-qty"){',
    'const row=items.find(i=>i.sku===sku);if(!row)return;',
    'const next=act==="increase-qty"?Math.min(1000000,row.quantity+1):Math.max(1,row.quantity-1);',
    'row.quantity=next;qtyErrors.delete(sku);',
    'const inp=root.querySelector(\'input[data-basket-qty-input="\'+sku+\'"]\');if(inp){inp.value=String(next);inp.setAttribute("aria-invalid","false");}',
    '}else if(act==="remove-item"){',
    'const idx=items.findIndex(i=>i.sku===sku);if(idx<0)return;',
    'const removed=items[idx];items.splice(idx,1);qtyErrors.delete(sku);',
    'if(undoTimer)clearTimeout(undoTimer);',
    'pendingUndo={item:removed,originalIndex:idx};',
    'renderEditRows();',
    'if(undoRegion){undoRegion.hidden=false;undoRegion.setAttribute("data-undo-active","true");if(undoMsg)undoMsg.textContent=(copy.undoRemovedPrefix||"")+" "+removed.sku+" ("+removed.quantity+"). "+(copy.undoRemovedWindowHint||"");}',
    'undoTimer=setTimeout(()=>{pendingUndo=null;undoTimer=null;if(undoRegion){undoRegion.hidden=true;undoRegion.removeAttribute("data-undo-active");}},5000);',
    '}else if(act==="undo-remove"){',
    'if(!pendingUndo)return;',
    'if(undoTimer){clearTimeout(undoTimer);undoTimer=null;}',
    'const pos=Math.max(0,Math.min(pendingUndo.originalIndex,items.length));',
    'items.splice(pos,0,pendingUndo.item);pendingUndo=null;',
    'if(undoRegion){undoRegion.hidden=true;undoRegion.removeAttribute("data-undo-active");}',
    'renderEditRows();',
    '}else if(act==="confirm-duplicate-merge"){',
    'if(pendingDup){const row=items.find(i=>i.sku===pendingDup.sku);if(row)row.quantity=pendingDup.mergedQuantity;pendingDup=null;renderEditRows();}',
    'if(dialog&&dialog.open){if(typeof dialog.close==="function")dialog.close("merge");else dialog.removeAttribute("open");}',
    '}else if(act==="cancel-duplicate"){',
    'pendingDup=null;',
    'if(dialog&&dialog.open){if(typeof dialog.close==="function")dialog.close("cancel");else dialog.removeAttribute("open");}',
    '}else if(act==="to-review"){',
    'if(!validateBeforeReview())return;',
    'state="review";syncStateUi();',
    '}else if(act==="back-to-edit"){',
    'if(state==="saving")return;',
    'state="edit";syncStateUi();',
    '}else if(act==="retry-submit"){',
    'submitNow();',
    '}',
    '});',
    'if(form)form.addEventListener("submit",ev=>{ev.preventDefault();submitNow();});',
    'const addItem=(incoming)=>{',
    'const cleanSku=String(incoming?.sku||"").trim().toUpperCase().replace(/[^A-Z0-9._/-]+/g,"-");',
    'const q=parsePosInt(incoming?.quantity);if(!cleanSku||!q)return;',
    'const ex=items.find(i=>i.sku.toUpperCase()===cleanSku);',
    'if(ex){',
    'pendingDup={sku:ex.sku,existingQuantity:ex.quantity,incomingQuantity:q,mergedQuantity:Math.min(1000000,ex.quantity+q)};',
    'if(dialog){',
    'const s1=dialog.querySelector("[data-dup-sku=\\"true\\"]");if(s1)s1.textContent=ex.sku;',
    'const s2=dialog.querySelector("[data-dup-existing-qty=\\"true\\"]");if(s2)s2.textContent=String(ex.quantity);',
    'const s3=dialog.querySelector("[data-dup-incoming-qty=\\"true\\"]");if(s3)s3.textContent=String(q);',
    'const s4=dialog.querySelector("[data-dup-merged-qty=\\"true\\"]");if(s4)s4.textContent=String(pendingDup.mergedQuantity);',
    'if(typeof dialog.showModal==="function")dialog.showModal();else dialog.setAttribute("open","");',
    '}',
    'return;',
    '}',
    'items.push({sku:cleanSku,name:redact(incoming?.name||cleanSku),variant:incoming?.variant?redact(incoming.variant):undefined,specSummary:redact(incoming?.specSummary||copy.defaultPrefillSpec||""),moq:parsePosInt(incoming?.moq)||1,quantity:q,fromSourceAttribution:Boolean(incoming?.fromSourceAttribution)});',
    'renderEditRows();',
    '};',
    'root.__buyerBasketApi={addItem,getState:()=>state,buildPayload};',
    '});',
    '})();',
  ].join('')
}

/**
 * 渲染独立完整的买家站多品询盘车 HTML5 页面（零外部脚本与样式、零 /_api/* 导航死链、零原始 UUID、零硬编码色值）。
 */
export function renderBuyerBasketFlowPage(model: BuyerBasketFlowModel, options: BuyerBasketFlowPageOptions): RenderedBuyerBasketFlowPage {
  const copy = getBuyerBasketFlowCopy(model.locale)
  const dir: 'ltr' | 'rtl' = isRtl(model.locale) ? 'rtl' : 'ltr'
  const defaultLocale: SiteLocale = options.defaultLocale ?? 'en'
  const prefix = model.locale === defaultLocale ? '' : `/${model.locale}`

  const safeBrand = stripHostileMarkup(options.brandName, 120) || 'Storefront'
  const safeEntity = stripHostileMarkup(options.legalEntityName, 160) || safeBrand
  const safeAddress = options.companyAddress ? stripHostileMarkup(options.companyAddress, 180) : ''
  const safeContactEmail = options.contactEmail && BASIC_EMAIL_RE.test(options.contactEmail.trim()) ? redactBuyerBasketUuids(options.contactEmail.trim()) : ''

  const safeHomeHref = sanitizeSafeNavHref(options.homeHref, prefix || '/')
  const safeCatalogHref = sanitizeSafeNavHref(options.catalogHref, `${prefix}/products`)
  const safePrivacyHref = sanitizeSafeNavHref(options.privacyHref, `${prefix}/privacy`)
  const safeReportHref = sanitizeSafeNavHref(options.reportHref, `${prefix}/report`)
  const safeBasketHref = `${prefix}/inquiry-basket`

  const mainSectionHtml = renderBuyerBasketFlowHtml(model, {
    formAction: '/_api/inquiry',
    homeHref: safeHomeHref,
    catalogHref: safeCatalogHref,
  })
  const inlineJs = options.includeInlineEnhancement === false ? '' : buildBuyerBasketFlowInlineJs()

  const footerMeta = [safeEntity, safeAddress, safeContactEmail].filter(Boolean).join(' · ')

  const html = [
    '<!doctype html>',
    `<html lang="${escapeHtml(model.locale)}" dir="${dir}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<title>${escapeHtml(copy.pageTitle)} | ${escapeHtml(safeBrand)}</title>`,
    `<meta name="description" content="${escapeHtml(copy.pageSubtitle)}">`,
    '<meta name="robots" content="noindex, nofollow">',
    `<style>${BUYER_BASKET_FLOW_CSS}</style>`,
    '</head>',
    '<body>',
    `<a class="bt-basket-skip-link" href="#main-content">${escapeHtml(copy.skipToMain)}</a>`,
    '<header class="bt-basket-header">',
    '<div class="bt-basket-container bt-basket-header-inner">',
    `<a class="bt-basket-nav-link" href="${escapeHtml(safeHomeHref)}"><strong>${escapeHtml(safeBrand)}</strong></a>`,
    `<nav aria-label="${escapeHtml(copy.primaryNavLabel)}">`,
    '<ul class="bt-basket-nav-list">',
    `<li><a class="bt-basket-nav-link" href="${escapeHtml(safeHomeHref)}">${escapeHtml(copy.navHome)}</a></li>`,
    `<li><a class="bt-basket-nav-link" href="${escapeHtml(safeCatalogHref)}">${escapeHtml(copy.navCatalog)}</a></li>`,
    `<li><a class="bt-basket-nav-link" href="${escapeHtml(safeBasketHref)}" aria-current="page">${escapeHtml(copy.navBasket)} (${model.items.length})</a></li>`,
    '</ul>',
    '</nav>',
    '</div>',
    '</header>',
    '<main id="main-content" class="bt-basket-main">',
    '<div class="bt-basket-container">',
    mainSectionHtml,
    '</div>',
    '</main>',
    '<footer class="bt-basket-footer">',
    '<div class="bt-basket-container bt-basket-footer-inner">',
    `<p style="margin:0">${escapeHtml(footerMeta)}</p>`,
    '<div style="display:flex;flex-wrap:wrap;gap:0.75rem">',
    `<a class="bt-basket-nav-link" href="${escapeHtml(safePrivacyHref)}">${escapeHtml(copy.footerPrivacy)}</a>`,
    `<a class="bt-basket-nav-link" href="${escapeHtml(safeReportHref)}">${escapeHtml(copy.footerReport)}</a>`,
    '</div>',
    '</div>',
    '</footer>',
    inlineJs ? `<script>${inlineJs}</script>` : '',
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n')

  return {
    locale: model.locale,
    dir,
    state: model.state,
    html,
    css: BUYER_BASKET_FLOW_CSS,
    inlineJs,
  }
}
