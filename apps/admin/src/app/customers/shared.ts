// 客户页面共用的小工具（不放进 'use server' 文件）
import type { CompanyFilter, Money } from '@/server/crm'

export type SP = Record<string, string | string[] | undefined>
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v) || undefined

export function filterFrom(sp: SP): CompanyFilter & { page: number } {
  const page = Number(one(sp.page) ?? '1')
  return { segment: one(sp.segment), q: one(sp.q), page: Number.isInteger(page) && page > 0 ? page : 1 }
}

export function hrefWith(base: CompanyFilter, patch: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams()
  const merged: Record<string, unknown> = { ...base, ...patch }
  for (const k of ['segment', 'q', 'page']) {
    const v = merged[k]
    if (v === undefined || v === '' || (k === 'page' && v === 1) || (k === 'segment' && v === 'all')) continue
    p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `/customers?${s}` : '/customers'
}

/** 最小货币单位 → 带币种的金额文字；小数位按币种（JPY 0 位、USD 2 位……） */
export function formatMoney(m: Money, locale: string): string {
  const fmt = new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency })
  const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2
  const minor = BigInt(m.amountMinor)
  const scale = 10n ** BigInt(digits)
  // 整数金额不显示 .00（Figma D03/D25 的写法）
  if (minor % scale === 0n) return new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency, maximumFractionDigits: 0 }).format(minor / scale)
  // 即便最小单位是安全整数，浮点除法也可能丢掉末位。用十进制指数让 Intl 精确换算。
  return fmt.format(`${minor}e-${digits}` as Intl.StringNumericLiteral)
}

/** 金额文字 → 最小货币单位（表单输入用）；不合法返回 null */
export function parseMoney(input: string, currency: string): number | null {
  const v = input.trim().replace(/,/g, '')
  if (!/^\d+(\.\d+)?$/.test(v)) return null
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  const [int, frac = ''] = v.split('.')
  if (frac.length > digits) return null
  const n = Number(int) * 10 ** digits + Number((frac + '0'.repeat(digits)).slice(0, digits) || '0')
  return Number.isSafeInteger(n) ? n : null
}
