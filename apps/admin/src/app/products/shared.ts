// 产品页面共用的小工具（不放进 'use server' 文件）
import type { ProductFilter } from '@/server/products'

export type SP = Record<string, string | string[] | undefined>
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v) || undefined

export function filterFrom(sp: SP): ProductFilter & { page: number } {
  const page = Number(one(sp.page) ?? '1')
  return { status: one(sp.status), categoryId: one(sp.category), q: one(sp.q), page: Number.isInteger(page) && page > 0 ? page : 1 }
}

export function hrefWith(base: ProductFilter, patch: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams()
  const merged: Record<string, unknown> = { ...base, ...patch }
  const keys: [string, string][] = [
    ['status', 'status'],
    ['categoryId', 'category'],
    ['q', 'q'],
    ['page', 'page'],
  ]
  for (const [k, name] of keys) {
    const v = merged[k]
    if (v === undefined || v === '' || (k === 'page' && v === 1)) continue
    p.set(name, String(v))
  }
  const s = p.toString()
  return s ? `/products?${s}` : '/products'
}

export const STATUS_TONE = { DRAFT: 'neutral', ACTIVE: 'ok', DISCONTINUED: 'warn' } as const

export const PRODUCT_TABS = ['basic', 'specs', 'prices', 'variants', 'copy', 'history'] as const
export type ProductTab = (typeof PRODUCT_TABS)[number]

/** 最小货币单位 → 输入框里的数字文字 */
export function minorToInput(amount: number | null, currency: string): string {
  if (amount === null) return ''
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  const s = (amount / 10 ** digits).toFixed(digits)
  return digits > 0 ? s.replace(/\.?0+$/, '') : s
}
