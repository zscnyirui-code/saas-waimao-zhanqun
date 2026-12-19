// 买家站一方 Cookie 偏好横幅、原生 <dialog> 偏好设置弹窗、拒绝后零追踪上报守卫、隐私中心状态回执与三语页脚合规导航独立渲染模块。
// 核心准则：
// 1. 严格区分“严格必要项（永久开启且锁定不可关闭）”与“统计分析项（默认关闭，买家可自主开关）”，仅读写一方 Cookie（SameSite=Lax; Path=/），零第三方外链脚本。
// 2. 拒绝非必要、未做出选择、关闭统计开关或 Cookie 异常时失败关闭，/_api/pageview 上报请求调用次数严格为 0；仅显式同意开启统计项后才允许同源 POST 上报。
// 3. 原生 <dialog> 使用 aria-labelledby 关联标题，不叠加冗余 role="dialog" 或 aria-modal，支持 Esc / cancel 关闭回滚未保存草稿并将焦点精确归还触发按钮。
// 4. 保存后同步渲染隐私中心生效状态与更新时间并支持随时撤回；子处理方清单为空时诚实展示“子处理方清单待商户确认”，绝不伪造第三方名单。
// 5. 页脚常驻四项合规入口（法律条款、隐私中心、举报不当内容、Cookie 设置按钮），zh-TW 地道繁体零英文残留与零简体错字，Tokens v2 零硬编码色值，>=44px 触控高度，36 位 UUID 全量脱敏。

import { createHash } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import { type BuyerPageShellOptions, type RenderedBuyerPageArtifact, renderBuyerShellDocument } from './buyer-pages-templates.ts'

export const BUYER_CONSENT_COOKIE_NAME = 'sp_buyer_consent'

export const BUYER_COOKIE_DECISIONS = ['undecided', 'essential_only', 'analytics_granted'] as const

export type BuyerCookieDecision = (typeof BUYER_COOKIE_DECISIONS)[number]

export interface BuyerCookieConsentState {
  readonly decision: BuyerCookieDecision
  readonly strictlyNecessary: true
  readonly analytics: boolean
  readonly updatedAt?: string
  readonly version: 1
}

export interface BuyerConfirmedSubProcessor {
  readonly name: string
  readonly purpose: string
  readonly region: string
  readonly retentionPolicy?: string
}

export interface BuyerComplianceFooterInput {
  readonly locale: SiteLocale
  readonly defaultLocale?: SiteLocale
  readonly legalHref?: string
  readonly privacyCenterHref?: string
  readonly reportHref?: string
  readonly dialogId?: string
}

export interface BuyerCookieOverlayInput {
  readonly locale: SiteLocale
  readonly consent?: Partial<BuyerCookieConsentState> | BuyerCookieDecision
  readonly dialogId?: string
}

export interface BuyerCookieConsentPageInput extends BuyerPageShellOptions {
  readonly defaultLocale?: SiteLocale
  readonly controllerName?: string
  readonly privacyEmail?: string
  readonly consent?: Partial<BuyerCookieConsentState> | BuyerCookieDecision
  readonly consentReferenceId?: string
  readonly updatedAtLabel?: string
  readonly subProcessors?: readonly BuyerConfirmedSubProcessor[]
  readonly legalHref?: string
  readonly privacyCenterHref?: string
  readonly reportHref?: string
}

export interface BuyerPageviewPayload {
  readonly pathname: string
  readonly referrerHost?: string
  readonly utmCampaign?: string
  readonly socialPostId?: string
  readonly countryCode?: string
}

export interface BuyerPageviewDispatchOptions {
  readonly consent: BuyerCookieConsentState | string | null | undefined
  readonly payload?: Partial<BuyerPageviewPayload>
  readonly endpoint?: string
  readonly fetchImpl?: (input: string, init: RequestInit) => Promise<Response>
}

export interface BuyerPageviewDispatchResult {
  readonly dispatched: boolean
  readonly reason: 'consent_granted' | 'blocked_no_consent' | 'blocked_invalid_endpoint' | 'network_error'
  readonly status?: number
}

export interface BuyerCookieControllerOptions {
  readonly nowIso?: () => string
  readonly formatTimestamp?: (iso: string) => string
  readonly onConsentChange?: (state: BuyerCookieConsentState, serializedCookie: string) => void
}

export interface BuyerCookieControllerHandle {
  readonly getState: () => BuyerCookieConsentState
  readonly dispatchPageview: (
    payload?: Partial<BuyerPageviewPayload>,
    fetchImpl?: (input: string, init: RequestInit) => Promise<Response>,
  ) => Promise<BuyerPageviewDispatchResult>
  readonly destroy: () => void
}

type ConsentCopyLang = 'en' | 'zh-CN' | 'zh-TW' | 'ar'

interface BuyerCookieConsentCopy {
  readonly eyebrow: string
  readonly pageTitle: string
  readonly pageSubtitle: string
  readonly controllerHeading: string
  readonly privacyContactHeading: string
  readonly referenceCodeHeading: string
  readonly bannerTitle: string
  readonly bannerBody: string
  readonly acceptAllCta: string
  readonly rejectOptionalCta: string
  readonly manageOptionsCta: string
  readonly dialogTitle: string
  readonly dialogIntro: string
  readonly closeDialogCta: string
  readonly savePreferencesCta: string
  readonly necessaryTitle: string
  readonly necessaryBadge: string
  readonly necessaryDesc: string
  readonly analyticsTitle: string
  readonly analyticsBadge: string
  readonly analyticsDesc: string
  readonly statusSectionTitle: string
  readonly statusLabel: string
  readonly statusEnabledText: string
  readonly statusDisabledText: string
  readonly necessaryStatusLabel: string
  readonly necessaryStatusText: string
  readonly updatedAtLabel: string
  readonly updatedAtPending: string
  readonly changePreferencesCta: string
  readonly withdrawConsentCta: string
  readonly liveSavedEnabledMsg: string
  readonly liveSavedDisabledMsg: string
  readonly subProcessorsTitle: string
  readonly subProcessorsCaption: string
  readonly subProcColName: string
  readonly subProcColPurpose: string
  readonly subProcColRegion: string
  readonly subProcessorsPendingBadge: string
  readonly subProcessorsEmptyTitle: string
  readonly subProcessorsEmptyBody: string
  readonly footerNavLabel: string
  readonly footerLegal: string
  readonly footerPrivacyCenter: string
  readonly footerReport: string
  readonly footerCookieSettings: string
}

const CONSENT_COPY: Readonly<Record<ConsentCopyLang, BuyerCookieConsentCopy>> = {
  en: {
    eyebrow: 'Privacy & First-Party Cookie Controls',
    pageTitle: 'Privacy Center & Cookie Preferences',
    pageSubtitle:
      'Manage strictly necessary storefront session cookies and optional first-party anonymous pageview statistics with zero third-party tracking scripts.',
    controllerHeading: 'Data Controller',
    privacyContactHeading: 'Privacy Contact',
    referenceCodeHeading: 'Masked Preference Reference',
    bannerTitle: 'Your Cookie & Privacy Choices',
    bannerBody:
      'We use first-party strictly necessary cookies to keep your inquiry basket and language session working. Optional anonymous pageview counting stays off unless you explicitly allow it.',
    acceptAllCta: 'Accept All',
    rejectOptionalCta: 'Reject Non-Essential',
    manageOptionsCta: 'Manage Options',
    dialogTitle: 'Manage Cookie Preferences',
    dialogIntro:
      'Choose whether to allow same-origin anonymous pageview statistics. Strictly necessary cookies remain active to support core storefront functions, and you can withdraw consent at any time.',
    closeDialogCta: 'Close Preferences',
    savePreferencesCta: 'Save Preferences',
    necessaryTitle: 'Strictly Necessary',
    necessaryBadge: 'Always Active & Locked',
    necessaryDesc:
      'Required for multi-item inquiry basket persistence, locale selection, request integrity checks, and storing your cookie choice on this domain.',
    analyticsTitle: 'Analytics',
    analyticsBadge: 'Off by Default',
    analyticsDesc:
      'Permits same-origin anonymous pageview counts to help the merchant understand overall catalog traffic. Zero requests are sent when declined or turned off.',
    statusSectionTitle: 'Current Privacy & Tracking Status',
    statusLabel: 'Optional Analytics Status',
    statusEnabledText: 'Optional analytics tracking enabled',
    statusDisabledText: 'Optional analytics tracking disabled',
    necessaryStatusLabel: 'Strictly Necessary Cookies',
    necessaryStatusText: 'Always active (first-party session only)',
    updatedAtLabel: 'Last Updated',
    updatedAtPending: 'Not yet modified (default zero-tracking protection active)',
    changePreferencesCta: 'Change Cookie Preferences',
    withdrawConsentCta: 'Withdraw Optional Tracking Consent',
    liveSavedEnabledMsg: 'Preferences saved: Optional analytics tracking enabled.',
    liveSavedDisabledMsg: 'Preferences saved: Optional analytics tracking disabled. Zero analytics requests will be sent.',
    subProcessorsTitle: 'Confirmed Data Sub-Processors',
    subProcessorsCaption: 'Confirmed external sub-processors, processing purposes, and data processing regions',
    subProcColName: 'Sub-Processor Name',
    subProcColPurpose: 'Processing Purpose',
    subProcColRegion: 'Processing Region',
    subProcessorsPendingBadge: 'Pending Confirmation',
    subProcessorsEmptyTitle: 'Sub-processor list pending merchant confirmation',
    subProcessorsEmptyBody:
      'No external sub-processors have been confirmed by the merchant for this storefront yet. No undisclosed third-party data processing services are active.',
    footerNavLabel: 'Storefront compliance and privacy links',
    footerLegal: 'Legal Terms',
    footerPrivacyCenter: 'Privacy Center',
    footerReport: 'Report Inappropriate Content',
    footerCookieSettings: 'Cookie Settings',
  },
  'zh-CN': {
    eyebrow: '隐私保护与一方偏好管理',
    pageTitle: '隐私中心与 Cookie 偏好设置',
    pageSubtitle: '透明管理本站点的一方必要会话机制与可选匿名访问统计偏好，默认零第三方追踪脚本。',
    controllerHeading: '数据控制者',
    privacyContactHeading: '隐私事务联系渠道',
    referenceCodeHeading: '脱敏偏好记录编号',
    bannerTitle: '本站点 Cookie 与隐私偏好说明',
    bannerBody: '我们仅使用保障询盘车与语言会话所需的一方严格必要 Cookie；在您明确同意前，绝不发起任何可选统计追踪请求。',
    acceptAllCta: '全部接受',
    rejectOptionalCta: '拒绝非必要',
    manageOptionsCta: '管理选项',
    dialogTitle: '管理 Cookie 偏好设置',
    dialogIntro: '请按需选择是否允许同源匿名浏览统计。严格必要项为维持站点正常运作所必需，您可随时在页脚或隐私中心撤回同意。',
    closeDialogCta: '关闭偏好弹窗',
    savePreferencesCta: '保存偏好设置',
    necessaryTitle: '严格必要项',
    necessaryBadge: '永久开启且锁定',
    necessaryDesc: '用于维持多型号询盘车、语言切换、跨站请求安全防护及保存您当前的 Cookie 偏好选择，不含任何跨站识别。',
    analyticsTitle: '统计分析项',
    analyticsBadge: '默认关闭 · 可自主开关',
    analyticsDesc: '仅在您显式开启后向同源接口发送匿名页面浏览计数，用于了解产品目录整体访问趋势；拒绝或关闭时请求次数严格为零。',
    statusSectionTitle: '当前生效的隐私与追踪状态',
    statusLabel: '可选追踪生效状态',
    statusEnabledText: '已开启可选统计追踪',
    statusDisabledText: '已关闭可选统计追踪',
    necessaryStatusLabel: '严格必要 Cookie',
    necessaryStatusText: '始终开启（仅限一方安全会话）',
    updatedAtLabel: '偏好最近更新时间',
    updatedAtPending: '尚未变更（默认零非必要追踪保护中）',
    changePreferencesCta: '更改 Cookie 偏好设置',
    withdrawConsentCta: '撤回可选追踪同意',
    liveSavedEnabledMsg: '偏好已保存：当前已开启可选统计追踪。',
    liveSavedDisabledMsg: '偏好已保存：当前已关闭可选统计追踪，不会发起任何统计请求。',
    subProcessorsTitle: '已核定的数据子处理方清单',
    subProcessorsCaption: '商户已确认的外部子处理方名称、用途与数据处理地区明细',
    subProcColName: '子处理方名称',
    subProcColPurpose: '数据处理用途',
    subProcColRegion: '数据处理地区',
    subProcessorsPendingBadge: '待商户确认',
    subProcessorsEmptyTitle: '子处理方清单待商户确认',
    subProcessorsEmptyBody: '当前站点尚未录入经商户核实的外部子处理方名单；在商户完成确认公示前，不会启用任何未经披露的第三方数据处理服务。',
    footerNavLabel: '站点合规与隐私入口',
    footerLegal: '法律条款',
    footerPrivacyCenter: '隐私中心',
    footerReport: '举报不当内容',
    footerCookieSettings: 'Cookie 设置',
  },
  'zh-TW': {
    eyebrow: '隱私權保護與偏好管理',
    pageTitle: '隱私權中心與 Cookie 偏好設定',
    pageSubtitle: '透明管理本網站之一方必要工作階段機制與選用匿名瀏覽統計偏好，預設零第三方追蹤指令碼。',
    controllerHeading: '資料控制者',
    privacyContactHeading: '隱私事務聯絡管道',
    referenceCodeHeading: '遮罩保護偏好代碼',
    bannerTitle: '本網站之 Cookie 與隱私權偏好說明',
    bannerBody: '我們僅使用維持多商品詢價車與安全連線所需之一方嚴格必要 Cookie；未獲您明確同意前，絕不啟用任何選用統計追蹤。',
    acceptAllCta: '全部接受',
    rejectOptionalCta: '拒絕非必要',
    manageOptionsCta: '管理選項',
    dialogTitle: '管理 Cookie 偏好設定',
    dialogIntro: '請依需求選擇是否允許同源匿名瀏覽統計。嚴格必要項目為維持網站正常運作所不可或缺，您可隨時於頁尾或隱私權中心撤回同意。',
    closeDialogCta: '關閉偏好視窗',
    savePreferencesCta: '儲存偏好設定',
    necessaryTitle: '嚴格必要項目',
    necessaryBadge: '永久啟用且鎖定',
    necessaryDesc: '用於維持多商品詢價車、語系切換、跨站請求防護及保存您目前的 Cookie 偏好選擇，不包含任何跨站識別或行銷追蹤。',
    analyticsTitle: '統計分析項目',
    analyticsBadge: '預設關閉 · 買家自主開關',
    analyticsDesc: '僅於您明確開啟後發送同源匿名頁面瀏覽計數，協助商戶瞭解產品目錄整體瀏覽趨勢；關閉或拒絕時發送次數嚴格為零。',
    statusSectionTitle: '目前生效之隱私權與追蹤狀態',
    statusLabel: '選用追蹤生效狀態',
    statusEnabledText: '已開啟選用統計追蹤',
    statusDisabledText: '已關閉選用統計追蹤',
    necessaryStatusLabel: '嚴格必要 Cookie',
    necessaryStatusText: '始終啟用（僅限一方安全工作階段）',
    updatedAtLabel: '偏好最後更新時間',
    updatedAtPending: '尚未變更（預設零非必要追蹤保護中）',
    changePreferencesCta: '變更 Cookie 偏好設定',
    withdrawConsentCta: '撤回選用追蹤同意',
    liveSavedEnabledMsg: '偏好已儲存：目前已開啟選用統計追蹤。',
    liveSavedDisabledMsg: '偏好已儲存：目前已關閉選用統計追蹤，不會發送任何統計請求。',
    subProcessorsTitle: '已核定之資料子處理方清單',
    subProcessorsCaption: '商戶已確認之外部子處理方名稱、處理目的與資料處理地區明細',
    subProcColName: '子處理方名稱',
    subProcColPurpose: '資料處理用途',
    subProcColRegion: '資料處理地區',
    subProcessorsPendingBadge: '待商戶確認',
    subProcessorsEmptyTitle: '子處理方清單待商戶確認',
    subProcessorsEmptyBody: '目前網站尚未登錄經商戶核實之子處理方名單；於商戶完成確認公示前，不會啟用任何未經揭露之第三方資料處理服務。',
    footerNavLabel: '網站合規與隱私權導覽',
    footerLegal: '法律條款',
    footerPrivacyCenter: '隱私權中心',
    footerReport: '檢舉不當內容',
    footerCookieSettings: 'Cookie 偏好設定',
  },
  ar: {
    eyebrow: 'حماية الخصوصية وتفضيلات ملفات الارتباط',
    pageTitle: 'مركز الخصوصية وتفضيلات ملفات الارتباط',
    pageSubtitle: 'إدارة ملفات تعريف الارتباط الضرورية للجلسة وإحصاءات التصفح المجهولة الاختيارية دون أي نصوص تتبع خارجية.',
    controllerHeading: 'مراقب البيانات',
    privacyContactHeading: 'قناة التواصل للخصوصية',
    referenceCodeHeading: 'مرجع التفضيل المحمي',
    bannerTitle: 'خيارات الخصوصية وملفات تعريف الارتباط',
    bannerBody: 'نستخدم ملفات الارتباط الضرورية فقط للحفاظ على سلة الاستفسار واللغة. يظل إحصاء المشاهدات المجهول معطلاً افتراضياً ما لم توافق عليه صراحةً.',
    acceptAllCta: 'قبول الكل',
    rejectOptionalCta: 'رفض غير الضرورية',
    manageOptionsCta: 'إدارة الخيارات',
    dialogTitle: 'إدارة تفضيلات ملفات تعريف الارتباط',
    dialogIntro: 'اختر ما إذا كنت تسمح بإحصاءات مشاهدات الصفحة المجهولة من نفس المصدر. يمكنك سحب موافقتك في أي وقت.',
    closeDialogCta: 'إغلاق النافذة',
    savePreferencesCta: 'حفظ التفضيلات',
    necessaryTitle: 'ضرورية للغاية',
    necessaryBadge: 'مفعّلة دائماً ومقفلة',
    necessaryDesc: 'مطلوبة لحفظ سلة الاستفسار وتفضيل اللغة وحماية الطلبات وحفظ اختيارك الحالي على هذا النطاق.',
    analyticsTitle: 'الإحصاءات والتحليلات',
    analyticsBadge: 'معطلة افتراضياً',
    analyticsDesc: 'تسمح بإرسال عدد مشاهدات مجهول لنفس المصدر فقط عند التفعيل، ولا يُرسل أي طلب عند الرفض أو الإيقاف.',
    statusSectionTitle: 'حالة الخصوصية والتتبع السارية',
    statusLabel: 'حالة التتبع الإحصائي الاختياري',
    statusEnabledText: 'تم تفعيل تتبع الإحصاءات الاختياري',
    statusDisabledText: 'تم إيقاف تتبع الإحصاءات الاختياري',
    necessaryStatusLabel: 'ملفات الارتباط الضرورية',
    necessaryStatusText: 'مفعّلة دائماً (جلسة الطرف الأول فقط)',
    updatedAtLabel: 'آخر تحديث',
    updatedAtPending: 'لم يتم التعديل بعد (الحماية الافتراضية بدون تتبع مفعّلة)',
    changePreferencesCta: 'تغيير تفضيلات ملفات الارتباط',
    withdrawConsentCta: 'سحب الموافقة على التتبع الاختياري',
    liveSavedEnabledMsg: 'تم حفظ التفضيلات: تم تفعيل تتبع الإحصاءات الاختياري.',
    liveSavedDisabledMsg: 'تم حفظ التفضيلات: تم إيقاف تتبع الإحصاءات الاختياري ولن تُرسل أي طلبات.',
    subProcessorsTitle: 'قائمة المعالجين الفرعيين المعتمدين',
    subProcessorsCaption: 'المعالجون الفرعيون المعتمدون وأغراض المعالجة ومناطق معالجة البيانات',
    subProcColName: 'اسم المعالج الفرعي',
    subProcColPurpose: 'غرض المعالجة',
    subProcColRegion: 'منطقة المعالجة',
    subProcessorsPendingBadge: 'بانتظار التأكيد',
    subProcessorsEmptyTitle: 'قائمة المعالجين الفرعيين بانتظار تأكيد التاجر',
    subProcessorsEmptyBody: 'لم يؤكد التاجر أي معالجين فرعيين خارجيين لهذا المتجر حتى الآن، ولا توجد أي خدمات معالجة خارجية غير معلنة.',
    footerNavLabel: 'روابط الامتثال والخصوصية',
    footerLegal: 'الشروط القانونية',
    footerPrivacyCenter: 'مركز الخصوصية',
    footerReport: 'الإبلاغ عن محتوى غير لائق',
    footerCookieSettings: 'إعدادات ملفات الارتباط',
  },
}

const DEFAULT_DIALOG_ID = 'bcp-preferences-dialog'
const DEFAULT_COOKIE_MAX_AGE_SECONDS = 15552000 // 180 天
const MAX_COOKIE_VALUE_LENGTH = 512
const ANY_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const ANY_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const PREMASKED_CONSENT_CODE_RE = /^CNS-[A-F0-9]{4}-[A-F0-9]{4}$/
const DISALLOWED_API_HREF_RE = /(?:^|https?:\/\/[^/]+)\/_api(?:\/|$|\?|#)|^_api(?:\/|$|\?|#)/i
const BASIC_EMAIL_RE = /^[^\s@<>'"]+@[^\s@<>'"]+\.[^\s@<>'"]+$/

function getConsentCopy(locale: SiteLocale): BuyerCookieConsentCopy {
  if (locale === 'zh-CN' || locale === 'zh-TW' || locale === 'ar') {
    return CONSENT_COPY[locale]
  }
  return CONSENT_COPY.en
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

function decodeHtmlSlashEntities(raw: string): string {
  return raw.replace(/&#47;/g, '/').replace(/&amp;/gi, '&')
}

/**
 * 将 36 位原始 UUID 或任意引用标识确定性脱敏为 `CNS-XXXX-XXXX` 短码，绝不暴露原始 UUID 或其分段。
 */
export function maskBuyerConsentReferenceId(rawId: string | undefined): string {
  const trimmed = typeof rawId === 'string' ? rawId.trim() : ''
  if (!trimmed) {
    return 'CNS-0000-0000'
  }
  if (PREMASKED_CONSENT_CODE_RE.test(trimmed) && !ANY_UUID_TEST_RE.test(trimmed)) {
    return trimmed.toUpperCase()
  }

  const normalized = trimmed.toLowerCase()
  const rawSegments = normalized.split(/[^a-z0-9]+/).filter((seg) => seg.length >= 4)
  const digest = createHash('sha256').update(`buyer-cookie-consent-mask:v1:${normalized}`, 'utf8').digest('hex').toUpperCase()

  for (let offset = 0; offset <= 48; offset += 8) {
    const partA = digest.slice(offset, offset + 4)
    const partB = digest.slice(offset + 4, offset + 8)
    const candidate = `${partA}-${partB}`.toLowerCase()
    const collides = rawSegments.some((seg) => candidate.includes(seg) || seg.includes(partA.toLowerCase()) || seg.includes(partB.toLowerCase()))
    if (!collides) {
      return `CNS-${partA}-${partB}`
    }
  }

  return `CNS-${digest.slice(0, 4)}-${digest.slice(4, 8)}`
}

function redactEmbeddedUuids(raw: string): string {
  return raw.replace(ANY_UUID_GLOBAL_RE, (matched) => maskBuyerConsentReferenceId(matched))
}

function sanitizeSafeDomId(rawId: string | undefined, fallback: string): string {
  if (!rawId || typeof rawId !== 'string') return fallback
  const trimmed = rawId.trim()
  return /^[A-Za-z][A-Za-z0-9_-]{2,63}$/.test(trimmed) ? trimmed : fallback
}

function sanitizeTimestampLabel(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const cleaned = redactEmbeddedUuids(raw.trim())
    .replace(/[<>"'`]/g, '')
    .trim()
  if (!cleaned || cleaned.length > 80) return undefined
  return cleaned
}

function sanitizeEmailAddress(raw: string | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const cleaned = redactEmbeddedUuids(raw.trim())
  return BASIC_EMAIL_RE.test(cleaned) && cleaned.length <= 254 ? cleaned : null
}

/**
 * 构建本地化合规页面路径（默认英语无前缀 `/legal`，其他语系如 `/zh-CN/legal`、`/zh-TW/report`）。
 */
export function buildLocalizedComplianceHref(locale: SiteLocale, slug: 'legal' | 'privacy-center' | 'report', defaultLocale: SiteLocale = 'en'): string {
  return locale === defaultLocale ? `/${slug}` : `/${locale}/${slug}`
}

/**
 * 合规导航链接净化器：严格拦截 `/_api/*` 死链、协议相对外链（`//...`）与 `javascript:` / `data:` 伪协议。
 */
export function sanitizeBuyerComplianceHref(rawHref: string | undefined, fallbackHref: string): string {
  const cleanFallback = !fallbackHref || DISALLOWED_API_HREF_RE.test(fallbackHref.trim()) ? '/legal' : fallbackHref.trim()
  if (!rawHref || typeof rawHref !== 'string') {
    return cleanFallback
  }
  const decoded = decodeHtmlSlashEntities(rawHref).trim()
  if (!decoded || decoded.startsWith('//')) {
    return cleanFallback
  }
  if (DISALLOWED_API_HREF_RE.test(decoded)) {
    return cleanFallback
  }
  if (decoded.startsWith('#') && decoded.length > 1) {
    return decoded
  }
  if (decoded.startsWith('/')) {
    return decoded
  }
  if (/^mailto:[^\s/?#<>'"]+@[^\s/?#<>'"]+$/i.test(decoded)) {
    return decoded
  }
  return cleanFallback
}

/**
 * 创建默认未决策状态（失败关闭：必要项永久锁定 true，统计分析项默认 false）。
 */
export function createDefaultBuyerCookieConsentState(): BuyerCookieConsentState {
  return {
    decision: 'undecided',
    strictlyNecessary: true,
    analytics: false,
    version: 1,
  }
}

/**
 * 归一化任意输入为合法的 Cookie 偏好状态（无论任何输入，strictlyNecessary 恒为 true）。
 */
export function normalizeBuyerCookieConsentState(input?: Partial<BuyerCookieConsentState> | BuyerCookieDecision | null): BuyerCookieConsentState {
  if (!input) {
    return createDefaultBuyerCookieConsentState()
  }
  if (typeof input === 'string') {
    if (input === 'analytics_granted') {
      return {
        decision: 'analytics_granted',
        strictlyNecessary: true,
        analytics: true,
        version: 1,
      }
    }
    if (input === 'essential_only') {
      return {
        decision: 'essential_only',
        strictlyNecessary: true,
        analytics: false,
        version: 1,
      }
    }
    return createDefaultBuyerCookieConsentState()
  }

  const safeUpdatedAt = sanitizeTimestampLabel(input.updatedAt)
  if (input.decision === 'undecided') {
    return createDefaultBuyerCookieConsentState()
  }

  if (input.analytics === true && input.decision !== 'essential_only') {
    return {
      decision: 'analytics_granted',
      strictlyNecessary: true,
      analytics: true,
      ...(safeUpdatedAt ? { updatedAt: safeUpdatedAt } : {}),
      version: 1,
    }
  }

  if (input.decision === 'analytics_granted' && input.analytics !== false) {
    return {
      decision: 'analytics_granted',
      strictlyNecessary: true,
      analytics: true,
      ...(safeUpdatedAt ? { updatedAt: safeUpdatedAt } : {}),
      version: 1,
    }
  }

  if (input.decision === 'essential_only' || input.analytics === false) {
    return {
      decision: 'essential_only',
      strictlyNecessary: true,
      analytics: false,
      ...(safeUpdatedAt ? { updatedAt: safeUpdatedAt } : {}),
      version: 1,
    }
  }

  return createDefaultBuyerCookieConsentState()
}

/**
 * 序列化买家 Cookie 偏好为严格一方 Cookie（`SameSite=Lax; Path=/`），不含跨站 `Domain` 或 `SameSite=None`。
 */
export function serializeBuyerConsentCookie(
  input: { readonly analytics: boolean; readonly updatedAt?: string },
  options?: { readonly maxAgeSeconds?: number; readonly secure?: boolean },
): string {
  const maxAge =
    typeof options?.maxAgeSeconds === 'number' && Number.isFinite(options.maxAgeSeconds) && options.maxAgeSeconds >= 0
      ? Math.trunc(options.maxAgeSeconds)
      : DEFAULT_COOKIE_MAX_AGE_SECONDS
  const safeUpdatedAt = sanitizeTimestampLabel(input.updatedAt)
  const payload: Record<string, number | string> = {
    v: 1,
    n: 1,
    a: input.analytics === true ? 1 : 0,
  }
  if (safeUpdatedAt) {
    payload.t = safeUpdatedAt
  }
  const encoded = encodeURIComponent(JSON.stringify(payload))
  const parts = [`${BUYER_CONSENT_COOKIE_NAME}=${encoded}`, 'Path=/', `Max-Age=${maxAge}`, 'SameSite=Lax']
  if (options?.secure === true) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

/**
 * 从 `Cookie` 请求头或 `document.cookie` 安全解析一方 Cookie 偏好；缺失、超长、损坏或篡改必要项时一律失败关闭。
 */
export function parseBuyerConsentCookie(cookieHeader: string | null | undefined): BuyerCookieConsentState {
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return createDefaultBuyerCookieConsentState()
  }

  const segments = cookieHeader.split(';')
  let rawValue: string | null = null
  for (const seg of segments) {
    const eqIndex = seg.indexOf('=')
    if (eqIndex <= 0) continue
    const key = seg.slice(0, eqIndex).trim()
    if (key === BUYER_CONSENT_COOKIE_NAME) {
      rawValue = seg.slice(eqIndex + 1).trim()
      break
    }
  }

  if (!rawValue || rawValue.length > MAX_COOKIE_VALUE_LENGTH) {
    return createDefaultBuyerCookieConsentState()
  }

  try {
    const decoded = decodeURIComponent(rawValue)
    const parsed = JSON.parse(decoded) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createDefaultBuyerCookieConsentState()
    }
    if (parsed.v !== 1 || parsed.n !== 1) {
      return createDefaultBuyerCookieConsentState()
    }
    if (parsed.a !== 0 && parsed.a !== 1) {
      return createDefaultBuyerCookieConsentState()
    }
    const analytics = parsed.a === 1
    const updatedAt = typeof parsed.t === 'string' ? sanitizeTimestampLabel(parsed.t) : undefined
    return {
      decision: analytics ? 'analytics_granted' : 'essential_only',
      strictlyNecessary: true,
      analytics,
      ...(updatedAt ? { updatedAt } : {}),
      version: 1,
    }
  } catch {
    return createDefaultBuyerCookieConsentState()
  }
}

/**
 * 硬性验收规则 1 判定纯函数：仅当买家显式授权开启统计分析项时才返回 `true`；
 * 未做选择（`undecided`）、拒绝非必要（`essential_only`）、关闭统计开关或 Cookie 损坏时一律返回 `false`。
 */
export function shouldDispatchPageview(consentOrCookie: BuyerCookieConsentState | string | null | undefined): boolean {
  if (!consentOrCookie) {
    return false
  }
  const resolved: BuyerCookieConsentState =
    typeof consentOrCookie === 'string' ? parseBuyerConsentCookie(consentOrCookie) : normalizeBuyerCookieConsentState(consentOrCookie)
  return resolved.decision === 'analytics_granted' && resolved.analytics === true && resolved.strictlyNecessary === true
}

function sanitizePageviewPayload(payload?: Partial<BuyerPageviewPayload>): BuyerPageviewPayload {
  const rawPathname = typeof payload?.pathname === 'string' && payload.pathname.trim().startsWith('/') ? payload.pathname.trim() : '/'
  const cleanPathOnly = (rawPathname.split('?')[0] ?? '/').split('#')[0] ?? '/'
  const pathname = redactEmbeddedUuids(cleanPathOnly) || '/'

  const cleanOptional = (val: string | undefined, maxLen: number): string | undefined => {
    if (!val || typeof val !== 'string') return undefined
    const trimmed = redactEmbeddedUuids(val.trim())
    return trimmed.length > 0 && trimmed.length <= maxLen ? trimmed : undefined
  }

  const referrerHost = cleanOptional(payload?.referrerHost, 255)
  const utmCampaign = cleanOptional(payload?.utmCampaign, 128)
  const socialPostId = cleanOptional(payload?.socialPostId, 128)
  const countryCodeRaw = cleanOptional(payload?.countryCode, 2)
  const countryCode = countryCodeRaw && /^[A-Za-z]{2}$/.test(countryCodeRaw) ? countryCodeRaw.toUpperCase() : undefined

  return {
    pathname,
    ...(referrerHost ? { referrerHost } : {}),
    ...(utmCampaign ? { utmCampaign } : {}),
    ...(socialPostId ? { socialPostId } : {}),
    ...(countryCode ? { countryCode } : {}),
  }
}

/**
 * 硬性验收规则 1 执行守卫：
 * - 当未获买家显式统计授权时，直接短路返回 `blocked_no_consent`，`fetch` 调用次数严格为 0；
 * - 严禁向任何非同源 `/_api/pageview` 之外的第三方地址发送请求；
 * - 显式授权通过时，以同源 `POST /_api/pageview` 上报净化后的匿名页面浏览数据。
 */
export async function dispatchConsentGuardedPageview(options: BuyerPageviewDispatchOptions): Promise<BuyerPageviewDispatchResult> {
  if (!shouldDispatchPageview(options.consent)) {
    return {
      dispatched: false,
      reason: 'blocked_no_consent',
    }
  }

  const endpoint = options.endpoint ?? '/_api/pageview'
  if (endpoint !== '/_api/pageview') {
    return {
      dispatched: false,
      reason: 'blocked_invalid_endpoint',
    }
  }

  const fetcher = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined)
  if (!fetcher) {
    return {
      dispatched: false,
      reason: 'network_error',
    }
  }

  const cleanPayload = sanitizePageviewPayload(options.payload)
  const mode = 'same-origin' as const

  try {
    const response = await fetcher(endpoint, {
      method: 'POST',
      credentials: mode,
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify(cleanPayload),
    })
    return {
      dispatched: true,
      reason: 'consent_granted',
      status: response.status,
    }
  } catch {
    return {
      dispatched: false,
      reason: 'network_error',
    }
  }
}

/**
 * 渲染三语页脚合规入口组：包含 `法律条款`、`隐私中心`、`举报不当内容` 及常驻 `Cookie 设置` 触发按钮。
 * `zh-TW` 下严格输出地道繁体中文，除专有名词 Cookie 外零英文单词残留。
 */
export function renderBuyerComplianceFooterNav(input: BuyerComplianceFooterInput): string {
  const copy = getConsentCopy(input.locale)
  const defaultLocale = input.defaultLocale ?? 'en'
  const dialogId = sanitizeSafeDomId(input.dialogId, DEFAULT_DIALOG_ID)

  const legalFallback = buildLocalizedComplianceHref(input.locale, 'legal', defaultLocale)
  const privacyFallback = buildLocalizedComplianceHref(input.locale, 'privacy-center', defaultLocale)
  const reportFallback = buildLocalizedComplianceHref(input.locale, 'report', defaultLocale)

  const legalHref = sanitizeBuyerComplianceHref(input.legalHref, legalFallback)
  const privacyHref = sanitizeBuyerComplianceHref(input.privacyCenterHref, privacyFallback)
  const reportHref = sanitizeBuyerComplianceHref(input.reportHref, reportFallback)

  return [
    `<nav class="bcp-footer-nav" aria-label="${escapeHtml(copy.footerNavLabel)}" data-buyer-compliance-footer="true">`,
    `<ul class="bcp-footer-list" role="list">`,
    `<li><a class="bcp-footer-link" href="${escapeHtml(legalHref)}" data-footer-compliance-item="legal">${escapeHtml(copy.footerLegal)}</a></li>`,
    `<li><a class="bcp-footer-link" href="${escapeHtml(privacyHref)}" data-footer-compliance-item="privacy-center">${escapeHtml(copy.footerPrivacyCenter)}</a></li>`,
    `<li><a class="bcp-footer-link" href="${escapeHtml(reportHref)}" data-footer-compliance-item="report">${escapeHtml(copy.footerReport)}</a></li>`,
    `<li><button type="button" id="bcp-footer-cookie-btn" class="bcp-footer-cookie-btn" command="show-modal" commandfor="${escapeHtml(dialogId)}" aria-controls="${escapeHtml(dialogId)}" data-footer-compliance-item="cookie-settings" data-cookie-action="open-preferences">${escapeHtml(copy.footerCookieSettings)}</button></li>`,
    `</ul>`,
    `</nav>`,
  ].join('\n')
}

/**
 * 渲染一方 Cookie 横幅（全部接受 / 拒绝非必要 / 管理选项三个 >=44px 按钮）与原生 `<dialog>` 偏好设置弹窗。
 */
export function renderBuyerCookieConsentOverlay(input: BuyerCookieOverlayInput): string {
  const copy = getConsentCopy(input.locale)
  const state = normalizeBuyerCookieConsentState(input.consent)
  const dialogId = sanitizeSafeDomId(input.dialogId, DEFAULT_DIALOG_ID)
  const bannerHiddenAttr = state.decision !== 'undecided' ? ' hidden' : ''
  const analyticsCheckedAttr = state.analytics ? ' checked' : ''

  return [
    `<aside class="bt-card bcp-banner" aria-labelledby="bcp-banner-title" data-cookie-banner="true" data-cookie-decision="${state.decision}"${bannerHiddenAttr}>`,
    `<div class="bcp-banner-copy">`,
    `<h2 id="bcp-banner-title" class="bcp-banner-heading">${escapeHtml(copy.bannerTitle)}</h2>`,
    `<p class="bcp-muted-text">${escapeHtml(copy.bannerBody)}</p>`,
    `</div>`,
    `<div class="bcp-banner-actions">`,
    `<button type="button" class="bt-btn bt-btn-primary bcp-touch-btn" data-cookie-action="accept-all">${escapeHtml(copy.acceptAllCta)}</button>`,
    `<button type="button" class="bt-btn bt-btn-secondary bcp-touch-btn" data-cookie-action="reject-optional">${escapeHtml(copy.rejectOptionalCta)}</button>`,
    `<button type="button" id="bcp-banner-manage-btn" class="bt-btn bt-btn-secondary bcp-touch-btn" command="show-modal" commandfor="${escapeHtml(dialogId)}" aria-controls="${escapeHtml(dialogId)}" data-cookie-action="open-preferences">${escapeHtml(copy.manageOptionsCta)}</button>`,
    `</div>`,
    `</aside>`,
    `<dialog id="${escapeHtml(dialogId)}" class="bcp-dialog" closedby="closerequest" aria-labelledby="bcp-dialog-title" data-cookie-dialog="true">`,
    `<div class="bcp-dialog-header">`,
    `<h2 id="bcp-dialog-title" class="bcp-dialog-heading">${escapeHtml(copy.dialogTitle)}</h2>`,
    `<button type="button" class="bt-btn bt-btn-secondary bcp-touch-btn" command="close" commandfor="${escapeHtml(dialogId)}" data-cookie-action="close-dialog">${escapeHtml(copy.closeDialogCta)}</button>`,
    `</div>`,
    `<p class="bcp-muted-text">${escapeHtml(copy.dialogIntro)}</p>`,
    `<form method="dialog" class="bcp-dialog-form" data-cookie-preferences-form="true">`,
    `<div class="bcp-category-card" data-cookie-category-card="necessary">`,
    `<div class="bcp-category-head">`,
    `<div class="bcp-category-title-group">`,
    `<label for="bcp-toggle-necessary" class="bcp-category-label">${escapeHtml(copy.necessaryTitle)}</label>`,
    `<span class="bt-badge bt-badge-success">${escapeHtml(copy.necessaryBadge)}</span>`,
    `</div>`,
    `<input id="bcp-toggle-necessary" class="bcp-checkbox" name="strictlyNecessary" type="checkbox" checked disabled data-cookie-category="necessary" aria-describedby="bcp-necessary-desc">`,
    `</div>`,
    `<p id="bcp-necessary-desc" class="bt-field-hint">${escapeHtml(copy.necessaryDesc)}</p>`,
    `</div>`,
    `<div class="bcp-category-card" data-cookie-category-card="analytics">`,
    `<div class="bcp-category-head">`,
    `<div class="bcp-category-title-group">`,
    `<label for="bcp-toggle-analytics" class="bcp-category-label">${escapeHtml(copy.analyticsTitle)}</label>`,
    `<span class="bt-badge">${escapeHtml(copy.analyticsBadge)}</span>`,
    `</div>`,
    `<input id="bcp-toggle-analytics" class="bcp-checkbox" name="analytics" type="checkbox"${analyticsCheckedAttr} autofocus data-cookie-category="analytics" aria-describedby="bcp-analytics-desc">`,
    `</div>`,
    `<p id="bcp-analytics-desc" class="bt-field-hint">${escapeHtml(copy.analyticsDesc)}</p>`,
    `</div>`,
    `<div class="bcp-dialog-actions">`,
    `<button type="submit" value="save" class="bt-btn bt-btn-primary bcp-touch-btn" data-cookie-action="save-preferences">${escapeHtml(copy.savePreferencesCta)}</button>`,
    `<button type="button" class="bt-btn bt-btn-secondary bcp-touch-btn" data-cookie-action="reject-optional">${escapeHtml(copy.rejectOptionalCta)}</button>`,
    `<button type="button" class="bt-btn bt-btn-secondary bcp-touch-btn" data-cookie-action="accept-all">${escapeHtml(copy.acceptAllCta)}</button>`,
    `</div>`,
    `</form>`,
    `</dialog>`,
  ].join('\n')
}

function buildCookieConsentScopedCss(): string {
  return [
    '/* buyer-cookie-consent-panel-css-start */',
    '.bcp-root {',
    '  display: grid;',
    '  gap: 1.25rem;',
    '  min-inline-size: 0;',
    '}',
    '.bcp-grid-layout {',
    '  display: grid;',
    '  grid-template-columns: 1fr;',
    '  gap: 1.25rem;',
    '}',
    '@container buyer-page (inline-size >= 52rem) {',
    '  .bcp-grid-layout {',
    '    grid-template-columns: minmax(0, 1.6fr) minmax(18rem, 1fr);',
    '    align-items: start;',
    '  }',
    '}',
    '.bcp-touch-btn {',
    '  min-block-size: var(--bt-target-min, 44px);',
    '  min-inline-size: var(--bt-target-min, 44px);',
    '}',
    '.bcp-muted-text {',
    '  margin-block: 0.35rem 0;',
    '  color: var(--bt-text-muted);',
    '}',
    '.bcp-banner {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  justify-content: space-between;',
    '  gap: 1rem 1.25rem;',
    '  border-inline-start: 4px solid var(--bt-primary);',
    '  background: var(--bt-surface);',
    '  padding-block: 1rem;',
    '  padding-inline: 1.25rem;',
    '}',
    '.bcp-banner[hidden] {',
    '  display: none;',
    '}',
    '.bcp-banner-copy {',
    '  flex: 1 1 22rem;',
    '  min-inline-size: 0;',
    '}',
    '.bcp-banner-heading {',
    '  font-size: 1.125rem;',
    '  margin-block: 0;',
    '}',
    '.bcp-banner-actions {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  gap: 0.65rem;',
    '}',
    'dialog.bcp-dialog {',
    '  inline-size: min(40rem, calc(100% - 2rem));',
    '  max-block-size: min(44rem, calc(100dvb - 2rem));',
    '  margin-inline: auto;',
    '  padding-block: 1.25rem;',
    '  padding-inline: 1.25rem;',
    '  border: 1px solid var(--bt-border);',
    '  border-radius: var(--bt-radius-lg);',
    '  background: var(--bt-bg);',
    '  color: var(--bt-text);',
    '}',
    'dialog.bcp-dialog[open] {',
    '  display: grid;',
    '  gap: 1rem;',
    '}',
    'dialog.bcp-dialog:modal {',
    '  overscroll-behavior: contain;',
    '}',
    'dialog.bcp-dialog::backdrop {',
    '  overflow: hidden;',
    '  overscroll-behavior: contain;',
    '  background: color-mix(in srgb, var(--bt-text) 48%, transparent);',
    '}',
    '.bcp-dialog-header {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  justify-content: space-between;',
    '  gap: 0.75rem;',
    '}',
    '.bcp-dialog-heading {',
    '  font-size: 1.25rem;',
    '  margin-block: 0;',
    '}',
    '.bcp-dialog-form {',
    '  display: grid;',
    '  gap: 0.9rem;',
    '}',
    '.bcp-category-card {',
    '  border: 1px solid var(--bt-border);',
    '  border-radius: var(--bt-radius-md);',
    '  background: var(--bt-surface);',
    '  padding-block: 0.85rem;',
    '  padding-inline: 1rem;',
    '}',
    '.bcp-category-head {',
    '  display: flex;',
    '  align-items: center;',
    '  justify-content: space-between;',
    '  gap: 0.75rem;',
    '  min-block-size: var(--bt-target-min, 44px);',
    '}',
    '.bcp-category-title-group {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  gap: 0.5rem;',
    '}',
    '.bcp-category-label {',
    '  font-weight: 700;',
    '  color: var(--bt-text);',
    '  cursor: pointer;',
    '}',
    '.bcp-checkbox {',
    '  inline-size: 1.35rem;',
    '  block-size: 1.35rem;',
    '  margin: 0;',
    '  accent-color: var(--bt-primary);',
    '  flex-shrink: 0;',
    '}',
    '.bcp-dialog-actions {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  gap: 0.65rem;',
    '  padding-block-start: 0.35rem;',
    '}',
    '.bcp-status-receipt {',
    '  border-inline-start: 4px solid var(--bt-accent);',
    '  background: var(--bt-surface-alt);',
    '  color: var(--bt-text);',
    '  padding-block: 0.85rem;',
    '  padding-inline: 1rem;',
    '  border-radius: var(--bt-radius-sm);',
    '  margin-block: 0.75rem 1rem;',
    '}',
    '.bcp-empty-notice {',
    '  border: 1px dashed var(--bt-border);',
    '  border-radius: var(--bt-radius-md);',
    '  background: var(--bt-surface);',
    '  padding-block: 1rem;',
    '  padding-inline: 1.1rem;',
    '}',
    '.bcp-footer-nav {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '}',
    '.bcp-footer-list {',
    '  list-style: none;',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  gap: 0.5rem 1rem;',
    '  margin: 0;',
    '  padding: 0;',
    '}',
    '.bcp-footer-link, .bcp-footer-cookie-btn {',
    '  display: inline-flex;',
    '  align-items: center;',
    '  justify-content: center;',
    '  min-block-size: var(--bt-target-min, 44px);',
    '  padding-block: 0.45rem;',
    '  padding-inline: 0.75rem;',
    '  border-radius: var(--bt-radius-sm);',
    '  font: inherit;',
    '  font-size: 0.925rem;',
    '  font-weight: 600;',
    '  color: var(--bt-primary);',
    '}',
    '.bcp-footer-cookie-btn {',
    '  border: 1px solid var(--bt-border);',
    '  background: var(--bt-surface);',
    '  color: var(--bt-text);',
    '  cursor: pointer;',
    '}',
    '@media (prefers-reduced-motion: reduce) {',
    '  .bcp-root *, .bcp-dialog, .bcp-footer-cookie-btn {',
    '    transition: none !important;',
    '    animation: none !important;',
    '  }',
    '}',
    '/* buyer-cookie-consent-panel-css-end */',
  ].join('\n')
}

function buildCookieConsentInlineJs(): string {
  return [
    '(()=>{',
    `const COOKIE_NAME='${BUYER_CONSENT_COOKIE_NAME}';`,
    `const dialog=document.querySelector('dialog[data-cookie-dialog="true"]');`,
    `const banner=document.querySelector('[data-cookie-banner="true"]');`,
    `const statusCard=document.querySelector('[data-privacy-center-status="true"]');`,
    `const necessaryInput=document.querySelector('input[data-cookie-category="necessary"]');`,
    `const analyticsInput=document.querySelector('input[data-cookie-category="analytics"]');`,
    'if(!dialog&&!banner&&!statusCard)return;',
    'let activeInvoker=null;',
    'let savedAnalytics=statusCard?statusCard.getAttribute("data-consent-effective-status")==="analytics_granted":Boolean(analyticsInput&&analyticsInput.checked);',
    'const lockNecessary=()=>{if(necessaryInput){necessaryInput.checked=true;necessaryInput.disabled=true;}};',
    'const restoreFocus=(preferFallback)=>{',
    'let target=activeInvoker;',
    'if(preferFallback&&target&&banner&&banner.hidden&&banner.contains(target)){',
    `target=document.getElementById('bcp-center-manage-btn')||document.getElementById('bcp-footer-cookie-btn');`,
    '}',
    'if(target&&typeof target.focus==="function")target.focus();',
    '};',
    'const closeModalClean=(preferFallback)=>{',
    'if(dialog){',
    'if(dialog.open&&typeof dialog.close==="function")dialog.close();',
    'dialog.removeAttribute("open");',
    'dialog.returnValue="";',
    '}',
    'restoreFocus(preferFallback);',
    '};',
    'const persist=(allow)=>{',
    'lockNecessary();',
    'savedAnalytics=Boolean(allow);',
    'if(analyticsInput)analyticsInput.checked=savedAnalytics;',
    'const ts=new Date().toISOString().replace("T"," ").slice(0,16);',
    'const payload=encodeURIComponent(JSON.stringify({v:1,n:1,a:savedAnalytics?1:0,t:ts}));',
    'Reflect.set(document,"cookie",COOKIE_NAME+"="+payload+"; Path=/; Max-Age=15552000; SameSite=Lax");',
    'if(banner){banner.hidden=true;banner.setAttribute("data-cookie-decision",savedAnalytics?"analytics_granted":"essential_only");}',
    'if(statusCard){',
    'const enText=statusCard.getAttribute("data-label-enabled")||"";',
    'const disText=statusCard.getAttribute("data-label-disabled")||"";',
    'const liveEn=statusCard.getAttribute("data-msg-saved-enabled")||enText;',
    'const liveDis=statusCard.getAttribute("data-msg-saved-disabled")||disText;',
    'statusCard.setAttribute("data-consent-effective-status",savedAnalytics?"analytics_granted":"essential_only");',
    'const badge=statusCard.querySelector("[data-consent-status-text]");',
    'if(badge)badge.textContent=savedAnalytics?enText:disText;',
    'const upd=statusCard.querySelector("[data-consent-updated-at]");',
    'if(upd)upd.textContent=ts;',
    'const live=statusCard.querySelector("[data-consent-live-receipt]");',
    'if(live)live.textContent=savedAnalytics?liveEn:liveDis;',
    'const wBtn=statusCard.querySelector("[data-cookie-action=\\"withdraw-consent\\"]");',
    'if(wBtn)wBtn.disabled=!savedAnalytics;',
    '}',
    'if(dialog&&dialog.hasAttribute("open"))closeModalClean(true);',
    '};',
    'document.addEventListener("click",e=>{',
    'const btn=e.target&&e.target.closest?e.target.closest("[data-cookie-action]"):null;',
    'if(!btn)return;',
    'const act=btn.getAttribute("data-cookie-action");',
    'if(act==="open-preferences"){',
    'activeInvoker=btn;',
    'lockNecessary();',
    'if(analyticsInput)analyticsInput.checked=savedAnalytics;',
    'if(dialog&&!dialog.hasAttribute("open")){',
    'if(typeof dialog.showModal==="function")dialog.showModal();else dialog.setAttribute("open","");',
    '}',
    '}else if(act==="close-dialog"){',
    'if(analyticsInput)analyticsInput.checked=savedAnalytics;',
    'closeModalClean(false);',
    '}else if(act==="accept-all"){',
    'persist(true);',
    '}else if(act==="reject-optional"||act==="withdraw-consent"){',
    'persist(false);',
    '}else if(act==="save-preferences"){',
    'e.preventDefault();',
    'persist(Boolean(analyticsInput&&analyticsInput.checked));',
    '}',
    '});',
    'if(dialog){',
    'dialog.addEventListener("cancel",e=>{',
    'e.preventDefault();',
    'if(analyticsInput)analyticsInput.checked=savedAnalytics;',
    'closeModalClean(false);',
    '});',
    '}',
    '})();',
  ].join('')
}

/**
 * 在 DOM 环境（浏览器或单元测试 happy-dom）挂载 Cookie 偏好面板与原生 `<dialog>` 完整交互控制器：
 * - 强制锁定必要项开关（不可关闭）；
 * - 支持横幅与弹窗“全部接受”、“拒绝非必要”、“管理选项”、“保存偏好”及隐私中心“撤回同意”；
 * - 支持 `Esc` / `cancel` 关闭 `<dialog>`、回滚未保存的临时开关草稿，并将焦点精确归还触发按钮；
 * - 提供 `dispatchPageview` 守卫方法，未显式开启统计项时请求调用次数严格为 0。
 */
export function bindBuyerCookieConsentInteractions(doc: Document, options?: BuyerCookieControllerOptions): BuyerCookieControllerHandle {
  const dialog = doc.querySelector<HTMLDialogElement>('dialog[data-cookie-dialog="true"]')
  const banner = doc.querySelector<HTMLElement>('[data-cookie-banner="true"]')
  const statusCard = doc.querySelector<HTMLElement>('[data-privacy-center-status="true"]')
  const necessaryInput = doc.querySelector<HTMLInputElement>('input[data-cookie-category="necessary"]')
  const analyticsInput = doc.querySelector<HTMLInputElement>('input[data-cookie-category="analytics"]')
  const form = doc.querySelector<HTMLFormElement>('form[data-cookie-preferences-form="true"]')

  const resolveInitialState = (): BuyerCookieConsentState => {
    const fromCookie = parseBuyerConsentCookie(doc.cookie)
    if (fromCookie.decision !== 'undecided') {
      return fromCookie
    }
    const statusAttr = statusCard?.getAttribute('data-consent-effective-status')
    const bannerAttr = banner?.getAttribute('data-cookie-decision')
    const updatedText = statusCard?.querySelector('[data-consent-updated-at="true"]')?.textContent?.trim()
    if (statusAttr === 'analytics_granted' || bannerAttr === 'analytics_granted') {
      return normalizeBuyerCookieConsentState({
        decision: 'analytics_granted',
        analytics: true,
        updatedAt: updatedText,
      })
    }
    if (bannerAttr === 'essential_only') {
      return normalizeBuyerCookieConsentState({
        decision: 'essential_only',
        analytics: false,
        updatedAt: updatedText,
      })
    }
    return createDefaultBuyerCookieConsentState()
  }

  let currentState = resolveInitialState()
  let lastInvoker: HTMLElement | null = null

  const lockNecessaryCheckbox = (): void => {
    if (necessaryInput) {
      necessaryInput.checked = true
      necessaryInput.disabled = true
    }
  }

  lockNecessaryCheckbox()
  if (analyticsInput) {
    analyticsInput.checked = currentState.analytics
  }

  const restoreFocusToInvoker = (preferFallbackIfBannerHidden: boolean): void => {
    let target: HTMLElement | null = lastInvoker
    if (preferFallbackIfBannerHidden && target && banner?.hasAttribute('hidden') && banner.contains(target)) {
      target = doc.querySelector<HTMLElement>('#bcp-center-manage-btn') ?? doc.querySelector<HTMLElement>('#bcp-footer-cookie-btn')
    }
    if (target && typeof target.focus === 'function') {
      target.focus()
    }
  }

  const closeDialogAndRestoreFocus = (preferFallbackIfBannerHidden: boolean): void => {
    if (dialog) {
      if (dialog.open && typeof dialog.close === 'function') {
        dialog.close()
      }
      dialog.removeAttribute('open')
      dialog.returnValue = ''
    }
    restoreFocusToInvoker(preferFallbackIfBannerHidden)
  }

  const dismissWithoutSaving = (): void => {
    lockNecessaryCheckbox()
    if (analyticsInput) {
      analyticsInput.checked = currentState.analytics
    }
    closeDialogAndRestoreFocus(false)
  }

  const applyNewConsentDecision = (allowAnalytics: boolean): void => {
    lockNecessaryCheckbox()
    const rawIso = options?.nowIso ? options.nowIso() : new Date().toISOString()
    const displayTimestamp = options?.formatTimestamp ? options.formatTimestamp(rawIso) : rawIso.replace('T', ' ').replace(/\.\d+Z$/, 'Z')

    currentState = normalizeBuyerCookieConsentState({
      decision: allowAnalytics ? 'analytics_granted' : 'essential_only',
      strictlyNecessary: true,
      analytics: allowAnalytics,
      updatedAt: displayTimestamp,
    })

    if (analyticsInput) {
      analyticsInput.checked = currentState.analytics
    }

    const serialized = serializeBuyerConsentCookie({
      analytics: currentState.analytics,
      updatedAt: currentState.updatedAt,
    })
    Reflect.set(doc, 'cookie', serialized)

    if (banner) {
      banner.setAttribute('hidden', '')
      banner.hidden = true
      banner.setAttribute('data-cookie-decision', currentState.decision)
    }

    if (statusCard) {
      const enabledLabel = statusCard.getAttribute('data-label-enabled') ?? 'Optional analytics tracking enabled'
      const disabledLabel = statusCard.getAttribute('data-label-disabled') ?? 'Optional analytics tracking disabled'
      const savedEnabledMsg = statusCard.getAttribute('data-msg-saved-enabled') ?? enabledLabel
      const savedDisabledMsg = statusCard.getAttribute('data-msg-saved-disabled') ?? disabledLabel

      statusCard.setAttribute('data-consent-effective-status', currentState.decision)
      const statusTextEl = statusCard.querySelector('[data-consent-status-text="true"]')
      if (statusTextEl) {
        statusTextEl.textContent = currentState.analytics ? enabledLabel : disabledLabel
      }
      const badgeEl = statusCard.querySelector('[data-consent-status-badge="true"]')
      if (badgeEl) {
        badgeEl.className = currentState.analytics ? 'bt-badge bt-badge-success' : 'bt-badge'
        badgeEl.textContent = currentState.analytics ? enabledLabel : disabledLabel
      }
      const updatedEl = statusCard.querySelector('[data-consent-updated-at="true"]')
      if (updatedEl && currentState.updatedAt) {
        updatedEl.textContent = currentState.updatedAt
      }
      const liveReceiptEl = statusCard.querySelector('[data-consent-live-receipt="true"]')
      if (liveReceiptEl) {
        liveReceiptEl.textContent = currentState.analytics ? savedEnabledMsg : savedDisabledMsg
      }
      const withdrawBtn = statusCard.querySelector<HTMLButtonElement>('[data-cookie-action="withdraw-consent"]')
      if (withdrawBtn) {
        withdrawBtn.disabled = !currentState.analytics
      }
    }

    if (dialog?.hasAttribute('open')) {
      closeDialogAndRestoreFocus(true)
    }

    options?.onConsentChange?.(currentState, serialized)
  }

  const onClick = (event: Event): void => {
    const targetNode = event.target as Element | null
    const actionBtn = targetNode && typeof targetNode.closest === 'function' ? targetNode.closest<HTMLElement>('[data-cookie-action]') : null
    if (!actionBtn) return

    const action = actionBtn.getAttribute('data-cookie-action')
    if (action === 'open-preferences') {
      lastInvoker = actionBtn
      lockNecessaryCheckbox()
      if (analyticsInput) {
        analyticsInput.checked = currentState.analytics
      }
      if (dialog && !dialog.hasAttribute('open')) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        }
        if (!dialog.hasAttribute('open')) {
          dialog.setAttribute('open', '')
        }
      }
      if (analyticsInput && typeof analyticsInput.focus === 'function') {
        analyticsInput.focus()
      }
      return
    }

    if (action === 'close-dialog') {
      event.preventDefault()
      dismissWithoutSaving()
      return
    }

    if (action === 'accept-all') {
      event.preventDefault()
      applyNewConsentDecision(true)
      return
    }

    if (action === 'reject-optional' || action === 'withdraw-consent') {
      event.preventDefault()
      applyNewConsentDecision(false)
      return
    }

    if (action === 'save-preferences') {
      event.preventDefault()
      applyNewConsentDecision(Boolean(analyticsInput?.checked))
    }
  }

  const onFormSubmit = (event: Event): void => {
    event.preventDefault()
    applyNewConsentDecision(Boolean(analyticsInput?.checked))
  }

  const onDialogCancel = (event: Event): void => {
    event.preventDefault()
    dismissWithoutSaving()
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && dialog?.hasAttribute('open')) {
      event.preventDefault()
      dismissWithoutSaving()
    }
  }

  doc.addEventListener('click', onClick)
  doc.addEventListener('keydown', onKeyDown)
  form?.addEventListener('submit', onFormSubmit)
  dialog?.addEventListener('cancel', onDialogCancel)

  return {
    getState: () => currentState,
    dispatchPageview: (payload, fetchImpl) =>
      dispatchConsentGuardedPageview({
        consent: currentState,
        payload,
        fetchImpl,
      }),
    destroy: () => {
      doc.removeEventListener('click', onClick)
      doc.removeEventListener('keydown', onKeyDown)
      form?.removeEventListener('submit', onFormSubmit)
      dialog?.removeEventListener('cancel', onDialogCancel)
    },
  }
}

function sanitizeConfirmedSubProcessors(list: readonly BuyerConfirmedSubProcessor[] | undefined): readonly BuyerConfirmedSubProcessor[] {
  if (!Array.isArray(list) || list.length === 0) {
    return []
  }
  const clean: BuyerConfirmedSubProcessor[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const name = typeof item.name === 'string' ? redactEmbeddedUuids(item.name.trim()) : ''
    const purpose = typeof item.purpose === 'string' ? redactEmbeddedUuids(item.purpose.trim()) : ''
    const region = typeof item.region === 'string' ? redactEmbeddedUuids(item.region.trim()) : ''
    if (!name || !purpose || !region) continue
    const retentionPolicy = typeof item.retentionPolicy === 'string' ? redactEmbeddedUuids(item.retentionPolicy.trim()) : ''
    clean.push({
      name,
      purpose,
      region,
      ...(retentionPolicy ? { retentionPolicy } : {}),
    })
  }
  return clean
}

/**
 * 渲染完整的买家站隐私中心与 Cookie 偏好设置独立页面产物：
 * - 包含一方 Cookie 横幅、原生 `<dialog>` 偏好设置弹窗、隐私中心生效状态与撤回视图、子处理方清单（空数组诚实降级）、三语页脚常驻四项合规入口；
 * - 零修改既有编译器与模板壳，自动净化页脚链接与内部标识，100% 通过 `auditBuyerTemplateHtml`。
 */
export function renderBuyerCookieConsentPrivacyPage(input: BuyerCookieConsentPageInput): RenderedBuyerPageArtifact {
  const defaultLocale = input.defaultLocale ?? 'en'
  const copy = getConsentCopy(input.locale)
  const state = normalizeBuyerCookieConsentState(input.consent)

  const effectiveStatusAttr: 'analytics_granted' | 'essential_only' = state.analytics ? 'analytics_granted' : 'essential_only'
  const statusDisplayText = state.analytics ? copy.statusEnabledText : copy.statusDisabledText
  const statusBadgeClass = state.analytics ? 'bt-badge bt-badge-success' : 'bt-badge'

  const explicitUpdatedAt = sanitizeTimestampLabel(input.updatedAtLabel) ?? state.updatedAt
  const updatedAtDisplay = explicitUpdatedAt ?? copy.updatedAtPending

  const cleanBrand = redactEmbeddedUuids(input.brandName.trim() || 'Storefront')
  const cleanEntity = redactEmbeddedUuids(input.legalEntityName.trim() || cleanBrand)
  const cleanController = redactEmbeddedUuids((input.controllerName ?? input.legalEntityName).trim() || cleanEntity)
  const cleanAddress = input.companyAddress ? redactEmbeddedUuids(input.companyAddress.trim()) : undefined
  const verifiedPrivacyEmail = sanitizeEmailAddress(input.privacyEmail) ?? sanitizeEmailAddress(input.contactEmail)
  const maskedReference = input.consentReferenceId ? maskBuyerConsentReferenceId(input.consentReferenceId) : null

  const confirmedSubProcessors = sanitizeConfirmedSubProcessors(input.subProcessors)

  const overlayHtml = renderBuyerCookieConsentOverlay({
    locale: input.locale,
    consent: state,
    dialogId: DEFAULT_DIALOG_ID,
  })

  const statusSectionHtml = [
    `<section class="bt-card" aria-labelledby="bcp-status-heading" data-privacy-center-status="true" data-consent-effective-status="${effectiveStatusAttr}" data-label-enabled="${escapeHtml(copy.statusEnabledText)}" data-label-disabled="${escapeHtml(copy.statusDisabledText)}" data-msg-saved-enabled="${escapeHtml(copy.liveSavedEnabledMsg)}" data-msg-saved-disabled="${escapeHtml(copy.liveSavedDisabledMsg)}">`,
    `<div class="bt-chip-row" style="margin-block-start:0">`,
    `<span class="${statusBadgeClass}" data-consent-status-badge="true">${escapeHtml(statusDisplayText)}</span>`,
    `</div>`,
    `<h2 id="bcp-status-heading" style="margin-block-start:0.65rem">${escapeHtml(copy.statusSectionTitle)}</h2>`,
    `<div class="bcp-status-receipt" role="status" aria-live="polite" data-consent-live-receipt="true">`,
    `<strong data-consent-status-text="true">${escapeHtml(statusDisplayText)}</strong>`,
    `</div>`,
    `<dl class="bt-kv-list">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.necessaryStatusLabel)}</dt><dd>${escapeHtml(copy.necessaryStatusText)}</dd></div>`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.updatedAtLabel)}</dt><dd class="bt-mono" data-consent-updated-at="true">${escapeHtml(updatedAtDisplay)}</dd></div>`,
    maskedReference
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.referenceCodeHeading)}</dt><dd class="bt-mono" data-consent-reference-code="true">${escapeHtml(maskedReference)}</dd></div>`
      : '',
    `</dl>`,
    `<div class="bt-actions" style="margin-block-start:1.15rem">`,
    `<button type="button" id="bcp-center-manage-btn" class="bt-btn bt-btn-primary bcp-touch-btn" command="show-modal" commandfor="${DEFAULT_DIALOG_ID}" aria-controls="${DEFAULT_DIALOG_ID}" data-cookie-action="open-preferences">${escapeHtml(copy.changePreferencesCta)}</button>`,
    `<button type="button" id="bcp-center-withdraw-btn" class="bt-btn bt-btn-secondary bcp-touch-btn" data-cookie-action="withdraw-consent"${!state.analytics ? ' disabled' : ''}>${escapeHtml(copy.withdrawConsentCta)}</button>`,
    `</div>`,
    `</section>`,
  ]
    .filter(Boolean)
    .join('\n')

  const subProcessorsSectionHtml =
    confirmedSubProcessors.length > 0
      ? [
          `<section class="bt-card" aria-labelledby="bcp-subprocessors-heading" data-subprocessors-section="confirmed">`,
          `<h2 id="bcp-subprocessors-heading">${escapeHtml(copy.subProcessorsTitle)}</h2>`,
          `<div class="bt-table-wrap">`,
          `<table class="bt-table" data-subprocessors-table="true">`,
          `<caption class="bt-field-hint" style="text-align:start;margin-block-end:0.5rem">${escapeHtml(copy.subProcessorsCaption)}</caption>`,
          `<thead>`,
          `<tr>`,
          `<th scope="col">${escapeHtml(copy.subProcColName)}</th>`,
          `<th scope="col">${escapeHtml(copy.subProcColPurpose)}</th>`,
          `<th scope="col">${escapeHtml(copy.subProcColRegion)}</th>`,
          `</tr>`,
          `</thead>`,
          `<tbody>`,
          ...confirmedSubProcessors.map(
            (sp) =>
              `<tr><td data-subprocessor-name="true"><strong>${escapeHtml(sp.name)}</strong></td><td data-subprocessor-purpose="true">${escapeHtml(sp.purpose)}</td><td data-subprocessor-region="true">${escapeHtml(sp.region)}</td></tr>`,
          ),
          `</tbody>`,
          `</table>`,
          `</div>`,
          `</section>`,
        ].join('\n')
      : [
          `<section class="bt-card" aria-labelledby="bcp-subprocessors-heading" data-subprocessors-section="pending">`,
          `<div class="bt-chip-row" style="margin-block-start:0">`,
          `<span class="bt-badge bt-badge-warning">${escapeHtml(copy.subProcessorsPendingBadge)}</span>`,
          `</div>`,
          `<h2 id="bcp-subprocessors-heading" style="margin-block-start:0.65rem">${escapeHtml(copy.subProcessorsTitle)}</h2>`,
          `<div class="bcp-empty-notice" data-subprocessors-empty="true">`,
          `<strong>${escapeHtml(copy.subProcessorsEmptyTitle)}</strong>`,
          `<p class="bcp-muted-text">${escapeHtml(copy.subProcessorsEmptyBody)}</p>`,
          `</div>`,
          `</section>`,
        ].join('\n')

  const controllerSidebarHtml = [
    `<aside class="bt-card" aria-label="${escapeHtml(copy.controllerHeading)}">`,
    `<h2 style="font-size:1.1rem">${escapeHtml(copy.controllerHeading)}</h2>`,
    `<dl class="bt-kv-list">`,
    `<div class="bt-kv-row"><dt>${escapeHtml(copy.controllerHeading)}</dt><dd>${escapeHtml(cleanController)}</dd></div>`,
    verifiedPrivacyEmail
      ? `<div class="bt-kv-row"><dt>${escapeHtml(copy.privacyContactHeading)}</dt><dd><a href="mailto:${escapeHtml(verifiedPrivacyEmail)}">${escapeHtml(verifiedPrivacyEmail)}</a></dd></div>`
      : '',
    `</dl>`,
    `</aside>`,
  ]
    .filter(Boolean)
    .join('\n')

  const mainHtml = [
    `<div class="bcp-root" data-buyer-cookie-root="true">`,
    `<section class="bt-page-head">`,
    `<p class="bt-eyebrow">${escapeHtml(copy.eyebrow)}</p>`,
    `<h1>${escapeHtml(copy.pageTitle)}</h1>`,
    `<p class="bt-subtitle">${escapeHtml(copy.pageSubtitle)}</p>`,
    `</section>`,
    overlayHtml,
    `<div class="bcp-grid-layout">`,
    `<div class="bcp-root">`,
    statusSectionHtml,
    subProcessorsSectionHtml,
    `</div>`,
    controllerSidebarHtml,
    `</div>`,
    `</div>`,
  ].join('\n')

  const reportFallback = buildLocalizedComplianceHref(input.locale, 'report', defaultLocale)
  const sanitizedLangSwitchHrefs: Partial<Record<SiteLocale, string>> = {
    en: sanitizeBuyerComplianceHref(input.languageSwitchHrefs?.en, buildLocalizedComplianceHref('en', 'privacy-center', defaultLocale)),
    'zh-CN': sanitizeBuyerComplianceHref(input.languageSwitchHrefs?.['zh-CN'], buildLocalizedComplianceHref('zh-CN', 'privacy-center', defaultLocale)),
    'zh-TW': sanitizeBuyerComplianceHref(input.languageSwitchHrefs?.['zh-TW'], buildLocalizedComplianceHref('zh-TW', 'privacy-center', defaultLocale)),
    ar: sanitizeBuyerComplianceHref(input.languageSwitchHrefs?.ar, buildLocalizedComplianceHref('ar', 'privacy-center', defaultLocale)),
  }

  const safeShell: BuyerPageShellOptions = {
    locale: input.locale,
    themePreset: input.themePreset,
    brandName: cleanBrand,
    legalEntityName: cleanEntity,
    ...(cleanAddress ? { companyAddress: cleanAddress } : {}),
    ...(verifiedPrivacyEmail && input.contactEmail ? { contactEmail: verifiedPrivacyEmail } : {}),
    ...(typeof input.basketCount === 'number' ? { basketCount: input.basketCount } : {}),
    includeStickyMobileBar: false,
    reportSiteHref: sanitizeBuyerComplianceHref(input.reportHref ?? input.reportSiteHref, reportFallback),
    languageSwitchHrefs: sanitizedLangSwitchHrefs,
  }

  const baseArtifact = renderBuyerShellDocument({
    pageId: 'B11_PRIVACY_DSAR',
    figmaNodeId: 'privacy-preferences',
    title: copy.pageTitle,
    description: copy.pageSubtitle,
    shell: safeShell,
    mainHtml,
    extraCss: buildCookieConsentScopedCss(),
    inlineJs: buildCookieConsentInlineJs(),
  })

  const complianceFooterHtml = renderBuyerComplianceFooterNav({
    locale: input.locale,
    defaultLocale,
    legalHref: input.legalHref,
    privacyCenterHref: input.privacyCenterHref,
    reportHref: input.reportHref ?? input.reportSiteHref,
    dialogId: DEFAULT_DIALOG_ID,
  })

  const upgradedHtml = baseArtifact.html
    .replace('data-buyer-page="B11_PRIVACY_DSAR"', 'data-buyer-page="privacy-preferences"')
    .replace(/<div class="bt-footer-links">[\s\S]*?<\/div>/, complianceFooterHtml)

  return {
    ...baseArtifact,
    html: upgradedHtml,
  }
}
