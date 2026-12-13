// 后台、运营台、通知的多语言文案。先做简体中文和英文，越南文随越南上线（方案 §7.3、决策 25）。
// 文案只在 messages/*.json 里；这里提供类型和取用的入口。两种语言的键必须完全一致，tests/ 里有测试守着。
import { type AdminLocale, DEFAULT_ADMIN_LOCALE, pickLocale } from '@platform/core'
import en from '../messages/en.json' with { type: 'json' }
import zhCN from '../messages/zh-CN.json' with { type: 'json' }

/** 已经有完整文案的后台语言 */
export const ENABLED_ADMIN_LOCALES = ['zh-CN', 'en'] as const satisfies readonly AdminLocale[]
export type EnabledAdminLocale = (typeof ENABLED_ADMIN_LOCALES)[number]

export type Messages = typeof zhCN

export const MESSAGES: Record<EnabledAdminLocale, Messages> = { 'zh-CN': zhCN, en }

export const isEnabledAdminLocale = (v: unknown): v is EnabledAdminLocale => typeof v === 'string' && (ENABLED_ADMIN_LOCALES as readonly string[]).includes(v)

/**
 * 决定给这个人看哪种语言：他自己选过的优先，其次是浏览器的偏好，最后是默认的简体中文。
 * acceptLanguage 是请求头 Accept-Language 的原文。
 */
export function negotiateAdminLocale(preferred: string | null | undefined, acceptLanguage: string | null | undefined): EnabledAdminLocale {
  if (isEnabledAdminLocale(preferred)) return preferred
  const requested = (acceptLanguage ?? '')
    .split(',')
    .map((part) => {
      const [tag, q] = part.trim().split(/[ \t]*;[ \t]*q=/i)
      return { tag: tag ?? '', q: q === undefined ? 1 : Number(q) }
    })
    // RFC 4647 §2.1：先验证整个基本语言范围，避免把 en--US 等无效项逐段截短成可用语言。
    .filter((x) => x.q > 0 && x.q <= 1 && /^(?:[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*|\*)$/.test(x.tag))
    .sort((a, b) => b.q - a.q)
    .map((x) => x.tag)
  return pickLocale(requested, ENABLED_ADMIN_LOCALES, DEFAULT_ADMIN_LOCALE as EnabledAdminLocale)
}

/** 把嵌套的文案摊平成“a.b.c → 文字”，测试和导出用 */
export function flattenMessages(messages: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (messages === null || typeof messages !== 'object') return out
  for (const [k, v] of Object.entries(messages)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else Object.assign(out, flattenMessages(v, key))
  }
  return out
}
