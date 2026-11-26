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
 * 中文按书写系统归到简体或繁体：请求的是这些写法时，对到可用清单里的 zh-CN 或 zh-TW（裁定 R-014、R-034）。
 * 不带书写系统和地区的 zh 按 CLDR 的 likely subtags 归到简体（zh-Hans），不随站点语言清单的顺序变化。
 */
const ZH_BY_SCRIPT: Readonly<Record<string, 'zh-CN' | 'zh-TW'>> = {
  zh: 'zh-CN',
  'zh-hant': 'zh-TW',
  'zh-hk': 'zh-TW',
  'zh-mo': 'zh-TW',
  'zh-hans': 'zh-CN',
  'zh-sg': 'zh-CN',
  'zh-my': 'zh-CN',
}

/**
 * 按“请求的语言 → 可用的语言”挑一个，用于后台语言协商与买家站点的语言回退（C5）。
 * 按偏好的先后逐项去对（RFC 4647 §3.4 Lookup）：对每一项，先精确匹配，再逐段截短（zh-Hant-TW → zh-Hant → zh），
 * 中文再按书写系统归类，最后才找主语言相同的可用语言（en-GB 对到 en-US）；这一项对不上才看下一项。都对不上用兜底。
 * 大小写不敏感，返回可用清单里的写法；空串和通配符 * 跳过。
 */
export function pickLocale<T extends string>(requested: readonly string[], available: readonly T[], fallback: T): T {
  const byLower = new Map<string, T>(available.map((a) => [a.toLowerCase(), a]))
  for (const raw of requested) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim().toLowerCase()
    if (tag === '' || tag === '*') continue
    const parts = tag.split('-')
    for (let n = parts.length; n >= 1; n--) {
      const prefix = parts.slice(0, n).join('-')
      const hit = byLower.get(prefix)
      if (hit) return hit
      const zh = ZH_BY_SCRIPT[prefix]
      const zhHit = zh ? byLower.get(zh.toLowerCase()) : undefined
      if (zhHit) return zhHit
    }
    const sameBase = available.find((a) => a.split('-')[0]?.toLowerCase() === parts[0])
    if (sameBase) return sameBase
  }
  return fallback
}
