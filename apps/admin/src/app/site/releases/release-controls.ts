// D08 站点交付：定时发布时间窗口校验、版本回滚资格与历史保留上限（客户端与服务端共用，无 'use client'）。

/** C6-07：每个站点保留最近 10 个已发布快照支持一键回滚 */
export const MAX_RETAINED_RELEASES = 10

const MIN_SCHEDULE_LEAD_MS = 5 * 60 * 1000
const MAX_SCHEDULE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

export type ReleaseRecordStatus = 'PUBLISHED' | 'ROLLED_BACK' | 'FAILED' | 'SCHEDULED'

export interface ReleaseSummaryItem {
  readonly id: string
  readonly status: ReleaseRecordStatus
  readonly scope: string
  readonly qaSummary: string
  readonly createdAt: string
}

export type ScheduleValidationResult =
  | { readonly ok: true; readonly scheduledAtIso: string }
  | { readonly ok: false; readonly reasonCode: 'empty' | 'invalid' | 'too_soon' | 'too_far' }

export function validateScheduledPublishAt(rawDateTime: string, nowMs = Date.now()): ScheduleValidationResult {
  const trimmed = rawDateTime.trim()
  if (!trimmed) return { ok: false, reasonCode: 'empty' }
  const parsedMs = Date.parse(trimmed)
  if (!Number.isFinite(parsedMs)) return { ok: false, reasonCode: 'invalid' }
  if (parsedMs - nowMs < MIN_SCHEDULE_LEAD_MS) return { ok: false, reasonCode: 'too_soon' }
  if (parsedMs - nowMs > MAX_SCHEDULE_WINDOW_MS) return { ok: false, reasonCode: 'too_far' }
  return { ok: true, scheduledAtIso: new Date(parsedMs).toISOString() }
}

export function canRollbackRelease(target: ReleaseSummaryItem, activeReleaseId: string | null): boolean {
  if (!target.id || target.id === activeReleaseId) return false
  return target.status === 'PUBLISHED' || target.status === 'ROLLED_BACK'
}

export function formatReleaseShortId(id: string): string {
  const clean = id.trim()
  return clean.length > 12 ? `${clean.slice(0, 12)}…` : clean
}
