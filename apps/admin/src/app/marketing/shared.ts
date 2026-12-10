// 营销页面共用的小工具（不放进 'use server' 文件）
import type { Tone } from '@/components/ui/badge'

export type SP = Record<string, string | string[] | undefined>
export const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v) || undefined

export const POST_TONE: Record<string, Tone> = {
  PLANNED: 'neutral',
  GENERATED: 'brand',
  GATE_PASSED: 'warn',
  SCHEDULED: 'ok',
  PUBLISHED: 'ok',
  BLOCKED: 'danger',
  FAILED: 'danger',
  CANCELLED: 'neutral',
}

export const ACCOUNT_TONE: Record<string, Tone> = {
  PENDING: 'info',
  ACTIVE: 'ok',
  EXPIRING: 'warn',
  RESTRICTED: 'danger',
  REVOKED: 'danger',
  DISCONNECTED: 'neutral',
}

export const GRANT_TONE: Record<string, Tone> = { ACTIVE: 'ok', EXPIRED: 'neutral', REVOKED: 'danger' }

/** 平台名不翻译（品牌名） */
export const PLATFORM_LABEL: Record<string, string> = {
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  LINKEDIN: 'LinkedIn',
  PINTEREST: 'Pinterest',
  YOUTUBE: 'YouTube',
  TIKTOK: 'TikTok',
  X: 'X',
  THREADS: 'Threads',
}

export function query(base: Record<string, string | number | undefined | null>, path: string): string {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(base)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `${path}?${s}` : path
}
