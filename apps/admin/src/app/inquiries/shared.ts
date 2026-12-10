// 询盘页面里服务端与客户端共用的常量与小工具（不放进 'use server' 文件：那里只能导出异步函数）
export const STEPUP_COOKIE = 'admin_stepup_challenge'

import type { InquiryFilter } from '@/server/inquiries'

export type SP = Record<string, string | string[] | undefined>
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v) || undefined

export function filterFrom(sp: SP): InquiryFilter & { page: number } {
  const page = Number(one(sp.page) ?? '1')
  return {
    status: one(sp.status),
    assignee: one(sp.assignee),
    country: one(sp.country)?.toUpperCase(),
    quality: one(sp.quality),
    q: one(sp.q),
    page: Number.isInteger(page) && page > 0 ? page : 1,
  }
}

/** 把筛选写回地址；值为空的键不出现 */
export function hrefWith(base: InquiryFilter, patch: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams()
  const merged: Record<string, unknown> = { ...base, ...patch }
  for (const k of ['status', 'assignee', 'country', 'quality', 'q', 'page', 'id']) {
    const v = merged[k]
    if (v === undefined || v === '' || (k === 'page' && v === 1)) continue
    p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `/inquiries?${s}` : '/inquiries'
}
