// 平台运营台写操作门禁与不可篡改审计工作台纯同构领域模型（纯净 RSC 边界，严禁声明 use client）：
// - 必填原因校验（去除首尾空白后 4..2000 字：不足 4 字返回 reason_required，超 2000 字返回 reason_too_long）；
// - 高危动作服务端强制自动分级（HIGH / MEDIUM / NORMAL），不信任客户端低风险覆盖；
// - 马来西亚时区（Asia/Kuala_Lumpur · UTC+8）统一格式化与时间范围边界解析；
// - 36 位原始 UUID 确定性脱敏短码、隐私最小化自由文本擦除与防 CSV 公式注入（= / + / - / @ 前缀安全转义）。

import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import type { LimitChangeView } from '../../components/workbench/limit-change.ts'
import type zhMessages from './messages.zh-CN.json'

export type StaffAuditMessages = typeof zhMessages

export const STAFF_AUDIT_TIMEZONE = 'Asia/Kuala_Lumpur' as const
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000
export const MIN_STAFF_REASON_LENGTH = 4
export const MAX_STAFF_REASON_LENGTH = 2000

export const STAFF_AUDIT_ACTION_TYPES = [
  'TENANT_FREEZE',
  'SITE_FREEZE',
  'EMERGENCY_OFFLINE',
  'TENANT_DELETE',
  'AUTOMATION_GLOBAL_PAUSE',
  'WALLET_MANUAL_ADJUST',
  'STAFF_ROLE_CHANGE',
  'DATA_EXPORT',
  'TICKET_NOTE',
  'TENANT_UNFREEZE',
  'SITE_RESTORE',
  'FREE_LIMIT_ADJUST',
] as const

export type KnownStaffAuditActionType = (typeof STAFF_AUDIT_ACTION_TYPES)[number]

export const HIGH_RISK_STAFF_ACTION_SET: ReadonlySet<string> = new Set([
  'TENANT_FREEZE',
  'SITE_FREEZE',
  'EMERGENCY_OFFLINE',
  'SITE_TAKEDOWN',
  'PAGE_TAKEDOWN',
  'TENANT_DELETE',
  'SERVICE_TERMINATION',
  'AUTOMATION_GLOBAL_PAUSE',
  'WALLET_MANUAL_ADJUST',
  'LEDGER_REVERSAL',
  'STAFF_ROLE_CHANGE',
  'KYB_DOCUMENT_VIEW',
  'AUTHORITY_DISCLOSURE',
  'DATA_ERASURE',
])

export const MEDIUM_RISK_STAFF_ACTION_SET: ReadonlySet<string> = new Set([
  'DATA_EXPORT',
  'AUTOMATION_PAUSE',
  'TENANT_DATA_ACCESS',
  'FEATURE_FLAG_CHANGE',
  'MODEL_ENDPOINT_TOGGLE',
  'MODEL_ROUTING_CHANGE',
  'MODEL_BUDGET_CHANGE',
  'COMPLIANCE_CONFIG_CHANGE',
  'MANUAL_TOPUP',
  'CREDIT_GRANT',
  'ENFORCEMENT_WARNING',
])

export type StaffActionRiskLevel = 'NORMAL' | 'MEDIUM' | 'HIGH'
export type StaffAuditViewState = 'loading' | 'empty' | 'error' | 'forbidden'
export type ShortAuditPrefix = 'STF' | 'TNT' | 'AUD' | 'OBJ' | 'REQ' | 'ACT' | 'ID'

export interface StaffAuditFilterState {
  readonly operatorQuery: string
  readonly tenantId: string
  readonly actionType: string
  readonly startTime: string
  readonly endTime: string
  readonly requestId: string
}

export interface SanitizedStaffAuditItem {
  readonly safeKey: string
  readonly auditShortRef: string
  readonly occurredAtIso: string
  readonly occurredAtMalaysia: string
  readonly operatorShortRef: string
  /** Name, or work e-mail, as the staff directory shows it */
  readonly operatorName?: string
  readonly tenantShortRef: string | null
  readonly targetType: string
  readonly targetShortRef: string
  readonly actionType: string
  readonly riskLevel: StaffActionRiskLevel
  readonly reason: string
  /** A member or storage limit change: old value, new value and the staff reason */
  readonly limitChange?: LimitChangeView
  readonly requestId: string
}

export interface StaffAuditCursorPage {
  readonly items: readonly SanitizedStaffAuditItem[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
}

const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const EMAIL_GLOBAL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const INTL_PHONE_GLOBAL_RE = /\+\d{1,3}(?:[\s.-]+\d{2,6}){2,4}\b|\+\d{8,15}\b/g
const CONTINUOUS_PHONE_GLOBAL_RE = /\b\d{11,15}\b/g
const URL_QUERY_SECRET_RE = /\?[^\s)'"<>\]]+/g
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const LOCAL_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const LOCAL_DATETIME_NO_TZ_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/

const SENSITIVE_PARAM_KEY_RE =
  /body|content|message|text|html|markdown|payload|prompt|inquiry|quote|rfq|email|phone|mobile|tel|contact|address|secret|token|password|cookie|credential|passport|attachment|raw/i

const MALAYSIA_DTF = new Intl.DateTimeFormat('en-CA', {
  timeZone: STAFF_AUDIT_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

let localIdemCounter = 0

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function fnv1aHash36(input: string, seed = 0x811c9dc5): string {
  let hash = seed
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

export function createEmptyAuditFilterState(partial?: Partial<StaffAuditFilterState>): StaffAuditFilterState {
  return {
    operatorQuery: partial?.operatorQuery?.trim() ?? '',
    tenantId: partial?.tenantId?.trim() ?? '',
    actionType: partial?.actionType?.trim() || 'ALL',
    startTime: partial?.startTime?.trim() ?? '',
    endTime: partial?.endTime?.trim() ?? '',
    requestId: partial?.requestId?.trim() ?? '',
  }
}

export function parseExplicitStaffAuditViewState(raw?: string | string[]): StaffAuditViewState | null {
  const first = Array.isArray(raw) ? raw[0] : raw
  const normalized = first?.trim().toLowerCase()
  if (normalized === 'loading' || normalized === 'empty' || normalized === 'error' || normalized === 'forbidden') {
    return normalized
  }
  return null
}

export function isReadonlyStaffConsoleRole(role: string | null | undefined): boolean {
  if (!role) return false
  const upper = role.trim().toUpperCase()
  return upper === 'OPS_READONLY' || upper === 'FINANCE_OPS'
}

export function classifyStaffActionRiskLevel(actionType: string): StaffActionRiskLevel {
  const normalized = actionType.trim().toUpperCase()
  if (HIGH_RISK_STAFF_ACTION_SET.has(normalized)) return 'HIGH'
  if (MEDIUM_RISK_STAFF_ACTION_SET.has(normalized)) return 'MEDIUM'
  return 'NORMAL'
}

export function validateStaffActionReason(
  raw: unknown,
): { readonly ok: true; readonly reason: string } | { readonly ok: false; readonly code: 'reason_required' | 'reason_too_long' } {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'reason_required' }
  }
  const trimmed = raw.trim()
  if (trimmed.length < MIN_STAFF_REASON_LENGTH) {
    return { ok: false, code: 'reason_required' }
  }
  if (trimmed.length > MAX_STAFF_REASON_LENGTH) {
    return { ok: false, code: 'reason_too_long' }
  }
  return { ok: true, reason: trimmed }
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toShortEntityRef(rawId: string | null | undefined, prefix: ShortAuditPrefix = 'OBJ'): string {
  const normalized = (rawId ?? '').trim()
  if (prefix === 'TNT' && isRefUuid(normalized)) return toMerchantRef(normalized, 'TNT')
  if (!normalized) return `${prefix}-000000`
  if (/^(?:STF|TNT|AUD|OBJ|REQ|ACT|ID)-[A-Z0-9]{4,16}$/.test(normalized) && !containsRawUuid(normalized)) {
    return normalized
  }
  return `${prefix}-${fnv1aHash36(normalized.toLowerCase())}`
}

export function toDomSafeAuditKey(rawId: string, prefix = 'aud'): string {
  const normalized = rawId.trim().toLowerCase() || 'empty'
  // One 32-bit hash collides among a few thousand rows, and the export and the list drop rows that share a key.
  return `${prefix}-${fnv1aHash36(normalized)}${fnv1aHash36([...normalized].reverse().join(''), 0x9e3779b9)}`.toLowerCase()
}

export function scrubAuditFreeText(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, 'ID'))
    .replace(EMAIL_GLOBAL_RE, '[REDACTED_EMAIL]')
    .replace(URL_QUERY_SECRET_RE, '?[REDACTED]')
    .replace(INTL_PHONE_GLOBAL_RE, '[REDACTED_PHONE]')
    .replace(CONTINUOUS_PHONE_GLOBAL_RE, '[REDACTED_PHONE]')
    .trim()
}

export function sanitizeStaffParamsSummary(params: Readonly<Record<string, unknown>> | null | undefined): Readonly<Record<string, string | number | boolean>> {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return Object.freeze({})
  }
  const clean: Record<string, string | number | boolean> = {}
  const entries = Object.entries(params).slice(0, 16)
  for (const [key, val] of entries) {
    const trimmedKey = key.trim()
    if (!trimmedKey || trimmedKey.length > 48) continue
    if (trimmedKey === '__proto__' || trimmedKey === 'constructor' || trimmedKey === 'prototype') continue
    if (SENSITIVE_PARAM_KEY_RE.test(trimmedKey)) continue

    if (typeof val === 'boolean') {
      clean[trimmedKey] = val
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      clean[trimmedKey] = val
    } else if (typeof val === 'string') {
      const scrubbed = scrubAuditFreeText(val).slice(0, 80)
      if (scrubbed) clean[trimmedKey] = scrubbed
    }
  }
  return Object.freeze(clean)
}

export function sanitizeAuditRequestId(raw: string | null | undefined, fallbackSeed = 'req'): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) {
    return `req_${fnv1aHash36(fallbackSeed).toLowerCase()}`
  }
  if (containsRawUuid(trimmed)) {
    return toShortEntityRef(trimmed, 'REQ')
  }
  const scrubbed = scrubAuditFreeText(trimmed)
  if (SAFE_REQUEST_ID_RE.test(scrubbed) && !containsRawUuid(scrubbed)) {
    return scrubbed
  }
  return `req_${fnv1aHash36(trimmed).toLowerCase()}`
}

/** 统一按马来西亚时区（Asia/Kuala_Lumpur · UTC+8）格式化审计时间戳 */
export function formatMalaysiaAuditDateTime(isoOrMs: string | number | Date | null | undefined): string {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return '—'
  const ms = isoOrMs instanceof Date ? isoOrMs.getTime() : typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'

  try {
    const parts = MALAYSIA_DTF.formatToParts(new Date(ms))
    const byType = new Map<string, string>()
    for (const part of parts) {
      byType.set(part.type, part.value)
    }
    const y = byType.get('year')
    const m = byType.get('month')
    const d = byType.get('day')
    const hh = byType.get('hour')
    const mm = byType.get('minute')
    const ss = byType.get('second')
    if (y && m && d && hh && mm && ss) {
      return `${y}-${m}-${d} ${hh}:${mm}:${ss} UTC+8`
    }
  } catch {
    // 环境缺少完整 ICU 时使用恒定 UTC+8 偏移（吉隆坡无夏令时）
  }

  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

/** 解析筛选栏中的起止时间（无时区后缀时默认按马来西亚时区 Asia/Kuala_Lumpur UTC+8 解释） */
export function parseFilterBoundaryMs(rawInput: string | null | undefined, bound: 'start' | 'end'): number | null {
  const trimmed = (rawInput ?? '').trim()
  if (!trimmed) return null

  const dateOnly = LOCAL_DATE_ONLY_RE.exec(trimmed)
  if (dateOnly) {
    const timeSuffix = bound === 'start' ? 'T00:00:00.000+08:00' : 'T23:59:59.999+08:00'
    const ms = Date.parse(`${trimmed}${timeSuffix}`)
    return Number.isFinite(ms) ? ms : null
  }

  const localDt = LOCAL_DATETIME_NO_TZ_RE.exec(trimmed)
  if (localDt) {
    const [, y, m, d, hh, mm, ss] = localDt
    const secPart = ss ? `${ss}.000` : bound === 'start' ? '00.000' : '59.999'
    const ms = Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${secPart}+08:00`)
    return Number.isFinite(ms) ? ms : null
  }

  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 安全 CSV 单元格转义：
 * - 先擦除任何原始 36 位 UUID 与敏感联系方式；
 * - 对以 =、+、-、@、制表符或回车开头的潜在公式注入载荷统一前置单引号 ' 转义；
 * - 按 RFC 4180 双引号包裹并转义内部双引号。
 */
export function escapeCsvCellSafe(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return ''
  const base = scrubAuditFreeText(String(raw)).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (!base) return ''

  const needsFormulaGuard = /^[\s]*[=+\-@]/.test(base) || base.startsWith('\t')
  const guarded = needsFormulaGuard ? `'${base}` : base

  if (/[,"\n']/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`
  }
  return guarded
}

export function createStaffActionIdempotencyKey(prefix = 'ops-act'): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'ops-act'
  localIdemCounter = (localIdemCounter + 1) % 1_000_000
  const randPart =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return `${cleanPrefix}_${Date.now().toString(36)}_${String(localIdemCounter).padStart(4, '0')}_${randPart}`
}

export function formatActionTypeLabel(actionType: string, copy: StaffAuditMessages): string {
  const key = actionType.trim().toUpperCase()
  const actionsMap = copy.actions as Readonly<Record<string, string>>
  return actionsMap[key] ?? copy.actions.OTHER
}
