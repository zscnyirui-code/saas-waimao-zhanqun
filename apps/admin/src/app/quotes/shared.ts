// 报价页面共用的小工具（不放进 'use server' 文件）
import type { QuoteFilter } from '@/server/quotes'

export type SP = Record<string, string | string[] | undefined>
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v) || undefined

export function filterFrom(sp: SP): QuoteFilter & { page: number } {
  const page = Number(one(sp.page) ?? '1')
  return { kind: one(sp.kind), status: one(sp.status), q: one(sp.q), page: Number.isInteger(page) && page > 0 ? page : 1 }
}

export function hrefWith(base: QuoteFilter, patch: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams()
  const merged: Record<string, unknown> = { ...base, ...patch }
  for (const k of ['kind', 'status', 'q', 'page']) {
    const v = merged[k]
    if (v === undefined || v === '' || (k === 'page' && v === 1)) continue
    p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `/quotes?${s}` : '/quotes'
}

export const STATUS_TONE = {
  DRAFT: 'neutral',
  SENT: 'info',
  VIEWED: 'brand',
  ACCEPTED: 'ok',
  EXPIRED: 'danger',
  REVISED: 'neutral',
} as const

/** 买家查看页的地址：买家端在 storefront，本后台只拼出路径；QUOTE_PUBLIC_BASE 配了就带上域名 */
export function buyerLink(token: string): string {
  const base = (process.env.NEXT_PUBLIC_QUOTE_PUBLIC_BASE ?? '').replace(/\/$/, '')
  return `${base}/q/${token}`
}
