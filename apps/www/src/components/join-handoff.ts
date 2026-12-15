// 官网 /join -> 商户工作台安全交接 URL 构造器（I7-WWW-SIGNUP-HANDOFF / UI-WW-03）：
// - 仅允许 http/https 协议的 adminUrl，拒绝 javascript:/data:/开放重定向，并固定落点至真实存在的 /login 路由；
// - 仅透传格式合法的 invite、白名单 locale（zh-CN/en）与白名单归因参数（utm_* / ref）；
// - 严禁将邮箱、公司名称或其他非白名单字段拼入 URL（隐私保护）。

const INVITE_CODE_RE = /^[A-Za-z0-9-]{6,32}$/

export const SIGNUP_HANDOFF_ALLOWED_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ref'] as const

export type AttributionParamKey = (typeof SIGNUP_HANDOFF_ALLOWED_PARAMS)[number]

export type RawSearchParamsInput = URLSearchParams | Readonly<Record<string, string | string[] | undefined>> | string | null | undefined

export interface BuildSignupHandoffOptions {
  readonly inviteCode?: string | null
  readonly locale?: string | null
  readonly searchParams?: RawSearchParamsInput
}

function sanitizeParamValue(raw: string): string {
  const cleaned = raw.trim().slice(0, 120)
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i)
    if (code < 32 || code === 127) return ''
  }
  return cleaned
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

  if (typeof input === 'string') {
    const params = new URLSearchParams(input.startsWith('?') ? input.slice(1) : input)
    for (const key of SIGNUP_HANDOFF_ALLOWED_PARAMS) {
      const value = params.get(key)
      if (value) {
        const clean = sanitizeParamValue(value)
        if (clean) result[key] = clean
      }
    }
    return result
  }

  if (input instanceof URLSearchParams) {
    for (const key of SIGNUP_HANDOFF_ALLOWED_PARAMS) {
      const value = input.get(key)
      if (value) {
        const clean = sanitizeParamValue(value)
        if (clean) result[key] = clean
      }
    }
    return result
  }

  for (const key of SIGNUP_HANDOFF_ALLOWED_PARAMS) {
    const raw = input[key]
    const first = Array.isArray(raw) ? raw[0] : raw
    if (typeof first === 'string') {
      const clean = sanitizeParamValue(first)
      if (clean) result[key] = clean
    }
  }
  return result
}

/**
 * 构造 /join 预检通过后前往商户工作台 /login 的安全交接 URL：
 * - 固定落点 /login（真实受支持路由，不会 404/405）
 * - 仅透传合法格式 invite、白名单 locale（zh-CN/en）与白名单 utm_* / ref 参数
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

  if (options.locale === 'zh-CN' || options.locale === 'en') {
    target.searchParams.set('locale', options.locale)
  }

  const attribution = pickAttributionParams(options.searchParams)
  for (const key of SIGNUP_HANDOFF_ALLOWED_PARAMS) {
    const val = attribution[key]
    if (val) target.searchParams.set(key, val)
  }

  return target.toString()
}
