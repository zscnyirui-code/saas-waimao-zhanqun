// 素材库页面共用的小工具（不放进 'use server' 文件）
import type { AssetFilter } from '@/server/assets'

export type SP = Record<string, string | string[] | undefined>
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v) || undefined

export type AssetPageFilter = AssetFilter & { page: number }

export function filterFrom(sp: SP): AssetPageFilter {
  const page = Number(one(sp.page) ?? '1')
  return {
    group: one(sp.group),
    kind: one(sp.kind),
    origin: one(sp.origin),
    q: one(sp.q),
    page: Number.isInteger(page) && page > 0 ? page : 1,
  }
}

const KEYS: [keyof AssetPageFilter | 'asset', string][] = [
  ['group', 'group'],
  ['kind', 'kind'],
  ['origin', 'origin'],
  ['q', 'q'],
  ['page', 'page'],
  ['asset', 'asset'],
]

export function hrefWith(base: AssetPageFilter, patch: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams()
  const merged: Record<string, unknown> = { ...base, ...patch }
  for (const [k, name] of KEYS) {
    const v = merged[k]
    if (v === undefined || v === '' || (k === 'page' && v === 1) || (k === 'group' && v === 'all')) continue
    p.set(name, String(v))
  }
  const s = p.toString()
  return s ? `/assets?${s}` : '/assets'
}

export const ORIGIN_TONE = { UPLOADED: 'neutral', AI_GENERATED: 'warn', AI_EDITED: 'warn', LICENSED_STOCK: 'info' } as const

/** 字节数换成 KB、MB、GB（1024 进制，保留一位小数） */
export function formatBytes(n: number, locale: string): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: i === 0 ? 0 : 1 }).format(v)} ${units[i]}`
}
