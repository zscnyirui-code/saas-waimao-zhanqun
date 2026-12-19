// 买家站三语合规举报表单、同源人机验证槽位、校验失败草稿保留与脱敏回执状态模块化渲染器。
// 严格遵循现代 Web 表单与无障碍错误播报规范（forms / accessible-error-announcement / accessibility）：
// 1. 支持 form / validation_error / receipt（兼容 reportok 别名）三态渲染，表单固定 POST 提交至同源 /_api/report；
// 2. 全页零 <a href="/_api/*"> 死链硬守卫：内置本地化 /report 路由构建与链接净化器，彻底消除 GET /_api/* 405 风险；
// 3. 回执态采用 role="status" + aria-live="polite" 播报 36 位 UUID 确定性脱敏短码（RPT-XXXX-XXXX），绝不暴露原始 UUID；
// 4. 校验失败态完整保留已选举报分类、已填违规说明与联系邮箱，通过 role="alert" 错误摘要及 aria-invalid + aria-describedby 关联字段错误；
// 5. 完整支持 en / zh-CN / zh-TW（及 ar RTL 兜底），zh-TW 零简体残留，en 零中文残留，全页 noindex, nofollow，Tokens v2 零硬编码色值，零第三方外链脚本。

import { createHash } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import { type BuyerPageShellOptions, type RenderedBuyerPageArtifact, renderBuyerShellDocument } from './buyer-pages-templates.ts'

export const BUYER_REPORT_CATEGORIES = [
  'COUNTERFEIT',
  'PROHIBITED_GOODS',
  'EXPORT_CONTROLLED',
  'FRAUD',
  'COPYRIGHT',
  'TRADEMARK',
  'IMPERSONATION',
  'OTHER',
] as const

export type BuyerReportCategory = (typeof BUYER_REPORT_CATEGORIES)[number]

export const BUYER_REPORT_PAGE_STATES = ['form', 'validation_error', 'receipt'] as const

export type BuyerReportCanonicalState = (typeof BUYER_REPORT_PAGE_STATES)[number]

export type BuyerReportPageStateInput = BuyerReportCanonicalState | 'reportok'

export interface BuyerReportDraftValues {
  readonly category?: BuyerReportCategory | ''
  readonly details?: string
  readonly reporterEmail?: string
  readonly verificationToken?: string
}

export interface BuyerReportValidationErrors {
  readonly category?: boolean | string
  readonly details?: boolean | string
  readonly reporterEmail?: boolean | string
  readonly verificationToken?: boolean | string
  readonly formSummary?: string
}

export interface BuyerReportFormReceiptPageInput extends BuyerPageShellOptions {
  readonly state?: BuyerReportPageStateInput
  readonly defaultLocale?: SiteLocale
  readonly canonicalSiteUrl: string
  readonly submissionId?: string
  readonly receiptId?: string
  readonly category?: BuyerReportCategory
  readonly receivedAtLabel?: string
  readonly draft?: BuyerReportDraftValues
  readonly validationErrors?: BuyerReportValidationErrors
  readonly verificationToken?: string
  readonly turnstileSiteKey?: string
  readonly homeHref?: string
  readonly returnToPageHref?: string
  readonly submitAnotherReportHref?: string
}

type ReportCopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

export interface BuyerReportCopy {
  readonly eyebrowCompliance: string
  readonly eyebrowReceipt: string
  readonly formBadge: string
  readonly validationBadge: string
  readonly receiptBadge: string
  readonly formTitle: string
  readonly validationTitle: string
  readonly receiptTitle: string
  readonly formIntro: string
  readonly targetSiteLabel: string
  readonly categoryLabel: string
  readonly categoryPlaceholder: string
  readonly categoryError: string
  readonly detailsLabel: string
  readonly detailsHint: string
  readonly detailsPlaceholder: string
  readonly detailsError: string
  readonly emailLabel: string
  readonly optionalBadge: string
  readonly emailHint: string
  readonly emailPlaceholder: string
  readonly emailError: string
  readonly verificationLegend: string
  readonly verificationSlotDesc: string
  readonly verificationError: string
  readonly errorSummaryHeading: string
  readonly submitCta: string
  readonly cancelReturnCta: string
  readonly receiptStatusPrefix: string
  readonly receiptCodeLabel: string
  readonly receiptCategoryLabel: string
  readonly receiptReceivedAtLabel: string
  readonly receiptDefaultReceivedAt: string
  readonly trustSafetyHeading: string
  readonly trustSafetyBody: string
  readonly returnHomeCta: string
  readonly submitAnotherCta: string
  readonly categories: Readonly<Record<BuyerReportCategory, string>>
}

const REPORT_COPY: Readonly<Record<ReportCopyLang, BuyerReportCopy>> = {
  en: {
    eyebrowCompliance: 'Platform Trust & Safety Intake',
    eyebrowReceipt: 'Compliance Report Confirmation',
    formBadge: 'Confidential Review Queue',
    validationBadge: 'Action Needed',
    receiptBadge: 'Report Recorded',
    formTitle: 'Report a Compliance or Abuse Concern',
    validationTitle: 'Review Required Fields Before Submitting',
    receiptTitle: 'Compliance Report Received',
    formIntro:
      'Submit an objective compliance, intellectual property, or prohibited-goods concern for this storefront. Reports go directly to the platform Trust & Safety team.',
    targetSiteLabel: 'Reported Storefront',
    categoryLabel: 'Compliance Report Category',
    categoryPlaceholder: 'Select a compliance category',
    categoryError: 'Please select one of the eight compliance report categories.',
    detailsLabel: 'Violation Details & Evidence Context',
    detailsHint: 'Enter 10 to 500 characters describing the specific page, product, or listing concern. Do not include payment card numbers or passwords.',
    detailsPlaceholder: 'Describe the specific listing, claim, or policy violation observed on this storefront...',
    detailsError: 'Please enter at least 10 characters of violation details (maximum 500 characters).',
    emailLabel: 'Reporter Contact Email',
    optionalBadge: 'Optional',
    emailHint: 'Provide an email address only if our Trust & Safety team may contact you for follow-up clarification.',
    emailPlaceholder: 'compliance-contact@company.example',
    emailError: 'Please enter a valid email address (for example, name@company.example) or leave this optional field blank.',
    verificationLegend: 'Same-Origin Human Verification',
    verificationSlotDesc: 'Protected by same-origin anti-abuse verification without third-party tracking cookies or external scripts.',
    verificationError: 'Please complete the same-origin human verification check before submitting.',
    errorSummaryHeading: 'Your report has not been sent yet. Please review the highlighted fields below:',
    submitCta: 'Submit Compliance Report',
    cancelReturnCta: 'Return to Storefront',
    receiptStatusPrefix: 'Your compliance report has been recorded under reference code',
    receiptCodeLabel: 'Masked Receipt Reference',
    receiptCategoryLabel: 'Reported Category',
    receiptReceivedAtLabel: 'Received Timestamp',
    receiptDefaultReceivedAt: 'Recorded in Trust & Safety Queue (UTC)',
    trustSafetyHeading: 'Platform Trust & Safety Handling Notice',
    trustSafetyBody:
      'Our Trust & Safety specialists review every report independently against platform trade compliance policies. Reporter contact details are never disclosed to the storefront merchant.',
    returnHomeCta: 'Return to Storefront Home',
    submitAnotherCta: 'Submit Another Report',
    categories: {
      COUNTERFEIT: 'Counterfeit or unauthorized replica goods',
      PROHIBITED_GOODS: 'Prohibited or illegal goods',
      EXPORT_CONTROLLED: 'Export-controlled or sanctioned items',
      FRAUD: 'Fraudulent or deceptive business listing',
      COPYRIGHT: 'Copyright infringement',
      TRADEMARK: 'Trademark infringement',
      IMPERSONATION: 'Impersonation of another company or brand',
      OTHER: 'Other compliance concern',
    },
  },
  'zh-CN': {
    eyebrowCompliance: '平台信任与安全合规受理通道',
    eyebrowReceipt: '合规举报电子受理回执',
    formBadge: '平台独立审核队列',
    validationBadge: '待补充核对项',
    receiptBadge: '已登记受理',
    formTitle: '举报此网站的合规或违规问题',
    validationTitle: '请核对并修正以下举报表单字段',
    receiptTitle: '合规举报已受理',
    formIntro: '如发现当前站点存在侵权、违禁商品、出口管制违规或虚假商业陈述，请提交客观说明。举报直达平台信任与安全团队独立核查。',
    targetSiteLabel: '被举报站点域名',
    categoryLabel: '合规举报类型',
    categoryPlaceholder: '请选择举报类型',
    categoryError: '请从 8 类合规举报类型中选择一项。',
    detailsLabel: '违规情况说明',
    detailsHint: '请填写 10 至 500 个字符的具体违规页面、型号或事实描述；请勿填入银行卡号或密码。',
    detailsPlaceholder: '请描述具体的违规商品页面、知识产权权属依据或可疑商业陈述…',
    detailsError: '请填写至少 10 个字符的违规情况说明（最多 500 个字符）。',
    emailLabel: '举报人联系邮箱',
    optionalBadge: '选填',
    emailHint: '仅在您愿意接受平台信任与安全团队补充核实联系时填写。',
    emailPlaceholder: 'compliance@company.example',
    emailError: '请输入有效的联系邮箱格式（如 name@company.example），或留空该选填项。',
    verificationLegend: '同源人机安全校验',
    verificationSlotDesc: '已启用同源无追踪防滥用人机验证槽位，零第三方追踪 Cookie 与外链脚本。',
    verificationError: '请先完成同源人机验证后再提交举报。',
    errorSummaryHeading: '举报尚未提交，请按提示修正以下字段（您已填写的内容均已保留）：',
    submitCta: '提交合规举报',
    cancelReturnCta: '返回原站点页面',
    receiptStatusPrefix: '您的合规举报已成功登记受理，脱敏回执编号为',
    receiptCodeLabel: '脱敏受理回执编号',
    receiptCategoryLabel: '举报分类摘要',
    receiptReceivedAtLabel: '平台受理时间',
    receiptDefaultReceivedAt: '已进入平台信任与安全审核队列（UTC）',
    trustSafetyHeading: '平台信任与安全团队处理说明',
    trustSafetyBody: '平台信任与安全团队将依据贸易合规与知识产权规则独立核查本条举报。举报人身份与联系信息严格保密，绝不向被举报商户披露。',
    returnHomeCta: '返回站点首页',
    submitAnotherCta: '再次提交合规举报',
    categories: {
      COUNTERFEIT: '仿冒品或未经授权的复制商品',
      PROHIBITED_GOODS: '违禁或非法商品',
      EXPORT_CONTROLLED: '出口管制或受制裁物项',
      FRAUD: '欺诈或虚假商业陈述',
      COPYRIGHT: '著作权侵权',
      TRADEMARK: '商标侵权',
      IMPERSONATION: '冒用其他企业或品牌身份',
      OTHER: '其他合规问题',
    },
  },
  'zh-TW': {
    eyebrowCompliance: '平台信任與安全合規受理管道',
    eyebrowReceipt: '合規檢舉電子受理憑據',
    formBadge: '平台獨立審核佇列',
    validationBadge: '待修正欄位',
    receiptBadge: '已完成立案登錄',
    formTitle: '檢舉此網站之合規或違規事項',
    validationTitle: '請先核對並修正標示之檢舉欄位',
    receiptTitle: '合規檢舉已完成受理',
    formIntro: '若您發現此網站涉及智慧財產權侵害、違禁商品、出口管制受限品項或不實商業資訊，請提交具體事證予平台信任與安全團隊獨立審理。',
    targetSiteLabel: '受檢舉網站網址',
    categoryLabel: '合規檢舉類別',
    categoryPlaceholder: '請選擇檢舉類別',
    categoryError: '請自 8 項合規檢舉類別中擇一選取。',
    detailsLabel: '違規具體情形敘述',
    detailsHint: '請填寫不得少於 10 個字元（上限 500 個字元）之違規頁面、型號或具體事證；請勿輸入信用卡號或密碼。',
    detailsPlaceholder: '請敘明涉及違規之商品頁面、權利證明依據或不實資訊內容…',
    detailsError: '違規具體情形敘述不得少於 10 個字元（上限 500 個字元），請補充填寫。',
    emailLabel: '檢舉人聯絡電子郵件信箱',
    optionalBadge: '選填',
    emailHint: '僅於您同意平台信任與安全團隊於必要時向您查證補充資訊時填寫。',
    emailPlaceholder: 'compliance@company.example',
    emailError: '請輸入有效之電子郵件信箱格式（例如 name@company.example），或將此選填欄位留空。',
    verificationLegend: '同源防濫用安全檢核',
    verificationSlotDesc: '採用同源無追蹤防濫用安全憑證槽位保護，不載入任何第三方追蹤指令碼。',
    verificationError: '請先完成同源安全檢核後再送出檢舉表單。',
    errorSummaryHeading: '檢舉表單尚未送出，請修正下列標示欄位（您原先填寫之草稿內容皆已完整保留）：',
    submitCta: '送出合規檢舉',
    cancelReturnCta: '返回原瀏覽頁面',
    receiptStatusPrefix: '您的合規檢舉已完成立案登錄，遮罩保護回執代碼為',
    receiptCodeLabel: '遮罩保護回執代碼',
    receiptCategoryLabel: '檢舉類別摘要',
    receiptReceivedAtLabel: '平台立案登錄時刻',
    receiptDefaultReceivedAt: '已排入平台信任與安全審核佇列（UTC）',
    trustSafetyHeading: '平台信任與安全專責單位審理須知',
    trustSafetyBody: '平台信任與安全專責單位將依循跨境貿易合規與智慧財產權規範獨立審理此案。檢舉人身分與聯絡資料全程嚴格保密，絕不向受檢舉商戶揭露。',
    returnHomeCta: '返回網站主頁',
    submitAnotherCta: '另行提交新檢舉案',
    categories: {
      COUNTERFEIT: '仿冒品或未經授權之複製商品',
      PROHIBITED_GOODS: '違禁或非法商品',
      EXPORT_CONTROLLED: '出口管制或受制裁物項',
      FRAUD: '詐欺或虛假商業陳述',
      COPYRIGHT: '著作權侵權',
      TRADEMARK: '商標侵權',
      IMPERSONATION: '冒用其他企業或品牌身分',
      OTHER: '其他合規問題',
    },
  },
  ar: {
    eyebrowCompliance: 'بوابة الثقة والأمان والامتثال للمنصة',
    eyebrowReceipt: 'تأكيد استلام بلاغ الامتثال',
    formBadge: 'مراجعة مستقلة وسرية',
    validationBadge: 'يرجى مراجعة الحقول',
    receiptBadge: 'تم تسجيل البلاغ',
    formTitle: 'الإبلاغ عن مخاوف الامتثال أو إساءة الاستخدام',
    validationTitle: 'يرجى مراجعة الحقول المطلوبة قبل الإرسال',
    receiptTitle: 'تم استلام بلاغ الامتثال بنجاح',
    formIntro: 'أرسل بلاغاً موضوعياً بشأن الامتثال أو الملكية الفكرية أو السلع المحظورة لهذا المتجر. تُوجّه البلاغات مباشرة إلى فريق الثقة والأمان بالمنصة.',
    targetSiteLabel: 'المتجر المُبلّغ عنه',
    categoryLabel: 'فئة بلاغ الامتثال',
    categoryPlaceholder: 'اختر فئة الامتثال',
    categoryError: 'يرجى اختيار فئة واحدة من فئات الامتثال الثماني.',
    detailsLabel: 'تفاصيل المخالفة والسياق',
    detailsHint: 'أدخل من 10 إلى 500 حرف لوصف الصفحة أو المنتج المخالف. لا تُدخل أرقام البطاقات البنكية أو كلمات المرور.',
    detailsPlaceholder: 'صف الصفحة أو المنتج أو الادعاء المخالف لسياسات الامتثال...',
    detailsError: 'يرجى إدخال 10 أحرف على الأقل في تفاصيل المخالفة (الحد الأقصى 500 حرف).',
    emailLabel: 'البريد الإلكتروني للتواصل',
    optionalBadge: 'اختياري',
    emailHint: 'أدخل بريدك الإلكتروني فقط إذا كنت ترغب في تواصل فريق الثقة والأمان معك عند الحاجة.',
    emailPlaceholder: 'compliance@company.example',
    emailError: 'يرجى إدخال عنوان بريد إلكتروني صالح أو ترك هذا الحقل الاختياري فارغاً.',
    verificationLegend: 'التحقق الأمني من نفس المصدر',
    verificationSlotDesc: 'محمي بتحقق أمني من نفس المصدر ضد الإساءة دون ملفات تعريف ارتباط تتبعية أو نصوص خارجية.',
    verificationError: 'يرجى إكمال التحقق الأمني قبل إرسال البلاغ.',
    errorSummaryHeading: 'لم يتم إرسال البلاغ بعد. يرجى مراجعة الحقول الموضحة أدناه:',
    submitCta: 'إرسال بلاغ الامتثال',
    cancelReturnCta: 'العودة إلى المتجر',
    receiptStatusPrefix: 'تم تسجيل بلاغ الامتثال الخاص بك برمز الإيصال المحمي',
    receiptCodeLabel: 'رمز إيصال البلاغ المحمي',
    receiptCategoryLabel: 'ملخص فئة البلاغ',
    receiptReceivedAtLabel: 'وقت الاستلام',
    receiptDefaultReceivedAt: 'مسجل في قائمة مراجعة الثقة والأمان (UTC)',
    trustSafetyHeading: 'إشعار معالجة فريق الثقة والأمان بالمنصة',
    trustSafetyBody: 'يراجع فريق الثقة والأمان بالمنصة كل بلاغ باستقلالية تامة وفق سياسات الامتثال التجاري، ولا يتم الكشف عن هوية المُبلّغ للتاجر مطلقاً.',
    returnHomeCta: 'العودة إلى الصفحة الرئيسية',
    submitAnotherCta: 'إرسال بلاغ امتثال آخر',
    categories: {
      COUNTERFEIT: 'سلع مقلدة أو نسخ غير مصرح بها',
      PROHIBITED_GOODS: 'سلع محظورة أو غير قانونية',
      EXPORT_CONTROLLED: 'سلع خاضعة لرقابة التصدير أو العقوبات',
      FRAUD: 'إدراج تجاري احتيالي أو مضلل',
      COPYRIGHT: 'انتهاك حقوق الطبع والنشر',
      TRADEMARK: 'انتهاك العلامات التجارية',
      IMPERSONATION: 'انتحال هوية شركة أو علامة تجارية أخرى',
      OTHER: 'مخاوف امتثال أخرى',
    },
  },
}

const VALID_CATEGORY_SET = new Set<string>(BUYER_REPORT_CATEGORIES)
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ANY_UUID_GLOBAL_RE = /\s*\(?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)?/gi
const ANY_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const PREMASKED_SHORT_CODE_RE = /^RPT-[A-F0-9]{4}-[A-F0-9]{4}$/
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DISALLOWED_API_PATH_RE = /(?:^|https?:\/\/[^/]+)\/_api(?:\/|$|\?|#)|^_api(?:\/|$|\?|#)/i

export function getBuyerReportCopy(locale: SiteLocale): BuyerReportCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return REPORT_COPY[locale]
  }
  return REPORT_COPY.en
}

export function getBuyerReportCategoryLabel(category: BuyerReportCategory, locale: SiteLocale): string {
  const copy = getBuyerReportCopy(locale)
  return copy.categories[category]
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

function decodeBasicHtmlEntities(raw: string): string {
  return raw
    .replace(/&#x2f;/gi, '/')
    .replace(/&#47;/g, '/')
    .replace(/&amp;/gi, '&')
}

/**
 * 生成本地化买家举报页路径（如 `/report`、`/zh-CN/report`、`/zh-TW/report`、`/ar/report`）。
 */
export function buildLocalizedBuyerReportHref(locale: SiteLocale, defaultLocale: SiteLocale = 'en'): string {
  return locale === defaultLocale ? '/report' : `/${locale}/report`
}

/**
 * 生成本地化买家站点首页路径（如 `/`、`/zh-CN`、`/zh-TW`、`/ar`）。
 */
export function buildLocalizedBuyerHomeHref(locale: SiteLocale, defaultLocale: SiteLocale = 'en'): string {
  return locale === defaultLocale ? '/' : `/${locale}`
}

/**
 * 买家举报页导航链接净化器（硬拦截任何指向 `/_api/*` 的历史死链、协议相对外链与伪协议）。
 */
export function sanitizeBuyerReportNavHref(rawHref: string | undefined, fallbackHref = '/report'): string {
  const safeFallback = !fallbackHref || DISALLOWED_API_PATH_RE.test(fallbackHref.trim()) ? '/report' : fallbackHref.trim()
  if (!rawHref || typeof rawHref !== 'string') return safeFallback

  const trimmed = decodeBasicHtmlEntities(rawHref).trim()
  if (!trimmed) return safeFallback
  if (DISALLOWED_API_PATH_RE.test(trimmed)) return safeFallback

  if (trimmed.startsWith('#') && trimmed.length > 1) {
    return trimmed
  }

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed
  }

  if (/^mailto:[^\s/?#]+@[^\s/?#]+$/i.test(trimmed)) {
    return trimmed
  }

  return safeFallback
}

/**
 * 全页扫描所有 `<a href="...">` 标签，返回任何违规指向 `/_api/*` 的链接集合（用于死链硬断言）。
 */
export function scanDisallowedApiAnchorHrefs(html: string): readonly string[] {
  const anchorTags = html.match(/<a\b[^>]*>/gi) ?? []
  const offending: string[] = []
  for (const tag of anchorTags) {
    const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const rawHref = match?.[1] ?? match?.[2] ?? match?.[3] ?? ''
    const decoded = decodeBasicHtmlEntities(rawHref).trim()
    if (DISALLOWED_API_PATH_RE.test(decoded)) {
      offending.push(rawHref)
    }
  }
  return offending
}

/**
 * 规范化或确定性派生合法 36 位 UUID v4（对齐 `acceptFooterReportInDb` 的严格 UUID v4 校验）。
 */
export function normalizeBuyerReportSubmissionUuid(rawSubmissionId: string | undefined, seed = 'buyer-report-submission'): string {
  const trimmed = typeof rawSubmissionId === 'string' ? rawSubmissionId.trim() : ''
  if (UUID_V4_RE.test(trimmed)) {
    return trimmed.toLowerCase()
  }
  const digest = createHash('sha256').update(`buyer-report-submission-v4:${trimmed}:${seed}`, 'utf8').digest('hex')
  const variantNibble = ((Number.parseInt(digest[16] ?? '8', 16) & 0x3) | 0x8).toString(16)
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-${variantNibble}${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

/**
 * 将 36 位原始 UUID 或任意提交标识确定性脱敏为 `RPT-XXXX-XXXX` 短码，绝不暴露原始 UUID 或其分段。
 */
export function maskBuyerReportReceiptCode(rawReceiptOrUuid: string | undefined): string {
  const trimmed = typeof rawReceiptOrUuid === 'string' ? rawReceiptOrUuid.trim() : ''
  if (!trimmed) {
    return 'RPT-0000-0000'
  }
  if (PREMASKED_SHORT_CODE_RE.test(trimmed) && !ANY_UUID_TEST_RE.test(trimmed)) {
    return trimmed.toUpperCase()
  }

  const normalized = trimmed.toLowerCase()
  const rawSegments = normalized.split(/[^a-z0-9]+/).filter((seg) => seg.length >= 4)
  const digest = createHash('sha256').update(`buyer-report-receipt-mask:v1:${normalized}`, 'utf8').digest('hex').toUpperCase()

  for (let offset = 0; offset <= 48; offset += 8) {
    const partA = digest.slice(offset, offset + 4)
    const partB = digest.slice(offset + 4, offset + 8)
    const candidate = `${partA}-${partB}`.toLowerCase()
    const collidesWithRaw = rawSegments.some((seg) => candidate.includes(seg) || seg.includes(partA.toLowerCase()) || seg.includes(partB.toLowerCase()))
    if (!collidesWithRaw) {
      return `RPT-${partA}-${partB}`
    }
  }

  return `RPT-${digest.slice(0, 4)}-${digest.slice(4, 8)}`
}

function sanitizeCanonicalSiteDisplay(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return `${parsed.origin}/`
    }
  } catch {
    // 回退到安全域名占位，绝不回显恶意脚本载荷
  }
  return 'https://storefront.invalid/'
}

function redactEmbeddedUuids(raw: string): string {
  return raw.replace(ANY_UUID_GLOBAL_RE, '').trim()
}

function isValidReportCategory(value: unknown): value is BuyerReportCategory {
  return typeof value === 'string' && VALID_CATEGORY_SET.has(value)
}

interface ResolvedFieldErrors {
  readonly category?: string
  readonly details?: string
  readonly reporterEmail?: string
  readonly verificationToken?: string
  readonly summaryHeading: string
}

function resolveValidationFieldErrors(
  state: BuyerReportCanonicalState,
  copy: BuyerReportCopy,
  draft: BuyerReportDraftValues | undefined,
  explicit: BuyerReportValidationErrors | undefined,
): ResolvedFieldErrors | null {
  if (state !== 'validation_error') return null

  const resolveMsg = (flagOrMsg: boolean | string | undefined, fallbackMsg: string, inferredInvalid: boolean): string | undefined => {
    if (typeof flagOrMsg === 'string' && flagOrMsg.trim().length > 0) {
      return redactEmbeddedUuids(flagOrMsg.trim())
    }
    if (flagOrMsg === true) return fallbackMsg
    if (flagOrMsg === false) return undefined
    return inferredInvalid ? fallbackMsg : undefined
  }

  const hasValidCategory = isValidReportCategory(draft?.category)
  const trimmedDetails = (draft?.details ?? '').trim()
  const detailsInvalid = trimmedDetails.length < 10 || trimmedDetails.length > 500
  const trimmedEmail = (draft?.reporterEmail ?? '').trim()
  const emailInvalid = trimmedEmail.length > 0 && (!BASIC_EMAIL_RE.test(trimmedEmail) || trimmedEmail.length > 320)

  const category = resolveMsg(explicit?.category, copy.categoryError, !hasValidCategory)
  const details = resolveMsg(explicit?.details, copy.detailsError, detailsInvalid)
  const reporterEmail = resolveMsg(explicit?.reporterEmail, copy.emailError, emailInvalid)
  const verificationToken = resolveMsg(explicit?.verificationToken, copy.verificationError, false)

  // 若调用方进入 validation_error 但未指定具体字段且草稿看似完整，默认提示检查说明字段以确保至少有一项可定位的字段级无障碍提示
  const ensuredDetails = !category && !details && !reporterEmail && !verificationToken ? copy.detailsError : details
  const summaryHeading =
    typeof explicit?.formSummary === 'string' && explicit.formSummary.trim().length > 0
      ? redactEmbeddedUuids(explicit.formSummary.trim())
      : copy.errorSummaryHeading

  return {
    ...(category ? { category } : {}),
    ...(ensuredDetails ? { details: ensuredDetails } : {}),
    ...(reporterEmail ? { reporterEmail } : {}),
    ...(verificationToken ? { verificationToken } : {}),
    summaryHeading,
  }
}

// 组件专属样式：严格采用 Tokens v2 CSS 变量（零硬编码十六进制色值、零 100vw、>=44px 触控目标、CSS 逻辑属性与 :user-invalid 同步）。
const REPORT_PAGE_EXTRA_CSS = [
  '/* buyer-report-form-receipt-css-start */',
  '.visually-hidden:where(:not(:focus-within, :active)) {',
  '  position: absolute !important;',
  '  clip-path: inset(50%) !important;',
  '  overflow: hidden !important;',
  '  inline-size: 1px !important;',
  '  block-size: 1px !important;',
  '  margin: -1px !important;',
  '  padding: 0 !important;',
  '  border: 0 !important;',
  '  white-space: nowrap !important;',
  '}',
  '.bt-report-root {',
  '  display: grid;',
  '  gap: 1.25rem;',
  '  min-inline-size: 0;',
  '  container: buyer-report / inline-size;',
  '}',
  '.bt-report-card {',
  '  inline-size: 100%;',
  '  max-inline-size: 46rem;',
  '  margin-inline: auto;',
  '  min-inline-size: 0;',
  '  overflow-wrap: anywhere;',
  '}',
  '.bt-report-card :is(h1, h2, h3) { text-wrap: balance; }',
  '.bt-report-target-bar {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  align-items: center;',
  '  justify-content: space-between;',
  '  gap: 0.5rem 1rem;',
  '  padding-block: 0.75rem;',
  '  padding-inline: 1rem;',
  '  margin-block: 1rem 1.25rem;',
  '  border: 1px solid var(--bt-border);',
  '  border-radius: var(--bt-radius-sm);',
  '  background: var(--bt-surface-alt);',
  '}',
  '.bt-report-optional {',
  '  font-weight: 500;',
  '  font-size: 0.84rem;',
  '  color: var(--bt-text-muted);',
  '}',
  '.bt-report-card :is(input, select, textarea) {',
  '  font: inherit;',
  '  font-size: max(1rem, 1em);',
  '  min-block-size: var(--bt-target-min, 44px);',
  '}',
  '.bt-report-card textarea {',
  '  min-block-size: 7.5rem;',
  '  resize: vertical;',
  '}',
  '.bt-report-field-error {',
  '  display: none;',
  '  margin: 0;',
  '  font-size: 0.86rem;',
  '  font-weight: 600;',
  '  color: var(--bt-danger);',
  '}',
  '.bt-report-card :is(:user-invalid, .user-invalid-fallback) {',
  '  border-color: var(--bt-danger);',
  '  background: var(--bt-danger-bg);',
  '}',
  '.bt-report-card :is(:user-invalid, .user-invalid-fallback) ~ .bt-report-field-error,',
  '.bt-report-field-error[data-error-active="true"] {',
  '  display: block;',
  '}',
  '.bt-report-verify-fieldset {',
  '  border: 1px solid var(--bt-border);',
  '  border-radius: var(--bt-radius-md);',
  '  background: var(--bt-bg);',
  '  padding-block: 0.85rem 1rem;',
  '  padding-inline: 1rem;',
  '  margin-inline: 0;',
  '  margin-block: 0.5rem 1.15rem;',
  '  min-inline-size: 0;',
  '}',
  '.bt-report-verify-fieldset legend {',
  '  font-size: 0.9rem;',
  '  font-weight: 700;',
  '  padding-inline: 0.35rem;',
  '  color: var(--bt-text);',
  '}',
  '.bt-report-verify-slot {',
  '  display: flex;',
  '  flex-wrap: wrap;',
  '  align-items: center;',
  '  gap: 0.6rem;',
  '  min-block-size: var(--bt-target-min, 44px);',
  '  padding-block: 0.5rem;',
  '  padding-inline: 0.75rem;',
  '  border: 1px dashed var(--bt-border);',
  '  border-radius: var(--bt-radius-sm);',
  '  background: var(--bt-surface);',
  '}',
  '.bt-report-error-list {',
  '  margin-block: 0.5rem 0;',
  '  margin-inline: 0;',
  '  padding-inline-start: 1.25rem;',
  '}',
  '.bt-report-error-list a {',
  '  color: var(--bt-danger);',
  '  font-weight: 600;',
  '  display: inline-flex;',
  '  align-items: center;',
  '  min-block-size: var(--bt-target-min, 44px);',
  '}',
  '@container buyer-report (inline-size >= 38rem) {',
  '  .bt-report-actions-row { flex-direction: row; }',
  '}',
  '.bt-report-root :where(.bt-btn, button) {',
  '  min-block-size: var(--bt-target-min, 44px);',
  '}',
  '@media (prefers-reduced-motion: reduce) {',
  '  .bt-report-root * { transition: none !important; animation: none !important; }',
  '}',
  '/* buyer-report-form-receipt-css-end */',
].join('\n')

function buildAccessibleFormEnhancementInlineJs(): string {
  // 对齐 MWG accessible-error-announcement：将 aria-invalid 与 :user-invalid / invalid 事件精确同步，单礼貌实时区播报，严禁任何外链。
  return [
    '(()=>{',
    `const form=document.getElementById('buyer-report-form');`,
    'if(!form||!document.body)return;',
    `form.querySelectorAll('select option[selected]').forEach(o=>{o.selected=true;});`,
    `let announcer=document.querySelector('[data-report-live-announcer="true"]');`,
    'if(!announcer){',
    `announcer=document.createElement('div');`,
    `announcer.setAttribute('aria-live','polite');`,
    `announcer.setAttribute('data-report-live-announcer','true');`,
    `announcer.className='visually-hidden';`,
    'document.body.append(announcer);',
    '}',
    'let announceTimer;',
    'let announcedField=null;',
    'const flagged=new WeakSet();',
    'const announced=new WeakSet();',
    'const linkError=(el,shown)=>{',
    'const errId=el.dataset?el.dataset.error:"";',
    'if(!errId)return;',
    `const cur=(el.getAttribute('aria-describedby')||'').split(/\\s+/).filter(id=>id&&id!==errId);`,
    'if(shown)cur.push(errId);',
    `if(cur.length)el.setAttribute('aria-describedby',cur.join(' '));`,
    `else el.removeAttribute('aria-describedby');`,
    'const errNode=document.getElementById(errId);',
    `if(errNode){if(shown)errNode.setAttribute('data-error-active','true');else errNode.removeAttribute('data-error-active');}`,
    '};',
    'const matchesUserInvalid=(el)=>{',
    `try{if(typeof el.matches==='function'&&el.matches(':user-invalid'))return true;}catch{}`,
    `return el.classList.contains('user-invalid-fallback');`,
    '};',
    'const announceError=(el)=>{',
    'const errId=el.dataset?el.dataset.error:"";',
    'const errNode=errId?document.getElementById(errId):null;',
    'if(!errNode)return;',
    'clearTimeout(announceTimer);',
    `announcer.textContent='';`,
    'announcedField=el;',
    'const msg=(errNode.textContent||"").replace(/\\s+/g," ").trim();',
    'announceTimer=setTimeout(()=>{announcer.textContent=msg;},350);',
    '};',
    'const syncAria=(el,announce=false,forceInvalid=false)=>{',
    `if(!el||typeof el.matches!=='function'||!el.matches('input, select, textarea'))return;`,
    `if(el.type==='hidden')return;`,
    'const invalid=forceInvalid||matchesUserInvalid(el);',
    'if(invalid){',
    `el.classList.add('user-invalid-fallback');`,
    'if(announce&&!announced.has(el)){announceError(el);announced.add(el);}',
    `el.setAttribute('aria-invalid','true');`,
    'linkError(el,true);',
    'flagged.add(el);',
    `}else if(flagged.has(el)||el.getAttribute('aria-invalid')!=='true'){`,
    `el.classList.remove('user-invalid-fallback');`,
    `el.setAttribute('aria-invalid','false');`,
    'linkError(el,false);',
    'flagged.delete(el);',
    'announced.delete(el);',
    `if(announcedField===el){clearTimeout(announceTimer);announcer.textContent='';}`,
    '}',
    '};',
    `form.addEventListener('blur',e=>{const t=e.target;if(t&&t.validity&&!t.validity.valid&&t.value!==''){syncAria(t,true,true);}else{syncAria(t,true,false);}},true);`,
    `form.addEventListener('change',e=>{const t=e.target;if(t&&t.validity&&!t.validity.valid){syncAria(t,true,true);}else{syncAria(t,true,false);}},true);`,
    `form.addEventListener('input',e=>{const t=e.target;if(t&&t.validity&&t.validity.valid){flagged.add(t);syncAria(t,false,false);}});`,
    `form.addEventListener('invalid',e=>{const t=e.target;announced.add(t);syncAria(t,false,true);},true);`,
    `form.addEventListener('submit',e=>{`,
    `if(typeof form.checkValidity==='function'&&!form.checkValidity()){`,
    'e.preventDefault();',
    `const firstBad=form.querySelector('select:invalid, textarea:invalid, input:invalid');`,
    `if(firstBad&&typeof firstBad.focus==='function')firstBad.focus();`,
    'return;',
    '}',
    `const btn=form.querySelector('button[type="submit"]');`,
    'if(btn)btn.disabled=true;',
    '});',
    '})();',
  ].join('')
}

/**
 * 渲染买家站三语 `/report` 合规举报表单页、校验失败草稿保留页与脱敏回执状态页。
 */
export function renderBuyerReportFormReceiptPage(input: BuyerReportFormReceiptPageInput): RenderedBuyerPageArtifact {
  const defaultLocale: SiteLocale = input.defaultLocale ?? 'en'
  const copy = getBuyerReportCopy(input.locale)
  const rawState: BuyerReportPageStateInput = input.state ?? 'form'
  const canonicalState: BuyerReportCanonicalState = rawState === 'reportok' ? 'receipt' : rawState

  const localizedReportHref = buildLocalizedBuyerReportHref(input.locale, defaultLocale)
  const localizedHomeHref = buildLocalizedBuyerHomeHref(input.locale, defaultLocale)
  const safeSiteUrl = sanitizeCanonicalSiteDisplay(input.canonicalSiteUrl)

  const sanitizedLangSwitchHrefs: Partial<Record<SiteLocale, string>> = {
    en: sanitizeBuyerReportNavHref(input.languageSwitchHrefs?.en, buildLocalizedBuyerReportHref('en', defaultLocale)),
    'zh-CN': sanitizeBuyerReportNavHref(input.languageSwitchHrefs?.['zh-CN'], buildLocalizedBuyerReportHref('zh-CN', defaultLocale)),
    'zh-TW': sanitizeBuyerReportNavHref(input.languageSwitchHrefs?.['zh-TW'], buildLocalizedBuyerReportHref('zh-TW', defaultLocale)),
    ar: sanitizeBuyerReportNavHref(input.languageSwitchHrefs?.ar, buildLocalizedBuyerReportHref('ar', defaultLocale)),
  }

  const safeShell: BuyerPageShellOptions = {
    locale: input.locale,
    themePreset: input.themePreset,
    brandName: redactEmbeddedUuids(input.brandName),
    legalEntityName: redactEmbeddedUuids(input.legalEntityName),
    ...(input.companyAddress ? { companyAddress: redactEmbeddedUuids(input.companyAddress) } : {}),
    ...(input.contactEmail ? { contactEmail: redactEmbeddedUuids(input.contactEmail) } : {}),
    ...(typeof input.basketCount === 'number' ? { basketCount: input.basketCount } : {}),
    includeStickyMobileBar: false,
    reportSiteHref: sanitizeBuyerReportNavHref(input.reportSiteHref, localizedReportHref),
    languageSwitchHrefs: sanitizedLangSwitchHrefs,
  }

  // ============================================================================
  // 1. receipt / reportok：提交成功脱敏回执态（role="status" + aria-live="polite"，零原始 UUID）
  // ============================================================================
  if (canonicalState === 'receipt') {
    const maskedReceiptCode = maskBuyerReportReceiptCode(input.receiptId ?? input.submissionId ?? safeSiteUrl)
    const resolvedCategory: BuyerReportCategory = isValidReportCategory(input.category)
      ? input.category
      : isValidReportCategory(input.draft?.category)
        ? input.draft.category
        : 'OTHER'
    const categorySummaryLabel = getBuyerReportCategoryLabel(resolvedCategory, input.locale)
    const rawReceivedAt = typeof input.receivedAtLabel === 'string' ? redactEmbeddedUuids(input.receivedAtLabel) : ''
    const safeReceivedAt = rawReceivedAt.length > 0 ? rawReceivedAt : copy.receiptDefaultReceivedAt

    const safeHomeHref = sanitizeBuyerReportNavHref(input.homeHref, localizedHomeHref)
    const safeAnotherReportHref = sanitizeBuyerReportNavHref(input.submitAnotherReportHref, localizedReportHref)
    const variantAttr = rawState === 'reportok' ? ' data-report-variant="reportok"' : ''

    const receiptMainHtml = [
      `<div class="bt-report-root" data-buyer-report-root="true" data-report-state="receipt" data-report-receipt="true"${variantAttr}>`,
      `<section id="buyer-report-receipt-card" class="bt-card bt-report-card" aria-labelledby="buyer-report-heading">`,
      `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowReceipt)}</p>`,
      `<div class="bt-chip-row" style="margin-block-start:0">`,
      `<span class="bt-badge bt-badge-success">${escapeHtml(copy.receiptBadge)}</span>`,
      `<span class="bt-badge bt-mono">${escapeHtml(maskedReceiptCode)}</span>`,
      `</div>`,
      `<h1 id="buyer-report-heading" style="margin-block-start:0.65rem">${escapeHtml(copy.receiptTitle)}</h1>`,
      `<div class="bt-alert bt-alert-success" role="status" aria-live="polite" data-report-receipt-status="true">`,
      `<p style="margin:0">${escapeHtml(copy.receiptStatusPrefix)} <strong class="bt-mono" data-report-receipt-code="true">${escapeHtml(maskedReceiptCode)}</strong>.</p>`,
      `</div>`,
      `<dl class="bt-kv-list" style="margin-block:1rem" data-report-receipt-summary="true">`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.receiptCodeLabel)}</dt><dd class="bt-mono" data-receipt-code-value="true">${escapeHtml(maskedReceiptCode)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.receiptCategoryLabel)}</dt><dd data-receipt-category-label="true">${escapeHtml(categorySummaryLabel)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.targetSiteLabel)}</dt><dd class="bt-mono" data-receipt-site-url="true">${escapeHtml(safeSiteUrl)}</dd></div>`,
      `<div class="bt-kv-row"><dt>${escapeHtml(copy.receiptReceivedAtLabel)}</dt><dd class="bt-mono" data-receipt-received-at="true">${escapeHtml(safeReceivedAt)}</dd></div>`,
      `</dl>`,
      `<div class="bt-alert" data-trust-safety-notice="true">`,
      `<strong>${escapeHtml(copy.trustSafetyHeading)}</strong>`,
      `<p style="margin:0.35rem 0 0">${escapeHtml(copy.trustSafetyBody)}</p>`,
      `</div>`,
      `<div class="bt-actions bt-report-actions-row">`,
      `<a class="bt-btn bt-btn-primary" href="${escapeHtml(safeHomeHref)}" data-primary-action="return-storefront-home" data-return-home-link="true">${escapeHtml(copy.returnHomeCta)}</a>`,
      `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(safeAnotherReportHref)}" data-secondary-action="submit-another-report" data-submit-another-report-link="true">${escapeHtml(copy.submitAnotherCta)}</a>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('\n')

    return renderBuyerShellDocument({
      pageId: 'B11_PRIVACY_DSAR',
      figmaNodeId: '237:82041',
      title: copy.receiptTitle,
      description: copy.trustSafetyHeading,
      noindex: true,
      shell: safeShell,
      mainHtml: receiptMainHtml,
      extraCss: REPORT_PAGE_EXTRA_CSS,
    })
  }

  // ============================================================================
  // 2. form / validation_error：三语合规举报表单态与校验失败草稿保留态
  // ============================================================================
  const safeSubmissionUuid = normalizeBuyerReportSubmissionUuid(input.submissionId, safeSiteUrl)
  const selectedCategory: BuyerReportCategory | '' = isValidReportCategory(input.draft?.category)
    ? input.draft.category
    : isValidReportCategory(input.category)
      ? input.category
      : ''
  const draftDetails = typeof input.draft?.details === 'string' ? input.draft.details : ''
  const draftEmail = typeof input.draft?.reporterEmail === 'string' ? input.draft.reporterEmail : ''
  const rawVerifyToken = input.verificationToken ?? input.draft?.verificationToken ?? ''
  const safeVerifyToken = typeof rawVerifyToken === 'string' && rawVerifyToken.length <= 2048 ? rawVerifyToken.trim() : ''
  const safeTurnstileSiteKey =
    typeof input.turnstileSiteKey === 'string' && /^[A-Za-z0-9_-]{4,128}$/.test(input.turnstileSiteKey.trim()) ? input.turnstileSiteKey.trim() : ''

  const fieldErrors = resolveValidationFieldErrors(canonicalState, copy, input.draft, input.validationErrors)
  const isValidationErr = canonicalState === 'validation_error' && fieldErrors !== null
  const safeReturnHref = sanitizeBuyerReportNavHref(input.returnToPageHref ?? input.homeHref, localizedHomeHref)

  const categoryInvalid = Boolean(fieldErrors?.category)
  const detailsInvalid = Boolean(fieldErrors?.details)
  const emailInvalid = Boolean(fieldErrors?.reporterEmail)
  const verifyInvalid = Boolean(fieldErrors?.verificationToken)

  const categoryDescribedByAttr = categoryInvalid ? ' aria-describedby="buyer-report-category-error"' : ''
  const detailsDescribedByIds = detailsInvalid ? 'buyer-report-details-hint buyer-report-details-error' : 'buyer-report-details-hint'
  const emailDescribedByIds = emailInvalid ? 'buyer-report-email-hint buyer-report-email-error' : 'buyer-report-email-hint'
  const verifyDescribedByIds = verifyInvalid ? 'buyer-report-verification-desc buyer-report-verification-error' : 'buyer-report-verification-desc'

  const placeholderSelectedAttr = selectedCategory === '' ? ' selected' : ''
  const categoryOptionsHtml = BUYER_REPORT_CATEGORIES.map((cat) => {
    const selectedAttr = selectedCategory === cat ? ' selected' : ''
    return `<option value="${cat}"${selectedAttr}>${escapeHtml(getBuyerReportCategoryLabel(cat, input.locale))}</option>`
  }).join('\n')

  const errorSummaryLinks: string[] = []
  if (fieldErrors?.category) {
    errorSummaryLinks.push(`<li><a href="#buyer-report-category">${escapeHtml(fieldErrors.category)}</a></li>`)
  }
  if (fieldErrors?.details) {
    errorSummaryLinks.push(`<li><a href="#buyer-report-details">${escapeHtml(fieldErrors.details)}</a></li>`)
  }
  if (fieldErrors?.reporterEmail) {
    errorSummaryLinks.push(`<li><a href="#buyer-report-email">${escapeHtml(fieldErrors.reporterEmail)}</a></li>`)
  }
  if (fieldErrors?.verificationToken) {
    errorSummaryLinks.push(`<li><a href="#buyer-report-verification-slot">${escapeHtml(fieldErrors.verificationToken)}</a></li>`)
  }

  const errorSummaryHtml =
    isValidationErr && fieldErrors
      ? [
          `<div id="buyer-report-error-summary" class="bt-alert bt-alert-danger" role="alert" tabindex="-1" data-report-error-summary="true">`,
          `<strong>${escapeHtml(fieldErrors.summaryHeading)}</strong>`,
          errorSummaryLinks.length > 0 ? `<ul class="bt-report-error-list">${errorSummaryLinks.join('')}</ul>` : '',
          `</div>`,
        ]
          .filter(Boolean)
          .join('\n')
      : ''

  const headingTitle = isValidationErr ? copy.validationTitle : copy.formTitle
  const badgeHtml = isValidationErr
    ? `<span class="bt-badge bt-badge-danger">${escapeHtml(copy.validationBadge)}</span>`
    : `<span class="bt-badge">${escapeHtml(copy.formBadge)}</span>`

  const formMainHtml = [
    `<div class="bt-report-root" data-buyer-report-root="true" data-report-state="${escapeHtml(canonicalState)}">`,
    `<section id="buyer-report-main-card" class="bt-card bt-report-card" aria-labelledby="buyer-report-heading">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.eyebrowCompliance)}</p>`,
    `<div class="bt-chip-row" style="margin-block-start:0">${badgeHtml}</div>`,
    `<h1 id="buyer-report-heading" style="margin-block-start:0.65rem">${escapeHtml(headingTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.formIntro)}</p>`,
    `<div class="bt-report-target-bar" data-reported-site-bar="true">`,
    `<span class="bt-field-hint">${escapeHtml(copy.targetSiteLabel)}</span>`,
    `<strong class="bt-mono">${escapeHtml(safeSiteUrl)}</strong>`,
    `</div>`,
    errorSummaryHtml,
    `<form id="buyer-report-form" method="post" action="/_api/report" aria-labelledby="buyer-report-heading" data-buyer-report-form="true">`,
    `<input type="hidden" name="submissionId" value="${escapeHtml(safeSubmissionUuid)}">`,
    `<div class="bt-field">`,
    `<label for="buyer-report-category">${escapeHtml(copy.categoryLabel)} <span aria-hidden="true">*</span></label>`,
    `<select id="buyer-report-category" name="category" required aria-invalid="${categoryInvalid ? 'true' : 'false'}"${categoryInvalid ? ' class="user-invalid-fallback"' : ''}${categoryDescribedByAttr} data-error="buyer-report-category-error">`,
    `<option value="" disabled${placeholderSelectedAttr}>${escapeHtml(copy.categoryPlaceholder)}</option>`,
    categoryOptionsHtml,
    `</select>`,
    `<p id="buyer-report-category-error" class="bt-report-field-error"${categoryInvalid ? ' data-error-active="true"' : ''} data-field-error="category">${escapeHtml(fieldErrors?.category ?? copy.categoryError)}</p>`,
    `</div>`,
    `<div class="bt-field">`,
    `<label for="buyer-report-details">${escapeHtml(copy.detailsLabel)} <span aria-hidden="true">*</span></label>`,
    `<p id="buyer-report-details-hint" class="bt-field-hint">${escapeHtml(copy.detailsHint)}</p>`,
    `<textarea id="buyer-report-details" name="details" rows="5" minlength="10" maxlength="500" required placeholder="${escapeHtml(copy.detailsPlaceholder)}" aria-invalid="${detailsInvalid ? 'true' : 'false'}"${detailsInvalid ? ' class="user-invalid-fallback"' : ''} aria-describedby="${detailsDescribedByIds}" data-error="buyer-report-details-error">${escapeHtml(draftDetails)}</textarea>`,
    `<p id="buyer-report-details-error" class="bt-report-field-error"${detailsInvalid ? ' data-error-active="true"' : ''} data-field-error="details">${escapeHtml(fieldErrors?.details ?? copy.detailsError)}</p>`,
    `</div>`,
    `<div class="bt-field">`,
    `<label for="buyer-report-email">${escapeHtml(copy.emailLabel)} <span class="bt-report-optional">(${escapeHtml(copy.optionalBadge)})</span></label>`,
    `<p id="buyer-report-email-hint" class="bt-field-hint">${escapeHtml(copy.emailHint)}</p>`,
    `<input type="email" id="buyer-report-email" name="reporterEmail" value="${escapeHtml(draftEmail)}" placeholder="${escapeHtml(copy.emailPlaceholder)}" autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false" inputmode="email" enterkeyhint="done" maxlength="320" aria-invalid="${emailInvalid ? 'true' : 'false'}"${emailInvalid ? ' class="user-invalid-fallback"' : ''} aria-describedby="${emailDescribedByIds}" data-error="buyer-report-email-error">`,
    `<p id="buyer-report-email-error" class="bt-report-field-error"${emailInvalid ? ' data-error-active="true"' : ''} data-field-error="reporterEmail">${escapeHtml(fieldErrors?.reporterEmail ?? copy.emailError)}</p>`,
    `</div>`,
    `<fieldset class="bt-report-verify-fieldset" aria-describedby="${verifyDescribedByIds}" data-human-verification-slot="same-origin">`,
    `<legend>${escapeHtml(copy.verificationLegend)}</legend>`,
    `<div id="buyer-report-verification-slot" class="bt-report-verify-slot" tabindex="-1" data-same-origin-turnstile-slot="true" data-turnstile-action="buyer_report"${safeTurnstileSiteKey ? ` data-sitekey="${escapeHtml(safeTurnstileSiteKey)}"` : ''}>`,
    `<p id="buyer-report-verification-desc" class="bt-field-hint">${escapeHtml(copy.verificationSlotDesc)}</p>`,
    `<input type="hidden" id="buyer-report-turnstile-token" name="cf-turnstile-response" value="${escapeHtml(safeVerifyToken)}" data-verification-token-input="cf-turnstile-response">`,
    `<input type="hidden" id="buyer-report-verification-token" name="verificationToken" value="${escapeHtml(safeVerifyToken)}" data-verification-token-input="verificationToken">`,
    `</div>`,
    `<p id="buyer-report-verification-error" class="bt-report-field-error"${verifyInvalid ? ' data-error-active="true"' : ''} data-field-error="verificationToken">${escapeHtml(fieldErrors?.verificationToken ?? copy.verificationError)}</p>`,
    `</fieldset>`,
    `<div class="bt-actions bt-report-actions-row">`,
    `<button type="submit" class="bt-btn bt-btn-primary" data-primary-action="submit-buyer-report">${escapeHtml(copy.submitCta)}</button>`,
    `<a class="bt-btn bt-btn-secondary" href="${escapeHtml(safeReturnHref)}" data-secondary-action="return-to-storefront">${escapeHtml(copy.cancelReturnCta)}</a>`,
    `</div>`,
    `</form>`,
    `</section>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join('\n')

  return renderBuyerShellDocument({
    pageId: 'B11_PRIVACY_DSAR',
    figmaNodeId: '237:81993',
    title: headingTitle,
    description: copy.formIntro,
    noindex: true,
    shell: safeShell,
    mainHtml: formMainHtml,
    extraCss: REPORT_PAGE_EXTRA_CSS,
    inlineJs: buildAccessibleFormEnhancementInlineJs(),
  })
}
