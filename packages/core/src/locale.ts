// 语言与地区。后台语言（商户看的）与站点语言（买家看的）是两套取值。

/** 后台、通知、帮助的语言：先做简体中文和英文，越南文随越南上线（§7.3） */
export const ADMIN_LOCALES = ['zh-CN', 'en', 'vi'] as const
export type AdminLocale = (typeof ADMIN_LOCALES)[number]
export const DEFAULT_ADMIN_LOCALE: AdminLocale = 'zh-CN'

/**
 * 买家站点可选的语言。数据库 site.locales 的取值与此一致。
 * R1 开英文、简体中文、繁体中文（C5-01）；其余是 R2 的候选（C5-02）和基线脚本里已有的，逐个过评估门槛后开放。
 */
export const SITE_LOCALES = ['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko'] as const
/** 已经开放给商户选的语言 */
export const OPEN_SITE_LOCALES = ['en', 'zh-CN', 'zh-TW'] as const satisfies readonly (typeof SITE_LOCALES)[number][]
export type SiteLocale = (typeof SITE_LOCALES)[number]
export const DEFAULT_SITE_LOCALE: SiteLocale = 'en'

/** 从右向左书写的语言：渲染时要设 dir="rtl" */
export const RTL_LOCALES: readonly SiteLocale[] = ['ar']

export const isAdminLocale = (v: unknown): v is AdminLocale => typeof v === 'string' && (ADMIN_LOCALES as readonly string[]).includes(v)
export const isSiteLocale = (v: unknown): v is SiteLocale => typeof v === 'string' && (SITE_LOCALES as readonly string[]).includes(v)
export const isRtl = (locale: string): boolean => (RTL_LOCALES as readonly string[]).includes(locale)

/** 两位大写的 ISO 3166-1 国家代码 */
export const isCountryCode = (v: unknown): v is string => typeof v === 'string' && /^[A-Z]{2}$/.test(v)

/** 首批开放的商户所在国（决策：越南、马来西亚、新加坡） */
export const LAUNCH_COUNTRIES = ['VN', 'MY', 'SG'] as const

/**
 * 按“请求的语言 → 可用的语言”挑一个：先精确匹配，再按主语言匹配，最后用兜底。
 * 用于后台语言协商与买家站点的语言回退（C5）。
 */
export function pickLocale<T extends string>(requested: readonly string[], available: readonly T[], fallback: T): T {
  for (const r of requested) {
    const exact = available.find((a) => a.toLowerCase() === r.toLowerCase())
    if (exact) return exact
  }
  for (const r of requested) {
    const base = r.split('-')[0]?.toLowerCase()
    const hit = available.find((a) => a.split('-')[0]?.toLowerCase() === base)
    if (hit) return hit
  }
  return fallback
}
