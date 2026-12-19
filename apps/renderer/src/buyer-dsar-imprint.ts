// 买家站数据主体权利（DSAR 分类型表单与脱敏回执）、站点法务政策汇总页（/legal）与法定经营者信息披露页（/imprint）模块化渲染器。
// 核心红线：
// 1. Worker 路由表契约硬守卫：默认未接通态或 Worker 路由源码未注册 POST /_api/dsar 时，编译产物绝不输出 action="/_api/dsar" 或任何 /_api/* 链接，
//    诚实降级为 mailto: 隐私联系人申请入口与离线受理说明；仅当显式开启且 Worker 路由契约核验通过时才输出同源 POST 表单。
// 2. DSAR 三类请求（access 查阅与可携带 / correct 更正 / erase 删除）各自渲染专属语义化字段，receipt 回执态强制 noindex, nofollow，
//    确定性脱敏 36 位 UUID 回执号并通过 role="status" 播报请求类型、提交时间与法定处理时限。
// 3. /legal 汇总隐私政策、服务条款、Cookie 政策及条件性 Imprint 入口；/imprint 必填法定三要素（法定名称、注册地址、注册号）任一缺失或空白时严格返回 null。
// 4. 完整支持 en / zh-CN / zh-TW / ar（RTL），zh-TW 零简体残留、en 零中文残留、可见文案零内部编号，Tokens v2 零硬编码色值，>=44px 触控目标，100% 通过 auditBuyerTemplateHtml。

import type { SiteLocale } from '@platform/core'
import { type BuyerPageShellOptions, type RenderedBuyerPageArtifact, renderBuyerShellDocument } from './buyer-pages-templates.ts'

export const BUYER_DSAR_REQUEST_TYPES = ['access', 'correct', 'erase'] as const

export type BuyerDsarRequestType = (typeof BUYER_DSAR_REQUEST_TYPES)[number]

export const BUYER_DSAR_STATES = ['access', 'correct', 'erase', 'receipt'] as const

export type BuyerDsarState = (typeof BUYER_DSAR_STATES)[number]

export interface WorkerDsarRouteContractStatus {
  readonly routeRegistered: boolean
  readonly postHandlerPresent: boolean
  readonly endpointReadyForForm: boolean
}

export interface BuyerImprintProfile {
  readonly legalEntityName?: string
  readonly registeredAddress?: string
  readonly registrationNumber?: string
  readonly jurisdictionLabel?: string
  readonly authorizedRepresentative?: string
  readonly vatOrTaxId?: string
  readonly contactEmail?: string
  readonly contactPhone?: string
  readonly contactPageHref?: string
  readonly updatedAtLabel?: string
}

export interface BuyerDsarPageInput extends BuyerPageShellOptions {
  readonly state?: BuyerDsarState
  readonly submittedRequestType?: BuyerDsarRequestType
  readonly dsarEndpointEnabled?: boolean
  readonly workerRouteSource?: string
  readonly privacyEmail?: string
  readonly controllerName?: string
  readonly routeBasePath?: string
  readonly typeSwitchHrefs?: Readonly<Partial<Record<BuyerDsarRequestType, string>>>
  readonly legalHubHref?: string
  readonly privacyPolicyHref?: string
  readonly idempotencyKey?: string
  readonly defaultJurisdiction?: string
  readonly receiptId?: string
  readonly submittedAtLabel?: string
  readonly slaDays?: number
}

export interface BuyerLegalHubPolicyEntry {
  readonly href?: string
  readonly updatedAtLabel?: string
  readonly summaryOverride?: string
}

export interface BuyerLegalHubPageInput extends BuyerPageShellOptions {
  readonly privacyPolicy?: BuyerLegalHubPolicyEntry
  readonly termsOfService?: BuyerLegalHubPolicyEntry
  readonly cookiePolicy?: BuyerLegalHubPolicyEntry
  readonly imprintHref?: string
  readonly imprintUpdatedAtLabel?: string
  readonly imprintProfile?: BuyerImprintProfile
  readonly dsarHref?: string
}

export interface BuyerImprintPageInput extends Omit<BuyerPageShellOptions, 'legalEntityName'> {
  readonly legalEntityName?: string
  readonly registeredAddress?: string
  readonly registrationNumber?: string
  readonly jurisdictionLabel?: string
  readonly authorizedRepresentative?: string
  readonly vatOrTaxId?: string
  readonly privacyEmail?: string
  readonly contactPhone?: string
  readonly contactPageHref?: string
  readonly legalHubHref?: string
  readonly updatedAtLabel?: string
}

type DsarCopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

interface BuyerDsarImprintCopy {
  readonly dsarEyebrow: string
  readonly dsarAccessTitle: string
  readonly dsarCorrectTitle: string
  readonly dsarEraseTitle: string
  readonly dsarReceiptTitle: string
  readonly dsarSubtitle: string
  readonly dsarTypeNavLabel: string
  readonly tabAccess: string
  readonly tabCorrect: string
  readonly tabErase: string
  readonly controllerHeading: string
  readonly privacyContactHeading: string
  readonly slaSummaryHeading: string
  readonly slaSummaryValue: (days: number) => string
  readonly offlineFallbackBadge: string
  readonly offlineFallbackHeading: string
  readonly offlineFallbackBody: string
  readonly offlineIncludedChecklistTitle: string
  readonly offlineMailtoCta: string
  readonly offlineContactFallbackCta: string
  readonly offlineMailSubject: (kindLabel: string, brand: string) => string
  readonly formSectionHeading: string
  readonly requiredLegendNote: string
  readonly emailLabel: string
  readonly emailHint: string
  readonly emailError: string
  readonly requesterNameLabel: string
  readonly jurisdictionLabel: string
  readonly jurisdictionPlaceholder: string
  readonly accessScopeLegend: string
  readonly accessScopeInquiries: string
  readonly accessScopeQuotesOrders: string
  readonly accessScopePortability: string
  readonly orderOrInquiryRefLabel: string
  readonly orderOrInquiryRefHint: string
  readonly accessDetailsLabel: string
  readonly correctFieldLabel: string
  readonly correctFieldPlaceholder: string
  readonly correctFieldError: string
  readonly correctCurrentValueLabel: string
  readonly correctCurrentValueError: string
  readonly correctTargetValueLabel: string
  readonly correctTargetValueError: string
  readonly correctReasonLabel: string
  readonly correctReasonError: string
  readonly eraseScopeLegend: string
  readonly eraseScopeInquiryProfile: string
  readonly eraseScopeMarketing: string
  readonly eraseScopeChat: string
  readonly retentionExceptionTitle: string
  readonly retentionExceptionBody: string
  readonly retentionAckLabel: string
  readonly retentionAckError: string
  readonly eraseNotesLabel: string
  readonly submitAccessCta: string
  readonly submitCorrectCta: string
  readonly submitEraseCta: string
  readonly receiptBadge: string
  readonly receiptIntro: string
  readonly receiptIdLabel: string
  readonly receiptTypeLabel: string
  readonly receiptSubmittedAtLabel: string
  readonly receiptSubmittedAtFallback: string
  readonly receiptStatutorySlaLabel: string
  readonly receiptStatutorySlaBody: (days: number) => string
  readonly returnLegalHubCta: string
  readonly legalHubEyebrow: string
  readonly legalHubTitle: string
  readonly legalHubSubtitle: string
  readonly legalTemplateDisclaimer: string
  readonly policyUpdatedPrefix: string
  readonly policyUpdatedPending: string
  readonly privacyCardTitle: string
  readonly privacyCardSummary: string
  readonly privacyCardCta: string
  readonly termsCardTitle: string
  readonly termsCardSummary: string
  readonly termsCardCta: string
  readonly cookiesCardTitle: string
  readonly cookiesCardSummary: string
  readonly cookiesCardCta: string
  readonly imprintCardTitle: string
  readonly imprintCardSummary: string
  readonly imprintCardCta: string
  readonly dsarEntryBannerTitle: string
  readonly dsarEntryBannerBody: string
  readonly dsarEntryBannerCta: string
  readonly imprintEyebrow: string
  readonly imprintTitle: string
  readonly imprintSubtitle: string
  readonly imprintEntityLabel: string
  readonly imprintAddressLabel: string
  readonly imprintRegNoLabel: string
  readonly imprintJurisdictionLabel: string
  readonly imprintRepLabel: string
  readonly imprintTaxIdLabel: string
  readonly imprintContactLabel: string
  readonly imprintUpdatedLabel: string
  readonly imprintBackLegalCta: string
}

const COPY: Readonly<Record<DsarCopyLang, BuyerDsarImprintCopy>> = {
  en: {
    dsarEyebrow: 'Privacy & Data Subject Rights',
    dsarAccessTitle: 'Data Access & Portability Request',
    dsarCorrectTitle: 'Personal Data Rectification Request',
    dsarEraseTitle: 'Personal Data Erasure Request',
    dsarReceiptTitle: 'Data Rights Request Receipt',
    dsarSubtitle: 'Exercise your statutory rights regarding inquiry, quotation, and business contact records held by the data controller.',
    dsarTypeNavLabel: 'Data subject request categories',
    tabAccess: 'Access & Portability',
    tabCorrect: 'Rectification',
    tabErase: 'Erasure',
    controllerHeading: 'Data Controller',
    privacyContactHeading: 'Privacy Contact',
    slaSummaryHeading: 'Statutory Response Window',
    slaSummaryValue: (days) => `Within ${days} calendar days`,
    offlineFallbackBadge: 'Direct Privacy Desk Intake',
    offlineFallbackHeading: 'Submit Request via Verified Privacy Email',
    offlineFallbackBody:
      'Automated online form submission is not active on this storefront. To ensure your request is securely verified and logged without loss, please send your request directly to the controller privacy desk below.',
    offlineIncludedChecklistTitle: 'Information to include in your request',
    offlineMailtoCta: 'Compose Request to Privacy Desk',
    offlineContactFallbackCta: 'Open Verified Contact Channel',
    offlineMailSubject: (kindLabel, brand) => `[Data Rights - ${kindLabel}] ${brand}`,
    formSectionHeading: 'Verified Data Subject Request Form',
    requiredLegendNote: 'Fields marked with * are required for identity verification and accurate fulfillment.',
    emailLabel: 'Identity Verification Email *',
    emailHint: 'Enter the business email used in your inquiry or order so we can verify ownership before disclosing or altering data.',
    emailError: 'Please enter a valid business email address.',
    requesterNameLabel: 'Contact Name (Optional)',
    jurisdictionLabel: 'Country / Region ISO Code (Optional)',
    jurisdictionPlaceholder: 'e.g. DE, SG, MY',
    accessScopeLegend: 'Select Data Access & Portability Scope',
    accessScopeInquiries: 'Inquiry messages & business contact profile',
    accessScopeQuotesOrders: 'Quotation & order communication history',
    accessScopePortability: 'Machine-readable portability export (JSON / CSV)',
    orderOrInquiryRefLabel: 'Order or Inquiry Reference No. (Optional)',
    orderOrInquiryRefHint: 'Provide an RFQ, quotation, or order reference if your request targets a specific transaction.',
    accessDetailsLabel: 'Additional Access Context (Optional)',
    correctFieldLabel: 'Field Name to Rectify *',
    correctFieldPlaceholder: 'e.g. Company Legal Name, Business Email, Phone Number',
    correctFieldError: 'Please specify which field needs correction.',
    correctCurrentValueLabel: 'Original Recorded Value *',
    correctCurrentValueError: 'Please provide the currently recorded value for verification.',
    correctTargetValueLabel: 'Corrected Target Value *',
    correctTargetValueError: 'Please enter the accurate target value.',
    correctReasonLabel: 'Rectification Note & Verification Context *',
    correctReasonError: 'Please describe the reason or context for this correction.',
    eraseScopeLegend: 'Confirm Erasure Scope',
    eraseScopeInquiryProfile: 'Inquiry contact profile & correspondence threads',
    eraseScopeMarketing: 'Newsletter & optional marketing preferences',
    eraseScopeChat: 'Storefront assistant chat session records',
    retentionExceptionTitle: 'Statutory Financial & Tax Retention Exception',
    retentionExceptionBody:
      'Under commercial accounting, tax, and anti-fraud regulations, settled Proforma Invoices, payment receipts, and statutory financial audit ledgers cannot be prematurely erased and remain strictly isolated until their mandatory legal retention period expires.',
    retentionAckLabel: 'I understand the statutory financial record retention exception and confirm erasure of eligible personal data *',
    retentionAckError: 'Please confirm that you understand the statutory retention exception before submitting.',
    eraseNotesLabel: 'Additional Erasure Instructions (Optional)',
    submitAccessCta: 'Submit Access & Portability Request',
    submitCorrectCta: 'Submit Rectification Request',
    submitEraseCta: 'Submit Erasure Request',
    receiptBadge: 'Request Logged',
    receiptIntro:
      'Your data subject request has been recorded. Keep the masked reference code below for status follow-up; identity verification instructions will be sent to your registered email.',
    receiptIdLabel: 'Masked Receipt Reference',
    receiptTypeLabel: 'Request Category',
    receiptSubmittedAtLabel: 'Submitted At',
    receiptSubmittedAtFallback: 'Recorded upon submission',
    receiptStatutorySlaLabel: 'Statutory Processing Timeframe',
    receiptStatutorySlaBody: (days) =>
      `The data controller will verify identity and respond within ${days} calendar days in accordance with applicable data protection law (extendable once with prior notice for complex multi-record requests).`,
    returnLegalHubCta: 'Return to Legal & Policy Hub',
    legalHubEyebrow: 'Compliance & Site Policies',
    legalHubTitle: 'Legal & Site Policy Center',
    legalHubSubtitle: 'Review transparency disclosures, terms of trade communication, cookie rules, and corporate registration details.',
    legalTemplateDisclaimer:
      'Policy documents published on this storefront are standardized operational disclosures provided for transparency and do not constitute individualized legal advice.',
    policyUpdatedPrefix: 'Last updated',
    policyUpdatedPending: 'Published with current storefront release',
    privacyCardTitle: 'Privacy Policy',
    privacyCardSummary: 'Details how buyer inquiry contacts, controller/processor roles, sub-processors, and data retention periods are governed.',
    privacyCardCta: 'Read Privacy Policy',
    termsCardTitle: 'Terms of Service',
    termsCardSummary: 'Governs catalog browsing, quotation validity, trade terms notices, and acceptable commercial use of this storefront.',
    termsCardCta: 'Read Terms of Service',
    cookiesCardTitle: 'Cookie Policy',
    cookiesCardSummary: 'Explains essential session storage and our strict zero-tracking default prior to explicit analytics consent.',
    cookiesCardCta: 'Review Cookie Policy',
    imprintCardTitle: 'Imprint & Corporate Disclosure',
    imprintCardSummary: 'Confirmed statutory entity name, registered business address, commercial registration number, and direct compliance contacts.',
    imprintCardCta: 'View Statutory Imprint',
    dsarEntryBannerTitle: 'Exercise Your Data Subject Rights',
    dsarEntryBannerBody: 'Request access, machine-readable portability, rectification, or erasure of your personal contact records.',
    dsarEntryBannerCta: 'Open Data Rights Portal',
    imprintEyebrow: 'Statutory Operator Disclosure',
    imprintTitle: 'Corporate Imprint & Legal Disclosure',
    imprintSubtitle: 'All corporate registration details below are rendered strictly from confirmed merchant entity records.',
    imprintEntityLabel: 'Registered Legal Entity Name',
    imprintAddressLabel: 'Registered Business Address',
    imprintRegNoLabel: 'Commercial Registration Number',
    imprintJurisdictionLabel: 'Registration Authority / Jurisdiction',
    imprintRepLabel: 'Authorized Representative',
    imprintTaxIdLabel: 'VAT / Tax Identification Number',
    imprintContactLabel: 'Verified Contact Channels',
    imprintUpdatedLabel: 'Record Effective Date',
    imprintBackLegalCta: 'Back to Legal & Policy Center',
  },
  'zh-CN': {
    dsarEyebrow: '隐私保护与数据主体权利',
    dsarAccessTitle: '个人数据查阅与可携带申请',
    dsarCorrectTitle: '个人数据更正申请',
    dsarEraseTitle: '个人数据删除申请',
    dsarReceiptTitle: '数据权利申请受理回执',
    dsarSubtitle: '针对数据控制者在询盘、报价与商务沟通中留存的联系人信息，依法行使查阅、可携带导出、更正或删除权利。',
    dsarTypeNavLabel: '数据主体权利申请类型切换',
    tabAccess: '查阅与可携带',
    tabCorrect: '信息更正',
    tabErase: '数据删除',
    controllerHeading: '数据控制者',
    privacyContactHeading: '隐私事务联系邮箱',
    slaSummaryHeading: '法定处理时限',
    slaSummaryValue: (days) => `${days} 个自然日内书面答复`,
    offlineFallbackBadge: '隐私专员直达受理',
    offlineFallbackHeading: '通过已核验隐私邮箱提交数据权利申请',
    offlineFallbackBody:
      '当前站点尚未开启在线表单直连队列。为避免申请丢失并确保身份核验安全，请直接发送邮件至下方数据控制者隐私联系人邮箱，我们将按同等法定时限登记处理。',
    offlineIncludedChecklistTitle: '建议在邮件中列明的核验信息',
    offlineMailtoCta: '发送邮件至隐私联系人',
    offlineContactFallbackCta: '前往站点联系渠道',
    offlineMailSubject: (kindLabel, brand) => `【数据权利申请 - ${kindLabel}】${brand}`,
    formSectionHeading: '数据主体权利在线申请表',
    requiredLegendNote: '标有 * 的字段为身份核验与准确受理所必填。',
    emailLabel: '身份核验邮箱 *',
    emailHint: '请填写您发起询盘或订单时使用的商务邮箱，以便控制者在披露、更正或删除数据前完成本人身份核验。',
    emailError: '请输入格式有效的商务电子邮箱。',
    requesterNameLabel: '申请人姓名（选填）',
    jurisdictionLabel: '所在国家或地区二字码（选填）',
    jurisdictionPlaceholder: '例如 DE、SG、MY',
    accessScopeLegend: '选择数据查阅与可携带范围',
    accessScopeInquiries: '询盘往来记录与商务联系人档案',
    accessScopeQuotesOrders: '报价单与订单沟通摘要记录',
    accessScopePortability: '机器可读结构化导出副本（JSON / CSV）',
    orderOrInquiryRefLabel: '关联订单号或询盘编号（选填）',
    orderOrInquiryRefHint: '若申请针对特定询价单或形式发票，请填写对应参考编号以加快检索。',
    accessDetailsLabel: '补充查阅说明（选填）',
    correctFieldLabel: '待更正字段名称 *',
    correctFieldPlaceholder: '例如：企业法定名称、商务邮箱、联系电话',
    correctFieldError: '请填写需要更正的字段名称。',
    correctCurrentValueLabel: '原记录值 *',
    correctCurrentValueError: '请填写当前留存的原记录值以便核对。',
    correctTargetValueLabel: '更正目标值 *',
    correctTargetValueError: '请填写更正后的准确目标值。',
    correctReasonLabel: '更正说明与核验备注 *',
    correctReasonError: '请简要说明更正原因或核验依据。',
    eraseScopeLegend: '确认申请删除的数据范围',
    eraseScopeInquiryProfile: '询盘联系人档案与沟通记录',
    eraseScopeMarketing: '邮件订阅与可选营销偏好记录',
    eraseScopeChat: '站点智能客服对话历史记录',
    retentionExceptionTitle: '法定财务与税务留存例外知情提示',
    retentionExceptionBody:
      '依据商业会计、税务申报与反欺诈法规要求，已发生结算的形式发票、收款凭证与法定财务审计台账属于法定强制留存范围，在法定期限届满前不适用立即删除，但将严格隔离并停止一切商业联系用途。',
    retentionAckLabel: '我已阅读并知悉法定财务凭证留存例外规则，确认申请删除其余符合条件的个人数据 *',
    retentionAckError: '提交删除申请前请先勾选确认法定留存例外提示。',
    eraseNotesLabel: '补充删除说明（选填）',
    submitAccessCta: '提交数据查阅与携带申请',
    submitCorrectCta: '提交数据更正申请',
    submitEraseCta: '提交数据删除申请',
    receiptBadge: '申请已登记',
    receiptIntro: '您的数据主体权利申请已正式生成回执。请妥善保存下方脱敏回执编号，身份核验指引将发送至您的登记邮箱。',
    receiptIdLabel: '脱敏回执编号',
    receiptTypeLabel: '申请类型',
    receiptSubmittedAtLabel: '提交时间',
    receiptSubmittedAtFallback: '提交即时登记',
    receiptStatutorySlaLabel: '法定处理时限说明',
    receiptStatutorySlaBody: (days) => `数据控制者将在完成身份核验后于 ${days} 个自然日内予以答复与处理（若涉及跨系统复杂检索，依法最多可提前通知延期一次）。`,
    returnLegalHubCta: '返回站点政策汇总页',
    legalHubEyebrow: '合规透明与站点政策',
    legalHubTitle: '站点法律政策与合规汇总',
    legalHubSubtitle: '集中查阅本站点隐私保护声明、服务条款、Cookie 使用规则及经营主体法定披露信息。',
    legalTemplateDisclaimer: '本站点公示的政策文本系基于实际启用功能生成的标准化透明度披露模板，不构成针对特定交易的个别法律意见。',
    policyUpdatedPrefix: '最近更新',
    policyUpdatedPending: '随当前站点发布版本生效',
    privacyCardTitle: '隐私政策',
    privacyCardSummary: '说明买家询盘联系人信息的采集目的、控制者与处理者职责、子处理方清单及留存期限。',
    privacyCardCta: '查看隐私政策',
    termsCardTitle: '服务条款',
    termsCardSummary: '明确产品目录浏览、在线报价有效期、国际贸易术语提示及站点合规使用规范。',
    termsCardCta: '查看服务条款',
    cookiesCardTitle: 'Cookie 政策',
    cookiesCardSummary: '说明必要会话机制及未经明确同意前默认零第三方追踪脚本的隐私保护承诺。',
    cookiesCardCta: '查看 Cookie 政策',
    imprintCardTitle: 'Imprint 法定主体披露',
    imprintCardSummary: '展示经企业档案核实的法定主体名称、注册地址、工商注册号与合规联系渠道。',
    imprintCardCta: '查看法定披露页',
    dsarEntryBannerTitle: '行使您的数据主体权利',
    dsarEntryBannerBody: '您可随时就个人商务联系信息提出查阅、结构化可携带导出、更正或删除申请。',
    dsarEntryBannerCta: '进入数据权利申请页',
    imprintEyebrow: '经营者法定信息披露',
    imprintTitle: '企业法定信息披露（Imprint）',
    imprintSubtitle: '以下经营主体信息严格源自已确认企业档案，不展示任何未经证实的占位信息。',
    imprintEntityLabel: '企业法定名称',
    imprintAddressLabel: '法定注册地址',
    imprintRegNoLabel: '工商 / 商业注册号',
    imprintJurisdictionLabel: '登记机关 / 所属辖区',
    imprintRepLabel: '授权代表人',
    imprintTaxIdLabel: '税务登记号 / VAT 编号',
    imprintContactLabel: '已核实联系渠道',
    imprintUpdatedLabel: '档案生效日期',
    imprintBackLegalCta: '返回政策汇总页',
  },
  'zh-TW': {
    dsarEyebrow: '隱私保護與資料主體權利',
    dsarAccessTitle: '個人資料查閱與可攜權申請',
    dsarCorrectTitle: '個人資料更正權申請',
    dsarEraseTitle: '個人資料刪除權申請',
    dsarReceiptTitle: '資料權利申請受理回執',
    dsarSubtitle: '針對資料控制者於詢價、報價與商務往來中所保存之聯絡人資訊，依法行使查閱、可攜匯出、更正或刪除之權利。',
    dsarTypeNavLabel: '資料主體權利申請類別切換',
    tabAccess: '查閱與可攜',
    tabCorrect: '資訊更正',
    tabErase: '資料刪除',
    controllerHeading: '資料控制者',
    privacyContactHeading: '隱私事務聯絡信箱',
    slaSummaryHeading: '法定處理時限',
    slaSummaryValue: (days) => `${days} 個日曆天內書面回覆`,
    offlineFallbackBadge: '隱私專責信箱直達受理',
    offlineFallbackHeading: '透過已查核隱私信箱提交資料權利申請',
    offlineFallbackBody:
      '此買家網站目前尚未開通線上表單直連佇列。為確保您的申請安全查核且不致遺漏，請直接寄送電子郵件至下方資料控制者隱私專責信箱，我們將依同等法定期限立案辦理。',
    offlineIncludedChecklistTitle: '建議於郵件內載明之查核資訊',
    offlineMailtoCta: '寄送郵件至隱私專責信箱',
    offlineContactFallbackCta: '前往網站聯絡管道',
    offlineMailSubject: (kindLabel, brand) => `【資料權利申請 - ${kindLabel}】${brand}`,
    formSectionHeading: '資料主體權利線上申請表',
    requiredLegendNote: '標示 * 之欄位為身分查核與正確辦理所必填。',
    emailLabel: '身分查核電子郵件信箱 *',
    emailHint: '請填寫您發起詢價或交易時使用之商務信箱，俾利控制者於揭露、更正或刪除資料前完成當事人身分查核。',
    emailError: '請輸入格式有效之商務電子郵件信箱。',
    requesterNameLabel: '申請人姓名（選填）',
    jurisdictionLabel: '所在國家或地區二字碼（選填）',
    jurisdictionPlaceholder: '例如 DE、SG、MY',
    accessScopeLegend: '選擇資料查閱與可攜範圍',
    accessScopeInquiries: '詢價往來紀錄與商務聯絡人檔案',
    accessScopeQuotesOrders: '報價單與交易溝通摘要紀錄',
    accessScopePortability: '機器可讀結構化匯出副本（JSON / CSV）',
    orderOrInquiryRefLabel: '關聯交易單號或詢價單編號（選填）',
    orderOrInquiryRefHint: '若申請係針對特定詢價單或形式發票，請填寫對應參考字號以加速調閱。',
    accessDetailsLabel: '補充查閱備註（選填）',
    correctFieldLabel: '待更正欄位名稱 *',
    correctFieldPlaceholder: '例如：公司法定名稱、商務信箱、聯絡電話',
    correctFieldError: '請填寫欲申請更正之欄位名稱。',
    correctCurrentValueLabel: '原登載內容 *',
    correctCurrentValueError: '請填寫目前系統所登載之原內容以供比對。',
    correctTargetValueLabel: '更正後正確內容 *',
    correctTargetValueError: '請填寫更正後之正確目標內容。',
    correctReasonLabel: '更正事由與查核備註 *',
    correctReasonError: '請簡述更正事由或佐證依據。',
    eraseScopeLegend: '勾選申請刪除之資料範圍',
    eraseScopeInquiryProfile: '詢價聯絡人檔案與往來訊息紀錄',
    eraseScopeMarketing: '電子報訂閱與選用行銷偏好紀錄',
    eraseScopeChat: '網站智慧客服對話歷程紀錄',
    retentionExceptionTitle: '法定會計與稅務保存例外告知事項',
    retentionExceptionBody:
      '依循商業會計、稅務申報與防制洗錢法規，已完成結算之形式發票、收款憑單與法定稽核帳冊屬依法強制保存範疇，於法定保存年限屆滿前不適用立即刪除，惟將嚴格隔離封存並停止一切商業行銷用途。',
    retentionAckLabel: '本人已詳閱並知悉法定會計憑單保存例外規定，同意申請刪除其餘符合條件之個人資料 *',
    retentionAckError: '送出刪除申請前請先勾選知悉法定保存例外事項。',
    eraseNotesLabel: '補充刪除備註（選填）',
    submitAccessCta: '送出資料查閱與可攜申請',
    submitCorrectCta: '送出資料更正申請',
    submitEraseCta: '送出資料刪除申請',
    receiptBadge: '申請已立案',
    receiptIntro: '您的資料主體權利申請已正式產出受理回執。請妥善保存下方遮罩保護回執編號，身分查核通知將寄送至您登錄之信箱。',
    receiptIdLabel: '遮罩回執編號',
    receiptTypeLabel: '申請類別',
    receiptSubmittedAtLabel: '送出時間',
    receiptSubmittedAtFallback: '送出即時登錄',
    receiptStatutorySlaLabel: '法定處理時限告知',
    receiptStatutorySlaBody: (days) =>
      `資料控制者將於完成當事人身分查核後 ${days} 個日曆天內正式回覆辦理結果（如遇跨系統複雜調閱案件，依法至多得事先通知展延乙次）。`,
    returnLegalHubCta: '回到法務政策總覽頁',
    legalHubEyebrow: '法規遵循與網站政策',
    legalHubTitle: '網站法務政策與合規總覽',
    legalHubSubtitle: '集中檢視本網站隱私權政策、服務條款、Cookie 使用規範及經營主體法定揭露資訊。',
    legalTemplateDisclaimer: '本網站公示之法務政策文本係依實際啟用功能產出之標準化透明度揭露範本，不構成針對個別交易之法律意見。',
    policyUpdatedPrefix: '最新修訂日期',
    policyUpdatedPending: '隨目前網站發布版本同步生效',
    privacyCardTitle: '隱私權政策',
    privacyCardSummary: '載明買家詢價聯絡人資訊之蒐集目的、控制者與處理者權責、子處理方清單及保存年限。',
    privacyCardCta: '檢視隱私權政策',
    termsCardTitle: '服務條款',
    termsCardSummary: '規範產品目錄瀏覽、線上報價效期、國際貿易條件提示與網站合規使用準則。',
    termsCardCta: '檢視服務條款',
    cookiesCardTitle: 'Cookie 政策',
    cookiesCardSummary: '載明必要工作階段機制，以及未獲明確同意前預設零第三方追蹤腳本之保護承諾。',
    cookiesCardCta: '檢視 Cookie 政策',
    imprintCardTitle: 'Imprint 法定主體揭露',
    imprintCardSummary: '揭露經企業檔案查核之法定主體名稱、註冊營業處所、商業登記字號與專責聯絡管道。',
    imprintCardCta: '檢視法定揭露頁',
    dsarEntryBannerTitle: '行使您的資料主體權利',
    dsarEntryBannerBody: '您可隨時針對個人商務聯絡資訊提出查閱、結構化可攜匯出、更正或刪除之申請。',
    dsarEntryBannerCta: '前往資料權利申請專頁',
    imprintEyebrow: '經營者法定資訊揭露',
    imprintTitle: '企業法定資訊揭露（Imprint）',
    imprintSubtitle: '以下經營主體資訊全數源自已查核企業檔案，絕不顯示未經核實之空白佔位欄位。',
    imprintEntityLabel: '公司法定名稱',
    imprintAddressLabel: '法定註冊營業處所',
    imprintRegNoLabel: '商業登記字號 / 統一編號',
    imprintJurisdictionLabel: '主管登記機關 / 所屬轄區',
    imprintRepLabel: '授權代表人',
    imprintTaxIdLabel: '稅籍編號 / VAT 號碼',
    imprintContactLabel: '已查核聯絡管道',
    imprintUpdatedLabel: '檔案生效日期',
    imprintBackLegalCta: '回到法務政策總覽',
  },
  ar: {
    dsarEyebrow: 'الخصوصية وحقوق صاحب البيانات',
    dsarAccessTitle: 'طلب الوصول إلى البيانات وقابليتها للنقل',
    dsarCorrectTitle: 'طلب تصحيح البيانات الشخصية',
    dsarEraseTitle: 'طلب حذف البيانات الشخصية',
    dsarReceiptTitle: 'إيصال استلام طلب حقوق البيانات',
    dsarSubtitle: 'مارس حقوقك القانونية المتعلقة بسجلات الاستفسارات وعروض الأسعار وبيانات الاتصال التجارية لدى مراقب البيانات.',
    dsarTypeNavLabel: 'فئات طلبات حقوق البيانات',
    tabAccess: 'الوصول والنقل',
    tabCorrect: 'التصحيح',
    tabErase: 'الحذف',
    controllerHeading: 'مراقب البيانات',
    privacyContactHeading: 'بريد الخصوصية',
    slaSummaryHeading: 'المهلة القانونية للرد',
    slaSummaryValue: (days) => `خلال ${days} يوماً تقويمياً`,
    offlineFallbackBadge: 'استقبال مباشر عبر مكتب الخصوصية',
    offlineFallbackHeading: 'إرسال الطلب عبر البريد الإلكتروني الموثق للخصوصية',
    offlineFallbackBody:
      'الإرسال الفوري عبر النموذج غير مفعّل حالياً في هذه الواجهة. لضمان التحقق الآمن وتسجيل طلبك دون فقدان، يرجى مراسلة مكتب الخصوصية مباشرة عبر الرابط أدناه.',
    offlineIncludedChecklistTitle: 'البيانات المطلوب تضمينها في رسالتك',
    offlineMailtoCta: 'مراسلة مكتب الخصوصية عبر البريد',
    offlineContactFallbackCta: 'فتح قناة التواصل الموثقة',
    offlineMailSubject: (kindLabel, brand) => `[حقوق البيانات - ${kindLabel}] ${brand}`,
    formSectionHeading: 'نموذج طلب حقوق صاحب البيانات',
    requiredLegendNote: 'الحقول المسبوقة بعلامة * مطلوبة للتحقق من الهوية وتنفيذ الطلب بدقة.',
    emailLabel: 'البريد الإلكتروني للتحقق من الهوية *',
    emailHint: 'أدخل بريد العمل المستخدم في الاستفسار أو الطلب للتحقق من الملكية قبل الإفصاح أو التعديل.',
    emailError: 'يرجى إدخال عنوان بريد إلكتروني صالح.',
    requesterNameLabel: 'اسم مقدم الطلب (اختياري)',
    jurisdictionLabel: 'رمز الدولة المكون من حرفين (اختياري)',
    jurisdictionPlaceholder: 'مثال: DE أو SG أو MY',
    accessScopeLegend: 'تحديد نطاق الوصول وقابلية النقل',
    accessScopeInquiries: 'سجلات الاستفسارات وملف الاتصال التجاري',
    accessScopeQuotesOrders: 'سجل مراسلات عروض الأسعار والطلبات',
    accessScopePortability: 'نسخة قابلة للقراءة آلياً (JSON / CSV)',
    orderOrInquiryRefLabel: 'رقم مرجع الطلب أو الاستفسار (اختياري)',
    orderOrInquiryRefHint: 'أدخل رقم طلب عرض السعر أو الطلب إذا كان طلبك مرتبطاً بمعاملة محددة.',
    accessDetailsLabel: 'توضيحات إضافية للوصول (اختياري)',
    correctFieldLabel: 'اسم الحقل المطلوب تصحيحه *',
    correctFieldPlaceholder: 'مثال: الاسم القانوني للشركة، البريد الإلكتروني، رقم الهاتف',
    correctFieldError: 'يرجى تحديد اسم الحقل المطلوب تصحيحه.',
    correctCurrentValueLabel: 'القيمة المسجلة الحالية *',
    correctCurrentValueError: 'يرجى إدخال القيمة المسجلة حالياً للمطابقة.',
    correctTargetValueLabel: 'القيمة الصحيحة المطلوبة *',
    correctTargetValueError: 'يرجى إدخال القيمة الصحيحة الجديدة.',
    correctReasonLabel: 'توضيح سبب التصحيح *',
    correctReasonError: 'يرجى كتابة سبب التصحيح أو مرجع التحقق.',
    eraseScopeLegend: 'تأكيد نطاق الحذف',
    eraseScopeInquiryProfile: 'ملف الاتصال التجاري وسجلات المراسلات',
    eraseScopeMarketing: 'تفضيلات النشرة البريدية والتسويق الاختياري',
    eraseScopeChat: 'سجلات محادثات المساعد الذكي في الموقع',
    retentionExceptionTitle: 'استثناء الاحتفاظ القانوني بالسجلات المالية والضريبية',
    retentionExceptionBody:
      'بموجب لوائح المحاسبة التجارية والضرائب ومكافحة الاحتيال، لا يمكن حذف الفواتير المبدئية المسددة وإيصالات الدفع والسجلات المالية الإلزامية قبل انتهاء مدة الاحتفاظ القانونية، مع عزلها تماماً عن أي تواصل تسويقي.',
    retentionAckLabel: 'أقر باطلاعي على استثناء الاحتفاظ القانوني بالسجلات المالية وأؤكد طلب حذف البيانات الشخصية المؤهلة *',
    retentionAckError: 'يرجى تأكيد الاطلاع على استثناء الاحتفاظ القانوني قبل الإرسال.',
    eraseNotesLabel: 'ملاحظات إضافية للحذف (اختياري)',
    submitAccessCta: 'إرسال طلب الوصول وقابلية النقل',
    submitCorrectCta: 'إرسال طلب التصحيح',
    submitEraseCta: 'إرسال طلب الحذف',
    receiptBadge: 'تم تسجيل الطلب',
    receiptIntro: 'تم تسجيل طلب حقوق البيانات الخاص بك. احتفظ برقم الإيصال المقنّع أدناه للمتابعة، وستصلك خطوات التحقق عبر البريد.',
    receiptIdLabel: 'رقم الإيصال المقنّع',
    receiptTypeLabel: 'فئة الطلب',
    receiptSubmittedAtLabel: 'وقت الإرسال',
    receiptSubmittedAtFallback: 'مسجل فور الإرسال',
    receiptStatutorySlaLabel: 'المهلة القانونية للمعالجة',
    receiptStatutorySlaBody: (days) => `سيتحقق مراقب البيانات من الهوية ويرد خلال ${days} يوماً تقويمياً وفق قوانين حماية البيانات المعمول بها.`,
    returnLegalHubCta: 'العودة إلى مركز السياسات القانونية',
    legalHubEyebrow: 'الامتثال وسياسات الموقع',
    legalHubTitle: 'مركز السياسات والإفصاحات القانونية',
    legalHubSubtitle: 'اطلع على سياسة الخصوصية وشروط الخدمة وقواعد ملفات الارتباط وبيانات التسجيل القانوني للشركة.',
    legalTemplateDisclaimer: 'وثائق السياسات المنشورة في هذه الواجهة هي إفصاحات تشغيلية معيارية للشفافية ولا تشكل استشارة قانونية فردية.',
    policyUpdatedPrefix: 'آخر تحديث',
    policyUpdatedPending: 'سارٍ مع الإصدار الحالي للموقع',
    privacyCardTitle: 'سياسة الخصوصية',
    privacyCardSummary: 'توضح كيفية معالجة بيانات الاتصال للاستفسارات وأدوار المراقب والمعالج والمعالجين الفرعيين وفترات الاحتفاظ.',
    privacyCardCta: 'قراءة سياسة الخصوصية',
    termsCardTitle: 'شروط الخدمة',
    termsCardSummary: 'تنظم تصفح الكتالوج وصلاحية عروض الأسعار وشروط التجارة الدولية والاستخدام التجاري المقبول.',
    termsCardCta: 'قراءة شروط الخدمة',
    cookiesCardTitle: 'سياسة ملفات الارتباط',
    cookiesCardSummary: 'تشرح ملفات الجلسة الضرورية والالتزام بعدم التحميل المسبق لأي تتبع خارجي قبل الموافقة الصريحة.',
    cookiesCardCta: 'مراجعة سياسة ملفات الارتباط',
    imprintCardTitle: 'الإفصاح القانوني للشركة (Imprint)',
    imprintCardSummary: 'الاسم القانوني المؤكد للشركة والعنوان المسجل ورقم السجل التجاري وقنوات الاتصال المعتمدة.',
    imprintCardCta: 'عرض صفحة الإفصاح القانوني',
    dsarEntryBannerTitle: 'ممارسة حقوق صاحب البيانات',
    dsarEntryBannerBody: 'يمكنك تقديم طلب للوصول إلى بيانات الاتصال الخاصة بك أو نقلها أو تصحيحها أو حذفها.',
    dsarEntryBannerCta: 'فتح بوابة حقوق البيانات',
    imprintEyebrow: 'الإفصاح القانوني عن المشغّل',
    imprintTitle: 'الإفصاح القانوني وبيانات تسجيل الشركة',
    imprintSubtitle: 'تُعرض جميع بيانات التسجيل أدناه حصرياً من ملف الشركة الموثق دون أي حقول فارغة.',
    imprintEntityLabel: 'الاسم القانوني المسجل',
    imprintAddressLabel: 'عنوان المقر المسجل',
    imprintRegNoLabel: 'رقم السجل التجاري',
    imprintJurisdictionLabel: 'جهة التسجيل / الاختصاص',
    imprintRepLabel: 'الممثل المفوض',
    imprintTaxIdLabel: 'الرقم الضريبي / VAT',
    imprintContactLabel: 'قنوات التواصل الموثقة',
    imprintUpdatedLabel: 'تاريخ سريان السجل',
    imprintBackLegalCta: 'العودة إلى مركز السياسات',
  },
}

const UUID_EXACT_RE = /^([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{8}([0-9a-f]{4})$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const BASIC_EMAIL_CHECK_RE = /^[^\s@<>'"]+@[^\s@<>'"]+\.[^\s@<>'"]+$/
const IDEMPOTENCY_KEY_VALID_RE = /^[A-Za-z0-9_.:-]{16,128}$/

function getDsarImprintCopy(locale: SiteLocale): BuyerDsarImprintCopy {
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

function scrubRawUuids(text: string): string {
  return text.replace(UUID_GLOBAL_RE, (matched) => maskDsarReceiptId(matched))
}

function stripJsComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

/**
 * 纯函数检查 Worker 路由源码是否已真实注册 POST /_api/dsar 处理分支（自动剥离注释防假阳性）。
 */
export function inspectWorkerDsarRouteContract(workerRouteSource: string | undefined): WorkerDsarRouteContractStatus {
  if (!workerRouteSource || typeof workerRouteSource !== 'string') {
    return {
      routeRegistered: false,
      postHandlerPresent: false,
      endpointReadyForForm: false,
    }
  }
  const clean = stripJsComments(workerRouteSource)
  const routeRegistered = /pathname\s*===\s*['"]\/_api\/dsar['"]/.test(clean) || /case\s+['"]\/_api\/dsar['"]\s*:/.test(clean)
  const dsarBlockMatch = /pathname\s*===\s*['"]\/_api\/dsar['"][\s\S]{0,260}/.exec(clean)
  const postHandlerPresent =
    routeRegistered &&
    Boolean(dsarBlockMatch?.[0] && /\bPOST\b/.test(dsarBlockMatch[0])) &&
    (/\bhandleDsarRequest\b/.test(clean) || /\breturn\b/.test(dsarBlockMatch?.[0] ?? ''))

  return {
    routeRegistered,
    postHandlerPresent,
    endpointReadyForForm: routeRegistered && postHandlerPresent,
  }
}

/**
 * 决定是否允许渲染指向 /_api/dsar 的 POST 表单：
 * - 默认（未显式传 dsarEndpointEnabled: true）一律返回 false（失败关闭，降级为 mailto:）；
 * - 若同时提供 workerRouteSource，则必须通过 Worker 源码 POST /_api/dsar 路由契约核验，否则强制拦截为 false。
 */
export function resolveDsarFormActionEnabled(options?: { readonly dsarEndpointEnabled?: boolean; readonly workerRouteSource?: string }): boolean {
  if (options?.dsarEndpointEnabled !== true) {
    return false
  }
  if (options.workerRouteSource !== undefined) {
    return inspectWorkerDsarRouteContract(options.workerRouteSource).endpointReadyForForm
  }
  return true
}

/**
 * 36 位 UUID 确定性脱敏为买家回执编号（如 550e8400-e29b-41d4-a716-446655440000 -> DSR-550E-****-0000），
 * 同时严格拦截 13-19 位银行卡号 PAN、邮箱、密钥前缀与脚本注入。
 */
export function maskDsarReceiptId(rawReceiptId: string | undefined): string {
  if (!rawReceiptId || typeof rawReceiptId !== 'string') {
    return 'DSR-0000-ACK'
  }
  const trimmed = rawReceiptId.trim()
  if (trimmed.length < 3 || trimmed.length > 64) {
    return 'DSR-0000-ACK'
  }
  if (/[<>'"&@]/.test(trimmed)) {
    return 'DSR-0000-ACK'
  }
  if (/(?<!\d)\d{13,19}(?!\d)/.test(trimmed)) {
    return 'DSR-0000-ACK'
  }
  if (/^(?:sk_|rk_|whsec_|pk_)/i.test(trimmed)) {
    return 'DSR-0000-ACK'
  }

  const uuidMatch = UUID_EXACT_RE.exec(trimmed)
  if (uuidMatch?.[1] && uuidMatch[2]) {
    return `DSR-${uuidMatch[1].slice(0, 4).toUpperCase()}-****-${uuidMatch[2].toUpperCase()}`
  }

  const embeddedUuid = UUID_EXACT_RE.exec(trimmed.match(UUID_GLOBAL_RE)?.[0] ?? '')
  if (embeddedUuid?.[1] && embeddedUuid[2]) {
    return `DSR-${embeddedUuid[1].slice(0, 4).toUpperCase()}-****-${embeddedUuid[2].toUpperCase()}`
  }

  if (/^[A-Za-z0-9][A-Za-z0-9._*-]{2,39}$/.test(trimmed)) {
    return trimmed.toUpperCase()
  }

  return 'DSR-0000-ACK'
}

/**
 * 核验商户法定信息（Imprint）三项必填要素（法定名称、注册地址、工商/商业注册号）是否全部非空有效。
 */
export function isConfirmedImprintProfileComplete(profile: BuyerImprintProfile | undefined | null): boolean {
  if (!profile || typeof profile !== 'object') {
    return false
  }
  const hasEntity = typeof profile.legalEntityName === 'string' && profile.legalEntityName.trim().length > 0
  const hasAddress = typeof profile.registeredAddress === 'string' && profile.registeredAddress.trim().length > 0
  const hasRegNo = typeof profile.registrationNumber === 'string' && profile.registrationNumber.trim().length > 0
  return hasEntity && hasAddress && hasRegNo
}

function sanitizePublicPageHref(raw: string | undefined, fallback: string): string {
  if (!raw || typeof raw !== 'string') {
    return fallback
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('//')) {
    return fallback
  }
  // 绝对禁止任何 <a> 导航链接指向 /_api/* 接口路径（防 GET 404 / 405 死链接）
  if (/^(?:https?:\/\/[^/]+)?\/_api(?:\/|$|\?|#)/i.test(trimmed)) {
    return fallback
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('#')) {
    return trimmed
  }
  if (/^(?:mailto:|tel:)/i.test(trimmed)) {
    return trimmed
  }
  return fallback
}

function sanitizeShellForBuyerCompliance(shell: BuyerPageShellOptions): BuyerPageShellOptions {
  const safeReportHref = sanitizePublicPageHref(shell.reportSiteHref, '/report')
  const safeLangSwitch: Partial<Record<SiteLocale, string>> = {}
  if (shell.languageSwitchHrefs) {
    for (const code of ['en', 'zh-CN', 'zh-TW', 'ar'] as const) {
      const candidate = shell.languageSwitchHrefs[code]
      if (candidate) {
        safeLangSwitch[code] = sanitizePublicPageHref(candidate, code === 'en' ? '/' : `/${code}/`)
      }
    }
  }
  return {
    ...shell,
    reportSiteHref: safeReportHref,
    ...(shell.languageSwitchHrefs ? { languageSwitchHrefs: safeLangSwitch } : {}),
  }
}

function sanitizeEmailAddress(raw: string | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length > 320 || !BASIC_EMAIL_CHECK_RE.test(trimmed)) return null
  return trimmed
}

function sanitizeIdempotencyKey(raw: string | undefined, requestKind: BuyerDsarRequestType): string {
  if (raw && typeof raw === 'string') {
    const cleaned = scrubRawUuids(raw.trim()).replace(/[^A-Za-z0-9_.:-]/g, '_')
    if (IDEMPOTENCY_KEY_VALID_RE.test(cleaned)) {
      return cleaned
    }
  }
  return `dsar_${requestKind}_static_intake_v1`
}

function sanitizeIso2Jurisdiction(raw: string | undefined): string {
  if (!raw || typeof raw !== 'string') return ''
  const upper = raw.trim().toUpperCase()
  return /^[A-Z]{2}$/.test(upper) ? upper : ''
}

function buildDsarImprintScopedCss(): string {
  return [
    '/* buyer-dsar-imprint-css-start */',
    '.bdi-stack { display: flex; flex-direction: column; gap: 1.25rem; }',
    '.bdi-grid-2 { display: grid; grid-template-columns: 1fr; gap: 1.25rem; }',
    '.bdi-policy-grid { display: grid; grid-template-columns: 1fr; gap: 1rem; }',
    '@container buyer-page (inline-size >= 48rem) {',
    '  .bdi-grid-2 { grid-template-columns: minmax(0, 1.55fr) minmax(18rem, 1fr); align-items: start; }',
    '  .bdi-policy-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }',
    '}',
    '.bdi-type-nav {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  gap: 0.5rem;',
    '  margin-block-end: 1rem;',
    '}',
    '.bdi-tab-link {',
    '  display: inline-flex;',
    '  align-items: center;',
    '  justify-content: center;',
    '  min-block-size: var(--bt-target-min);',
    '  min-inline-size: var(--bt-target-min);',
    '  padding-block: 0.5rem;',
    '  padding-inline: 1rem;',
    '  border-radius: var(--bt-radius-pill);',
    '  border: 1px solid var(--bt-border);',
    '  background: var(--bt-surface);',
    '  color: var(--bt-text);',
    '  font-weight: 600;',
    '  text-decoration: none;',
    '}',
    '.bdi-tab-link[aria-current="page"] {',
    '  background: var(--bt-primary);',
    '  color: var(--bt-on-primary);',
    '  border-color: var(--bt-primary);',
    '}',
    '.bdi-fieldset {',
    '  border: 1px solid var(--bt-border);',
    '  border-radius: var(--bt-radius-md);',
    '  padding-block: 0.85rem;',
    '  padding-inline: 1rem;',
    '  margin-block: 0 1rem;',
    '  margin-inline: 0;',
    '}',
    '.bdi-fieldset legend {',
    '  font-weight: 700;',
    '  padding-inline: 0.35rem;',
    '}',
    '.bdi-choice-stack {',
    '  display: flex;',
    '  flex-direction: column;',
    '  gap: 0.5rem;',
    '}',
    '.bdi-choice-row {',
    '  display: flex;',
    '  align-items: center;',
    '  gap: 0.65rem;',
    '  min-block-size: var(--bt-target-min);',
    '  padding-block: 0.35rem;',
    '  padding-inline: 0.5rem;',
    '  border-radius: var(--bt-radius-sm);',
    '}',
    '.bdi-choice-row input[type="checkbox"] {',
    '  inline-size: 1.25rem;',
    '  block-size: 1.25rem;',
    '  margin: 0;',
    '  accent-color: var(--bt-primary);',
    '  flex-shrink: 0;',
    '}',
    '.bdi-control {',
    '  inline-size: 100%;',
    '  min-block-size: var(--bt-target-min);',
    '  padding-block: 0.6rem;',
    '  padding-inline: 0.75rem;',
    '  font: inherit;',
    '  font-size: max(1rem, 1em);',
    '  color: var(--bt-text);',
    '  background: var(--bt-bg);',
    '  border: 1px solid var(--bt-border);',
    '  border-radius: var(--bt-radius-sm);',
    '}',
    '.bdi-error-msg {',
    '  display: none;',
    '  margin-block: 0.3rem 0;',
    '  color: var(--bt-danger);',
    '  font-size: 0.875rem;',
    '  font-weight: 600;',
    '}',
    ':is(.bdi-control:user-invalid, .bdi-control[aria-invalid="true"]) {',
    '  border-color: var(--bt-danger);',
    '  background: var(--bt-danger-bg);',
    '}',
    ':is(.bdi-control:user-invalid, .bdi-control[aria-invalid="true"]) ~ .bdi-error-msg {',
    '  display: block;',
    '}',
    '.bdi-check-wrap:has(input:user-invalid) .bdi-error-msg,',
    '.bdi-check-wrap:has(input[aria-invalid="true"]) .bdi-error-msg {',
    '  display: block;',
    '}',
    '.bdi-notice-box {',
    '  border-inline-start: 4px solid var(--bt-warning);',
    '  background: var(--bt-warning-bg);',
    '  color: var(--bt-text);',
    '  padding-block: 0.85rem;',
    '  padding-inline: 1rem;',
    '  border-radius: var(--bt-radius-sm);',
    '  margin-block-end: 1rem;',
    '}',
    '.bdi-receipt-box {',
    '  border-inline-start: 4px solid var(--bt-success);',
    '  background: var(--bt-success-bg);',
    '  color: var(--bt-text);',
    '  padding-block: 1.25rem;',
    '  padding-inline: 1.25rem;',
    '  border-radius: var(--bt-radius-md);',
    '}',
    '.bdi-policy-card {',
    '  display: flex;',
    '  flex-direction: column;',
    '  justify-content: space-between;',
    '  gap: 0.85rem;',
    '}',
    '.bdi-visually-hidden:where(:not(:focus-within, :active)) {',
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
    '@media (prefers-reduced-motion: reduce) {',
    '  .bdi-tab-link, .bdi-control { transition: none; }',
    '}',
    '/* buyer-dsar-imprint-css-end */',
  ].join('\n')
}

function buildAccessibleFormValidationScript(): string {
  return [
    '(()=>{',
    'const form=document.querySelector("form[data-dsar-form]");',
    'if(!form)return;',
    'const live=document.getElementById("dsar-a11y-announcer");',
    'const linkErr=(el,show)=>{',
    'const errId=el.dataset?el.dataset.error:"";',
    'if(!errId)return;',
    'const cur=(el.getAttribute("aria-describedby")||"").split(/\\s+/).filter(id=>id&&id!==errId);',
    'if(show)cur.push(errId);',
    'if(cur.length)el.setAttribute("aria-describedby",cur.join(" "));',
    'else el.removeAttribute("aria-describedby");',
    '};',
    'const sync=(el,announce)=>{',
    'if(!el||!el.matches||!el.matches("input,select,textarea"))return;',
    'let bad=false;',
    'try{bad=el.matches(":user-invalid");}catch{bad=!el.validity.valid;}',
    'el.setAttribute("aria-invalid",bad?"true":"false");',
    'linkErr(el,bad);',
    'if(bad&&announce&&live&&el.dataset&&el.dataset.error){',
    'const node=document.getElementById(el.dataset.error);',
    'if(node)live.textContent=node.textContent||"";',
    '}else if(!bad&&live){live.textContent="";}',
    '};',
    'form.addEventListener("blur",e=>sync(e.target,true),true);',
    'form.addEventListener("change",e=>sync(e.target,true),true);',
    'form.addEventListener("input",e=>sync(e.target,false));',
    'form.addEventListener("invalid",e=>{const el=e.target;if(el&&el.setAttribute){el.setAttribute("aria-invalid","true");linkErr(el,true);}},true);',
    'form.addEventListener("submit",e=>{',
    'if(!form.checkValidity()){',
    'e.preventDefault();',
    'const first=form.querySelector(":invalid");',
    'if(first){first.setAttribute("aria-invalid","true");linkErr(first,true);if(first.focus)first.focus();}',
    '}',
    '});',
    '})();',
  ].join('')
}

function getKindLabel(copy: BuyerDsarImprintCopy, kind: BuyerDsarRequestType): string {
  if (kind === 'correct') return copy.tabCorrect
  if (kind === 'erase') return copy.tabErase
  return copy.tabAccess
}

function getWorkerRequestTypeValue(kind: BuyerDsarRequestType): 'ACCESS' | 'RECTIFICATION' | 'ERASURE' {
  if (kind === 'correct') return 'RECTIFICATION'
  if (kind === 'erase') return 'ERASURE'
  return 'ACCESS'
}

function renderOfflineChecklistItems(copy: BuyerDsarImprintCopy, kind: BuyerDsarRequestType): readonly string[] {
  if (kind === 'correct') {
    return [copy.emailLabel, copy.correctFieldLabel, copy.correctCurrentValueLabel, copy.correctTargetValueLabel, copy.correctReasonLabel]
  }
  if (kind === 'erase') {
    return [copy.emailLabel, copy.eraseScopeInquiryProfile, copy.retentionExceptionTitle]
  }
  return [copy.emailLabel, copy.accessScopeInquiries, copy.accessScopePortability, copy.orderOrInquiryRefLabel]
}

/**
 * 渲染买家站 DSAR 分类型页面（access / correct / erase）及脱敏提交回执态（receipt）。
 */
export function renderBuyerDsarPage(input: BuyerDsarPageInput): RenderedBuyerPageArtifact {
  const copy = getDsarImprintCopy(input.locale)
  const state: BuyerDsarState = input.state ?? 'access'
  const activeKind: BuyerDsarRequestType = state === 'receipt' ? (input.submittedRequestType ?? 'access') : state
  const slaDays = typeof input.slaDays === 'number' && Number.isFinite(input.slaDays) && input.slaDays > 0 ? Math.trunc(input.slaDays) : 30
  const controllerName = scrubRawUuids((input.controllerName ?? input.legalEntityName).trim() || input.brandName)
  const verifiedPrivacyEmail = sanitizeEmailAddress(input.privacyEmail) ?? sanitizeEmailAddress(input.contactEmail)
  const basePath = sanitizePublicPageHref(input.routeBasePath, '/privacy-center')
  const legalHubHref = sanitizePublicPageHref(input.legalHubHref, '/legal')
  const endpointEnabled = resolveDsarFormActionEnabled({
    dsarEndpointEnabled: input.dsarEndpointEnabled,
    workerRouteSource: input.workerRouteSource,
  })

  const pageTitle =
    state === 'receipt' ? copy.dsarReceiptTitle : state === 'correct' ? copy.dsarCorrectTitle : state === 'erase' ? copy.dsarEraseTitle : copy.dsarAccessTitle

  const typeTabsHtml =
    state === 'receipt'
      ? ''
      : [
          `<nav class="bdi-type-nav" aria-label="${escapeHtml(copy.dsarTypeNavLabel)}">`,
          ...BUYER_DSAR_REQUEST_TYPES.map((kind) => {
            const defaultHref = `${basePath}?type=${kind}#dsar`
            const href = sanitizePublicPageHref(input.typeSwitchHrefs?.[kind], defaultHref)
            const currentAttr = kind === state ? ' aria-current="page"' : ''
            return `<a class="bdi-tab-link" href="${escapeHtml(href)}" data-dsar-tab="${kind}"${currentAttr}>${escapeHtml(getKindLabel(copy, kind))}</a>`
          }),
          `</nav>`,
        ].join('\n')

  let primaryContentHtml: string
  let inlineJs = ''

  if (state === 'receipt') {
    const maskedId = maskDsarReceiptId(input.receiptId)
    const submittedAt = scrubRawUuids((input.submittedAtLabel ?? '').trim() || copy.receiptSubmittedAtFallback)
    const submittedKindLabel = getKindLabel(copy, activeKind)

    primaryContentHtml = [
      `<section class="bt-card bdi-receipt-box" role="status" aria-live="polite" data-dsar-receipt-card="true">`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(copy.receiptBadge)}</span>`,
      `</div>`,
      `<p style="margin-block:0.65rem 1rem">${escapeHtml(copy.receiptIntro)}</p>`,
      `<dl class="bt-kv-list">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.receiptIdLabel)}</dt><dd class="bt-mono" data-dsar-receipt-id="true">${escapeHtml(maskedId)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.receiptTypeLabel)}</dt><dd data-dsar-submitted-type="true">${escapeHtml(submittedKindLabel)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.receiptSubmittedAtLabel)}</dt><dd class="bt-mono" data-dsar-submitted-at="true">${escapeHtml(submittedAt)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.receiptStatutorySlaLabel)}</dt><dd data-dsar-statutory-sla="true">${escapeHtml(copy.receiptStatutorySlaBody(slaDays))}</dd></div>`,
      `</dl>`,
      `<div class="bt-actions" style="margin-block-start:1.25rem">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(legalHubHref)}" data-primary-action="return-legal-hub">${escapeHtml(copy.returnLegalHubCta)}</a>`,
      `</div>`,
      `</section>`,
    ].join('\n')
  } else if (!endpointEnabled) {
    const kindLabel = getKindLabel(copy, state)
    const subjectEncoded = encodeURIComponent(copy.offlineMailSubject(kindLabel, input.brandName))
    const mailtoHref = verifiedPrivacyEmail ? `mailto:${verifiedPrivacyEmail}?subject=${subjectEncoded}` : null
    const checklistItems = renderOfflineChecklistItems(copy, state)

    primaryContentHtml = [
      `<section class="bt-card" data-dsar-intake-mode="mailto-fallback" data-dsar-state="${state}" role="status">`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.offlineFallbackBadge)}</span>`,
      `</div>`,
      `<h2 style="margin-block-start:0.65rem">${escapeHtml(copy.offlineFallbackHeading)}</h2>`,
      `<p style="color:var(--bt-text-muted)">${escapeHtml(copy.offlineFallbackBody)}</p>`,
      state === 'erase'
        ? `<div class="bdi-notice-box" data-dsar-retention-exception="true"><strong>${escapeHtml(copy.retentionExceptionTitle)}</strong><p style="margin-block:0.35rem 0">${escapeHtml(copy.retentionExceptionBody)}</p></div>`
        : '',
      `<h3 style="margin-block-start:1rem">${escapeHtml(copy.offlineIncludedChecklistTitle)}</h3>`,
      `<ul>`,
      ...checklistItems.map((item) => `<li>${escapeHtml(item.replace(/\s*\*\s*$/, ''))}</li>`),
      `</ul>`,
      `<div class="bt-actions" style="margin-block-start:1.25rem">`,
      mailtoHref && verifiedPrivacyEmail
        ? `<a class="bt-btn bt-btn-primary" href="${escapeHtml(mailtoHref)}" data-primary-action="dsar-mailto-request">${escapeHtml(copy.offlineMailtoCta)} (${escapeHtml(verifiedPrivacyEmail)})</a>`
        : `<a class="bt-btn bt-btn-primary" href="/contact" data-primary-action="dsar-contact-fallback">${escapeHtml(copy.offlineContactFallbackCta)}</a>`,
      `</div>`,
      `</section>`,
    ]
      .filter(Boolean)
      .join('\n')
  } else {
    const idemKey = sanitizeIdempotencyKey(input.idempotencyKey, state)
    const workerRequestType = getWorkerRequestTypeValue(state)
    const defaultJurisdiction = sanitizeIso2Jurisdiction(input.defaultJurisdiction)

    const commonIdentityFields = [
      `<div class="bt-field">`,
      `<label for="dsar-requester-email">${escapeHtml(copy.emailLabel)}</label>`,
      `<input class="bdi-control" id="dsar-requester-email" name="requesterEmail" type="email" required autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false" aria-describedby="dsar-email-hint" aria-invalid="false" data-error="dsar-email-error">`,
      `<p id="dsar-email-hint" class="bt-field-hint">${escapeHtml(copy.emailHint)}</p>`,
      `<p id="dsar-email-error" class="bdi-error-msg">${escapeHtml(copy.emailError)}</p>`,
      `</div>`,
      `<div class="bt-field">`,
      `<label for="dsar-requester-name">${escapeHtml(copy.requesterNameLabel)}</label>`,
      `<input class="bdi-control" id="dsar-requester-name" name="requesterName" type="text" maxlength="200" autocomplete="name" aria-invalid="false">`,
      `</div>`,
      `<div class="bt-field">`,
      `<label for="dsar-jurisdiction">${escapeHtml(copy.jurisdictionLabel)}</label>`,
      `<input class="bdi-control" id="dsar-jurisdiction" name="jurisdiction" type="text" maxlength="2" pattern="[A-Za-z]{2}" value="${escapeHtml(defaultJurisdiction)}" placeholder="${escapeHtml(copy.jurisdictionPlaceholder)}" autocorrect="off" autocapitalize="characters" spellcheck="false" aria-invalid="false">`,
      `</div>`,
    ].join('\n')

    let typeSpecificFieldsHtml: string
    let submitLabel: string

    if (state === 'access') {
      submitLabel = copy.submitAccessCta
      typeSpecificFieldsHtml = [
        `<fieldset class="bdi-fieldset" data-dsar-access-scope="true">`,
        `<legend>${escapeHtml(copy.accessScopeLegend)}</legend>`,
        `<div class="bdi-choice-stack">`,
        `<div class="bdi-choice-row"><input id="dsar-scope-inquiries" name="accessScopes" type="checkbox" value="inquiry_records" checked aria-invalid="false"><label for="dsar-scope-inquiries">${escapeHtml(copy.accessScopeInquiries)}</label></div>`,
        `<div class="bdi-choice-row"><input id="dsar-scope-orders" name="accessScopes" type="checkbox" value="quote_order_records" aria-invalid="false"><label for="dsar-scope-orders">${escapeHtml(copy.accessScopeQuotesOrders)}</label></div>`,
        `<div class="bdi-choice-row"><input id="dsar-scope-portability" name="accessScopes" type="checkbox" value="machine_readable_export" aria-invalid="false"><label for="dsar-scope-portability">${escapeHtml(copy.accessScopePortability)}</label></div>`,
        `</div>`,
        `</fieldset>`,
        `<div class="bt-field">`,
        `<label for="dsar-order-inquiry-ref">${escapeHtml(copy.orderOrInquiryRefLabel)}</label>`,
        `<input class="bdi-control" id="dsar-order-inquiry-ref" name="orderOrInquiryRef" type="text" maxlength="120" autocorrect="off" autocapitalize="none" spellcheck="false" aria-describedby="dsar-ref-hint" aria-invalid="false">`,
        `<p id="dsar-ref-hint" class="bt-field-hint">${escapeHtml(copy.orderOrInquiryRefHint)}</p>`,
        `</div>`,
        `<div class="bt-field">`,
        `<label for="dsar-access-details">${escapeHtml(copy.accessDetailsLabel)}</label>`,
        `<textarea class="bdi-control" id="dsar-access-details" name="details" rows="3" maxlength="2000" aria-invalid="false"></textarea>`,
        `</div>`,
      ].join('\n')
    } else if (state === 'correct') {
      submitLabel = copy.submitCorrectCta
      typeSpecificFieldsHtml = [
        `<div class="bt-field">`,
        `<label for="dsar-field-to-correct">${escapeHtml(copy.correctFieldLabel)}</label>`,
        `<input class="bdi-control" id="dsar-field-to-correct" name="fieldToCorrect" type="text" required maxlength="120" placeholder="${escapeHtml(copy.correctFieldPlaceholder)}" aria-invalid="false" data-error="dsar-field-error">`,
        `<p id="dsar-field-error" class="bdi-error-msg">${escapeHtml(copy.correctFieldError)}</p>`,
        `</div>`,
        `<div class="bt-field">`,
        `<label for="dsar-current-value">${escapeHtml(copy.correctCurrentValueLabel)}</label>`,
        `<input class="bdi-control" id="dsar-current-value" name="recordedCurrentValue" type="text" required maxlength="320" aria-invalid="false" data-error="dsar-current-error">`,
        `<p id="dsar-current-error" class="bdi-error-msg">${escapeHtml(copy.correctCurrentValueError)}</p>`,
        `</div>`,
        `<div class="bt-field">`,
        `<label for="dsar-corrected-value">${escapeHtml(copy.correctTargetValueLabel)}</label>`,
        `<input class="bdi-control" id="dsar-corrected-value" name="correctedTargetValue" type="text" required maxlength="320" aria-invalid="false" data-error="dsar-target-error">`,
        `<p id="dsar-target-error" class="bdi-error-msg">${escapeHtml(copy.correctTargetValueError)}</p>`,
        `</div>`,
        `<div class="bt-field">`,
        `<label for="dsar-correction-details">${escapeHtml(copy.correctReasonLabel)}</label>`,
        `<textarea class="bdi-control" id="dsar-correction-details" name="details" rows="3" required maxlength="2000" aria-invalid="false" data-error="dsar-reason-error"></textarea>`,
        `<p id="dsar-reason-error" class="bdi-error-msg">${escapeHtml(copy.correctReasonError)}</p>`,
        `</div>`,
      ].join('\n')
    } else {
      submitLabel = copy.submitEraseCta
      typeSpecificFieldsHtml = [
        `<fieldset class="bdi-fieldset" data-dsar-erase-scope="true">`,
        `<legend>${escapeHtml(copy.eraseScopeLegend)}</legend>`,
        `<div class="bdi-choice-stack">`,
        `<div class="bdi-choice-row"><input id="dsar-erase-inquiry" name="eraseScopes" type="checkbox" value="inquiry_profile" checked aria-invalid="false"><label for="dsar-erase-inquiry">${escapeHtml(copy.eraseScopeInquiryProfile)}</label></div>`,
        `<div class="bdi-choice-row"><input id="dsar-erase-marketing" name="eraseScopes" type="checkbox" value="marketing_subscription" checked aria-invalid="false"><label for="dsar-erase-marketing">${escapeHtml(copy.eraseScopeMarketing)}</label></div>`,
        `<div class="bdi-choice-row"><input id="dsar-erase-chat" name="eraseScopes" type="checkbox" value="chat_transcripts" aria-invalid="false"><label for="dsar-erase-chat">${escapeHtml(copy.eraseScopeChat)}</label></div>`,
        `</div>`,
        `</fieldset>`,
        `<div class="bdi-notice-box" data-dsar-retention-exception="true">`,
        `<strong>${escapeHtml(copy.retentionExceptionTitle)}</strong>`,
        `<p style="margin-block:0.35rem 0">${escapeHtml(copy.retentionExceptionBody)}</p>`,
        `</div>`,
        `<div class="bt-field bdi-check-wrap">`,
        `<div class="bdi-choice-row">`,
        `<input id="dsar-retention-ack" name="retentionExceptionAck" type="checkbox" value="confirmed" required aria-invalid="false" data-error="dsar-retention-ack-error">`,
        `<label for="dsar-retention-ack">${escapeHtml(copy.retentionAckLabel)}</label>`,
        `</div>`,
        `<p id="dsar-retention-ack-error" class="bdi-error-msg">${escapeHtml(copy.retentionAckError)}</p>`,
        `</div>`,
        `<div class="bt-field">`,
        `<label for="dsar-erase-details">${escapeHtml(copy.eraseNotesLabel)}</label>`,
        `<textarea class="bdi-control" id="dsar-erase-details" name="details" rows="3" maxlength="2000" aria-invalid="false"></textarea>`,
        `</div>`,
      ].join('\n')
    }

    primaryContentHtml = [
      `<section id="dsar" class="bt-card" data-dsar-intake-mode="worker-post-form" data-dsar-state="${state}">`,
      `<h2 id="dsar-form-heading">${escapeHtml(copy.formSectionHeading)}</h2>`,
      `<p class="bt-field-hint" style="margin-block-end:1rem">${escapeHtml(copy.requiredLegendNote)}</p>`,
      `<form method="post" action="/_api/dsar" aria-labelledby="dsar-form-heading" data-dsar-form="true" data-dsar-request-kind="${state}" novalidate>`,
      `<input type="hidden" name="requestType" value="${workerRequestType}">`,
      `<input type="hidden" name="idempotencyKey" value="${escapeHtml(idemKey)}">`,
      commonIdentityFields,
      typeSpecificFieldsHtml,
      `<div id="dsar-a11y-announcer" class="bdi-visually-hidden" aria-live="polite"></div>`,
      `<button type="submit" class="bt-btn bt-btn-primary bt-btn-block" data-primary-action="submit-dsar-form">${escapeHtml(submitLabel)}</button>`,
      `</form>`,
      `</section>`,
    ].join('\n')

    inlineJs = buildAccessibleFormValidationScript()
  }

  const sidebarMetaHtml = [
    `<aside class="bt-card" aria-label="${escapeHtml(copy.controllerHeading)}">`,
    `<h2 style="font-size:1.1rem">${escapeHtml(copy.controllerHeading)}</h2>`,
    `<dl class="bt-kv-list">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.controllerHeading)}</dt><dd>${escapeHtml(controllerName)}</dd></div>`,
    verifiedPrivacyEmail
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.privacyContactHeading)}</dt><dd><a href="mailto:${escapeHtml(verifiedPrivacyEmail)}">${escapeHtml(verifiedPrivacyEmail)}</a></dd></div>`
      : '',
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.slaSummaryHeading)}</dt><dd>${escapeHtml(copy.slaSummaryValue(slaDays))}</dd></div>`,
    `</dl>`,
    `</aside>`,
  ]
    .filter(Boolean)
    .join('\n')

  const mainHtml = [
    `<section class="bt-page-head" data-dsar-view="${state}">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.dsarEyebrow)}</p>`,
    `<h1>${escapeHtml(pageTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.dsarSubtitle)}</p>`,
    `</section>`,
    typeTabsHtml,
    `<div class="bdi-grid-2">`,
    primaryContentHtml,
    sidebarMetaHtml,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return renderBuyerShellDocument({
    pageId: 'B11_PRIVACY_DSAR',
    figmaNodeId: state === 'receipt' ? '237:80422' : '237:80366',
    title: pageTitle,
    description: copy.dsarSubtitle,
    noindex: state === 'receipt',
    shell: sanitizeShellForBuyerCompliance(input),
    mainHtml,
    extraCss: buildDsarImprintScopedCss(),
    ...(inlineJs ? { inlineJs } : {}),
  })
}

/**
 * 渲染买家站 /legal 法务与站点政策汇总页。
 * Imprint 入口仅当商户法定三要素（法定名称、注册地址、商业注册号）全部非空确认时才展示，避免指向未生成的空页面。
 */
export function renderBuyerLegalHubPage(input: BuyerLegalHubPageInput): RenderedBuyerPageArtifact {
  const copy = getDsarImprintCopy(input.locale)
  const showImprintEntry = isConfirmedImprintProfileComplete(input.imprintProfile)

  const formatUpdated = (raw: string | undefined): string => {
    const cleaned = raw ? scrubRawUuids(raw.trim()) : ''
    return cleaned.length > 0 ? `${copy.policyUpdatedPrefix}: ${cleaned}` : copy.policyUpdatedPending
  }

  const privacyHref = sanitizePublicPageHref(input.privacyPolicy?.href, '/privacy')
  const termsHref = sanitizePublicPageHref(input.termsOfService?.href, '/terms')
  const cookiesHref = sanitizePublicPageHref(input.cookiePolicy?.href, '/privacy#cookies')
  const imprintHref = sanitizePublicPageHref(input.imprintHref, '/imprint')
  const dsarHref = sanitizePublicPageHref(input.dsarHref, '/privacy-center#dsar')

  const cards: string[] = [
    `<article class="bt-card bt-card-elevated bdi-policy-card" data-legal-policy-card="privacy">
      <div>
        <h2>${escapeHtml(copy.privacyCardTitle)}</h2>
        <p style="color:var(--bt-text-muted)">${escapeHtml(scrubRawUuids(input.privacyPolicy?.summaryOverride?.trim() || copy.privacyCardSummary))}</p>
        <p class="bt-field-hint" data-policy-updated-at="privacy">${escapeHtml(formatUpdated(input.privacyPolicy?.updatedAtLabel))}</p>
      </div>
      <div class="bt-actions">
        <a class="bt-btn bt-btn-secondary" href="${escapeHtml(privacyHref)}">${escapeHtml(copy.privacyCardCta)}</a>
      </div>
    </article>`,
    `<article class="bt-card bt-card-elevated bdi-policy-card" data-legal-policy-card="terms">
      <div>
        <h2>${escapeHtml(copy.termsCardTitle)}</h2>
        <p style="color:var(--bt-text-muted)">${escapeHtml(scrubRawUuids(input.termsOfService?.summaryOverride?.trim() || copy.termsCardSummary))}</p>
        <p class="bt-field-hint" data-policy-updated-at="terms">${escapeHtml(formatUpdated(input.termsOfService?.updatedAtLabel))}</p>
      </div>
      <div class="bt-actions">
        <a class="bt-btn bt-btn-secondary" href="${escapeHtml(termsHref)}">${escapeHtml(copy.termsCardCta)}</a>
      </div>
    </article>`,
    `<article class="bt-card bt-card-elevated bdi-policy-card" data-legal-policy-card="cookies">
      <div>
        <h2>${escapeHtml(copy.cookiesCardTitle)}</h2>
        <p style="color:var(--bt-text-muted)">${escapeHtml(scrubRawUuids(input.cookiePolicy?.summaryOverride?.trim() || copy.cookiesCardSummary))}</p>
        <p class="bt-field-hint" data-policy-updated-at="cookies">${escapeHtml(formatUpdated(input.cookiePolicy?.updatedAtLabel))}</p>
      </div>
      <div class="bt-actions">
        <a class="bt-btn bt-btn-secondary" href="${escapeHtml(cookiesHref)}">${escapeHtml(copy.cookiesCardCta)}</a>
      </div>
    </article>`,
  ]

  if (showImprintEntry) {
    const imprintUpdated = input.imprintUpdatedAtLabel ?? input.imprintProfile?.updatedAtLabel
    cards.push(
      `<article class="bt-card bt-card-elevated bdi-policy-card" data-legal-policy-card="imprint">
        <div>
          <h2>${escapeHtml(copy.imprintCardTitle)}</h2>
          <p style="color:var(--bt-text-muted)">${escapeHtml(copy.imprintCardSummary)}</p>
          <p class="bt-field-hint" data-policy-updated-at="imprint">${escapeHtml(formatUpdated(imprintUpdated))}</p>
        </div>
        <div class="bt-actions">
          <a class="bt-btn bt-btn-secondary" href="${escapeHtml(imprintHref)}">${escapeHtml(copy.imprintCardCta)}</a>
        </div>
      </article>`,
    )
  }

  const mainHtml = [
    `<section class="bt-page-head" data-legal-hub="true">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.legalHubEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.legalHubTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.legalHubSubtitle)}</p>`,
    `</section>`,
    `<div class="bdi-stack">`,
    `<div class="bdi-policy-grid">`,
    ...cards,
    `</div>`,
    `<section class="bt-card" data-legal-dsar-entry="true">`,
    `<h2>${escapeHtml(copy.dsarEntryBannerTitle)}</h2>`,
    `<p style="color:var(--bt-text-muted)">${escapeHtml(copy.dsarEntryBannerBody)}</p>`,
    `<div class="bt-actions">`,
    `<a class="bt-btn bt-btn-primary" href="${escapeHtml(dsarHref)}" data-primary-action="open-dsar-portal">${escapeHtml(copy.dsarEntryBannerCta)}</a>`,
    `</div>`,
    `</section>`,
    `<aside class="bdi-notice-box" data-legal-template-disclaimer="true">`,
    `<p style="margin:0">${escapeHtml(copy.legalTemplateDisclaimer)}</p>`,
    `</aside>`,
    `</div>`,
  ].join('\n')

  return renderBuyerShellDocument({
    pageId: 'B11_PRIVACY_DSAR',
    figmaNodeId: '237:121377',
    title: copy.legalHubTitle,
    description: copy.legalHubSubtitle,
    shell: sanitizeShellForBuyerCompliance(input),
    mainHtml,
    extraCss: buildDsarImprintScopedCss(),
  })
}

/**
 * 渲染买家站 /imprint 法定经营主体信息披露页。
 * 核心红线：当必填法定三要素（legalEntityName、registeredAddress、registrationNumber）任一缺失或为空白时，
 * 严格返回 null（不生成页面产物、不输出空字段占位）。
 */
export function renderBuyerImprintPage(input: BuyerImprintPageInput): RenderedBuyerPageArtifact | null {
  if (
    !isConfirmedImprintProfileComplete({
      legalEntityName: input.legalEntityName,
      registeredAddress: input.registeredAddress,
      registrationNumber: input.registrationNumber,
    })
  ) {
    return null
  }

  const copy = getDsarImprintCopy(input.locale)
  const legalEntityName = scrubRawUuids((input.legalEntityName ?? '').trim())
  const registeredAddress = scrubRawUuids((input.registeredAddress ?? '').trim())
  const registrationNumber = scrubRawUuids((input.registrationNumber ?? '').trim())
  const jurisdictionLabel = input.jurisdictionLabel ? scrubRawUuids(input.jurisdictionLabel.trim()) : ''
  const authorizedRepresentative = input.authorizedRepresentative ? scrubRawUuids(input.authorizedRepresentative.trim()) : ''
  const vatOrTaxId = input.vatOrTaxId ? scrubRawUuids(input.vatOrTaxId.trim()) : ''
  const updatedAtLabel = input.updatedAtLabel ? scrubRawUuids(input.updatedAtLabel.trim()) : ''

  const primaryEmail = sanitizeEmailAddress(input.contactEmail) ?? sanitizeEmailAddress(input.privacyEmail)
  const secondaryPrivacyEmail =
    sanitizeEmailAddress(input.privacyEmail) && sanitizeEmailAddress(input.privacyEmail) !== primaryEmail ? sanitizeEmailAddress(input.privacyEmail) : null
  const cleanPhone = input.contactPhone && /^[+0-9 ()-]{6,32}$/.test(input.contactPhone.trim()) ? input.contactPhone.trim() : null
  const contactPageHref = sanitizePublicPageHref(input.contactPageHref, '/contact')
  const legalHubHref = sanitizePublicPageHref(input.legalHubHref, '/legal')

  const contactParts: string[] = []
  if (primaryEmail) {
    contactParts.push(`<a href="mailto:${escapeHtml(primaryEmail)}">${escapeHtml(primaryEmail)}</a>`)
  }
  if (secondaryPrivacyEmail) {
    contactParts.push(`<a href="mailto:${escapeHtml(secondaryPrivacyEmail)}">${escapeHtml(secondaryPrivacyEmail)}</a>`)
  }
  if (cleanPhone) {
    const telHref = `tel:${cleanPhone.replace(/[^+0-9]/g, '')}`
    contactParts.push(`<a href="${escapeHtml(telHref)}" class="bt-mono">${escapeHtml(cleanPhone)}</a>`)
  }
  if (contactParts.length === 0) {
    contactParts.push(`<a href="${escapeHtml(contactPageHref)}">${escapeHtml(contactPageHref)}</a>`)
  }

  const rowsHtml = [
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.imprintEntityLabel)}</dt><dd data-imprint-field="legalEntityName">${escapeHtml(legalEntityName)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.imprintAddressLabel)}</dt><dd data-imprint-field="registeredAddress">${escapeHtml(registeredAddress)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.imprintRegNoLabel)}</dt><dd class="bt-mono" data-imprint-field="registrationNumber">${escapeHtml(registrationNumber)}</dd></div>`,
    jurisdictionLabel
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.imprintJurisdictionLabel)}</dt><dd data-imprint-field="jurisdictionLabel">${escapeHtml(jurisdictionLabel)}</dd></div>`
      : '',
    authorizedRepresentative
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.imprintRepLabel)}</dt><dd data-imprint-field="authorizedRepresentative">${escapeHtml(authorizedRepresentative)}</dd></div>`
      : '',
    vatOrTaxId
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.imprintTaxIdLabel)}</dt><dd class="bt-mono" data-imprint-field="vatOrTaxId">${escapeHtml(vatOrTaxId)}</dd></div>`
      : '',
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.imprintContactLabel)}</dt><dd data-imprint-field="contactChannels">${contactParts.join(' · ')}</dd></div>`,
    updatedAtLabel
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.imprintUpdatedLabel)}</dt><dd class="bt-mono" data-imprint-field="updatedAtLabel">${escapeHtml(updatedAtLabel)}</dd></div>`
      : '',
  ]
    .filter(Boolean)
    .join('\n')

  const mainHtml = [
    `<section class="bt-page-head" data-imprint-page="true">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.imprintEyebrow)}</p>`,
    `<h1>${escapeHtml(copy.imprintTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.imprintSubtitle)}</p>`,
    `</section>`,
    `<section class="bt-card" aria-label="${escapeHtml(copy.imprintTitle)}">`,
    `<dl class="bt-kv-list">`,
    rowsHtml,
    `</dl>`,
    `<div class="bt-actions" style="margin-block-start:1.25rem">`,
    `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(legalHubHref)}" data-primary-action="back-to-legal-hub">${escapeHtml(copy.imprintBackLegalCta)}</a>`,
    `</div>`,
    `</section>`,
  ].join('\n')

  const shellWithEntity: BuyerPageShellOptions = sanitizeShellForBuyerCompliance({
    ...input,
    legalEntityName,
    companyAddress: input.companyAddress ?? registeredAddress,
  })

  return renderBuyerShellDocument({
    pageId: 'B11_PRIVACY_DSAR',
    figmaNodeId: '524:198406',
    title: copy.imprintTitle,
    description: copy.imprintSubtitle,
    shell: shellWithEntity,
    mainHtml,
    extraCss: buildDsarImprintScopedCss(),
  })
}
