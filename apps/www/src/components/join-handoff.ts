// 官网营销页 -> /join 入驻向导 & /join -> 商户工作台 /login 安全参数交接器（UI-WW-01/02/03/04）：
// - 仅允许 http/https 协议的 adminUrl，拒绝 javascript:/data:/开放重定向，并固定落点至真实存在的 /login 路由；
// - 严格以枚举白名单校验套餐（plan）、计费视图（billing）、行业样板（industry）、语言（lang）与来源页（from）；
// - 仅透传格式合法的 invite、白名单枚举上下文与白名单归因参数（utm_* / ref）；
// - 严禁将邮箱、公司名称或其他非白名单字段拼入 URL（隐私保护）；
// - 选填推荐码（所有者 2026-12-18，ADR-0009）：/join?referral= 或 ?ref= 为 8 位推荐码时预填，交接时以 referral 透传。

import { parseIndustry, SIGNUP_INDUSTRIES, type SignupIndustry } from '@platform/core/industries'
import { normalizeJoinReferralCode } from './join-validation'

const INVITE_CODE_RE = /^[A-Za-z0-9-]{6,32}$/

export const SIGNUP_HANDOFF_ALLOWED_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ref'] as const

export const MARKETING_PLAN_IDS = ['starter', 'growth', 'scale'] as const
export const MARKETING_BILLING_CYCLES = ['monthly', 'annual'] as const
/** The website has called small appliances `appliances` since before the other trades; shared links keep working */
const websiteId = (code: SignupIndustry) => (code === 'small_appliance' ? 'appliances' : code)
export const MARKETING_INDUSTRY_IDS: readonly MarketingIndustryId[] = SIGNUP_INDUSTRIES.map(websiteId)

/** The website's value for a trade named by either of its codes; anything else is nothing */
export function toMarketingIndustry(value: unknown): MarketingIndustryId | undefined {
  const code = parseIndustry(typeof value === 'string' ? value.trim() : value)
  return code && websiteId(code)
}
export const MARKETING_HANDOFF_SOURCES = ['pricing', 'rates', 'cases'] as const
export const MARKETING_LOCALES = ['zh-CN', 'en'] as const

export type AttributionParamKey = (typeof SIGNUP_HANDOFF_ALLOWED_PARAMS)[number]
export type MarketingPlanId = (typeof MARKETING_PLAN_IDS)[number]
export type MarketingBillingCycle = (typeof MARKETING_BILLING_CYCLES)[number]
export type MarketingIndustryId = Exclude<SignupIndustry, 'small_appliance'> | 'appliances'
export type MarketingHandoffSource = (typeof MARKETING_HANDOFF_SOURCES)[number]
export type MarketingLocale = (typeof MARKETING_LOCALES)[number]

export type RawSearchParamsInput = URLSearchParams | Readonly<Record<string, string | string[] | undefined>> | string | null | undefined

export interface MarketingJoinHandoffContext {
  readonly plan?: MarketingPlanId
  readonly billing?: MarketingBillingCycle
  readonly industry?: MarketingIndustryId
  readonly lang?: MarketingLocale
  readonly from?: MarketingHandoffSource
}

export interface BuildSignupHandoffOptions {
  readonly inviteCode?: string | null
  readonly locale?: string | null
  readonly searchParams?: RawSearchParamsInput
  readonly plan?: MarketingPlanId | string | null
  readonly billing?: MarketingBillingCycle | string | null
  readonly industry?: MarketingIndustryId | string | null
}

function sanitizeParamValue(raw: string): string {
  const cleaned = raw.trim().slice(0, 120)
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i)
    if (code < 32 || code === 127) return ''
  }
  return cleaned
}

function readRawParam(input: RawSearchParamsInput, key: string): string | undefined {
  if (!input) return undefined
  if (typeof input === 'string') {
    const params = new URLSearchParams(input.startsWith('?') ? input.slice(1) : input)
    return params.get(key) ?? undefined
  }
  if (input instanceof URLSearchParams) {
    return input.get(key) ?? undefined
  }
  const raw = input[key]
  const first = Array.isArray(raw) ? raw[0] : raw
  return typeof first === 'string' ? first : undefined
}

function isAllowedEnum<T extends string>(allowed: readonly T[], candidate: string | null | undefined): candidate is T {
  if (!candidate) return false
  return (allowed as readonly string[]).includes(candidate)
}

function parseSafeAdminOrigin(adminUrl: string): string | null {
  const trimmed = adminUrl.trim()
  if (!trimmed || trimmed.startsWith('//')) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!parsed.hostname) return null
  return parsed.origin
}

/** 将配置的 adminUrl 规范化为安全的 /login 登录入口地址，不合法时返回 null */
export function resolveSafeAdminLoginUrl(adminUrl: string): string | null {
  const origin = parseSafeAdminOrigin(adminUrl)
  if (!origin) return null
  return `${origin}/login`
}

/** 仅提取白名单来源参数（utm_* 与 ref），自动过滤邮箱/公司等敏感或未知键 */
export function pickAttributionParams(input: RawSearchParamsInput): Record<string, string> {
  const result: Record<string, string> = {}
  if (!input) return result

  for (const key of SIGNUP_HANDOFF_ALLOWED_PARAMS) {
    const value = readRawParam(input, key)
    if (value) {
      const clean = sanitizeParamValue(value)
      if (clean) result[key] = clean
    }
  }
  return result
}

/** 读取 /join?referral= 或 ?ref= 中的商户推荐码（referral 优先），只接受规范化后的 8 位推荐码，否则返回 null */
export function parseJoinReferralParam(input: RawSearchParamsInput): string | null {
  return normalizeJoinReferralCode(readRawParam(input, 'referral')) ?? normalizeJoinReferralCode(readRawParam(input, 'ref'))
}

/** 解析来自 /pricing、/rates、/cases 的官网入驻交接参数，非白名单枚举值一律丢弃 */
export function parseMarketingJoinHandoff(input: RawSearchParamsInput): MarketingJoinHandoffContext {
  if (!input) return {}
  const rawPlan = readRawParam(input, 'plan')?.trim()
  const rawBilling = readRawParam(input, 'billing')?.trim()
  // /templates/[slug] links to /join?template=<slug>; the two template slugs are industry ids
  const industry = toMarketingIndustry(readRawParam(input, 'industry') ?? readRawParam(input, 'template'))
  const rawLang = readRawParam(input, 'lang')?.trim()
  const rawFrom = readRawParam(input, 'from')?.trim()

  return {
    ...(isAllowedEnum(MARKETING_PLAN_IDS, rawPlan) ? { plan: rawPlan } : {}),
    ...(isAllowedEnum(MARKETING_BILLING_CYCLES, rawBilling) ? { billing: rawBilling } : {}),
    ...(industry ? { industry } : {}),
    ...(isAllowedEnum(MARKETING_LOCALES, rawLang) ? { lang: rawLang } : {}),
    ...(isAllowedEnum(MARKETING_HANDOFF_SOURCES, rawFrom) ? { from: rawFrom } : {}),
  }
}

/** 判断是否存在至少一项官网营销交接上下文 */
export function hasMarketingJoinHandoff(ctx?: MarketingJoinHandoffContext | null): boolean {
  if (!ctx) return false
  return Boolean(ctx.plan || ctx.billing || ctx.industry || ctx.lang || ctx.from)
}

/** 构造从 /pricing、/rates、/cases 前往 /join 入驻向导的安全相对路径 URL */
export function buildJoinWizardHref(options: MarketingJoinHandoffContext & { readonly searchParams?: RawSearchParamsInput }): string {
  const params = new URLSearchParams()
  if (isAllowedEnum(MARKETING_PLAN_IDS, options.plan)) params.set('plan', options.plan)
  if (isAllowedEnum(MARKETING_BILLING_CYCLES, options.billing)) params.set('billing', options.billing)
  const industry = toMarketingIndustry(options.industry)
  if (industry) params.set('industry', industry)
  if (isAllowedEnum(MARKETING_LOCALES, options.lang)) params.set('lang', options.lang)
  if (isAllowedEnum(MARKETING_HANDOFF_SOURCES, options.from)) params.set('from', options.from)

  const attribution = pickAttributionParams(options.searchParams)
  for (const key of SIGNUP_HANDOFF_ALLOWED_PARAMS) {
    const val = attribution[key]
    if (val) params.set(key, val)
  }

  const qs = params.toString()
  return qs ? `/join?${qs}` : '/join'
}

/**
 * 构造 /join 预检通过后前往商户工作台 /login 的安全交接 URL：
 * - 固定落点 /login（真实受支持路由，不会 404/405）
 * - 仅透传合法格式 invite、白名单 locale（zh-CN/en）、白名单套餐/计费/行业枚举与 utm_* / ref 参数
 * - 永不包含邮箱或公司名称
 */
export function buildSignupHandoffUrl(adminUrl: string, options: BuildSignupHandoffOptions = {}): string | null {
  const baseLogin = resolveSafeAdminLoginUrl(adminUrl)
  if (!baseLogin) return null

  const target = new URL(baseLogin)
  const trimmedInvite = options.inviteCode?.trim() ?? ''
  if (trimmedInvite && INVITE_CODE_RE.test(trimmedInvite)) {
    target.searchParams.set('invite', trimmedInvite)
  }
  // 所有者 2026-12-18（ADR-0009）：选填推荐码规范化后以 referral 传给商户后台，由后台在开户时绑定
  const referral = normalizeJoinReferralCode(trimmedInvite)
  if (referral) {
    target.searchParams.set('referral', referral)
  }

  if (options.locale === 'zh-CN' || options.locale === 'en') {
    target.searchParams.set('locale', options.locale)
  }

  const trimmedPlan = options.plan?.trim()
  if (isAllowedEnum(MARKETING_PLAN_IDS, trimmedPlan)) {
    target.searchParams.set('plan', trimmedPlan)
  }

  const trimmedBilling = options.billing?.trim()
  if (isAllowedEnum(MARKETING_BILLING_CYCLES, trimmedBilling)) {
    target.searchParams.set('billing', trimmedBilling)
  }

  const industry = toMarketingIndustry(options.industry)
  if (industry) {
    target.searchParams.set('industry', industry)
  }

  const attribution = pickAttributionParams(options.searchParams)
  for (const key of SIGNUP_HANDOFF_ALLOWED_PARAMS) {
    const val = attribution[key]
    if (val) target.searchParams.set(key, val)
  }

  return target.toString()
}
