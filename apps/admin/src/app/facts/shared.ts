// 事实页面共用的小工具（不放进 'use server' 文件）
import type { FactFilter } from '@/server/facts'

export type SP = Record<string, string | string[] | undefined>
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v) || undefined

export type FactPageFilter = FactFilter & { page: number; view?: string }

export function filterFrom(sp: SP): FactPageFilter {
  const page = Number(one(sp.page) ?? '1')
  return {
    status: one(sp.status),
    subjectType: one(sp.subject),
    risk: one(sp.risk),
    q: one(sp.q),
    page: Number.isInteger(page) && page > 0 ? page : 1,
    view: one(sp.view),
  }
}

const KEYS: [keyof FactPageFilter | 'fact', string][] = [
  ['view', 'view'],
  ['status', 'status'],
  ['subjectType', 'subject'],
  ['risk', 'risk'],
  ['q', 'q'],
  ['page', 'page'],
  ['fact', 'fact'],
]

export function hrefWith(base: FactPageFilter, patch: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams()
  const merged: Record<string, unknown> = { ...base, ...patch }
  for (const [k, name] of KEYS) {
    const v = merged[k]
    if (v === undefined || v === '' || (k === 'page' && v === 1)) continue
    p.set(name, String(v))
  }
  const s = p.toString()
  return s ? `/facts?${s}` : '/facts'
}

export const STATUS_TONE = { DRAFT: 'warn', CONFIRMED: 'ok', EXPIRED: 'danger', REJECTED: 'neutral', SUPERSEDED: 'neutral' } as const
export const RISK_TONE = { LOW: 'neutral', MEDIUM: 'info', HIGH: 'danger' } as const
export const VALUE_TYPES = ['text', 'number', 'range', 'enum', 'date', 'boolean', 'list'] as const
