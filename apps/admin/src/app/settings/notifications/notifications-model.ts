import { z } from 'zod'
import type zhMessages from './messages.zh-CN.json'

export type NotificationsMessages = typeof zhMessages

export const SLA_REMIND_MIN = 1
export const SLA_REMIND_MAX = 1440
export const SLA_ESCALATE_MIN = 1
export const SLA_ESCALATE_MAX = 10080

export const DEFAULT_FALLBACK_CHANNELS = ['IN_APP', 'EMAIL', 'WEB_PUSH'] as const
export type FallbackChannelCode = (typeof DEFAULT_FALLBACK_CHANNELS)[number]

export const ESCALATION_RECIPIENT_ROLES = ['SALES_LEAD', 'TENANT_OWNER', 'DUTY_POOL', 'ASSIGNED_OWNER'] as const
export type EscalationRecipientRole = (typeof ESCALATION_RECIPIENT_ROLES)[number]

export const INSPECTABLE_EFFECTIVE_EVENTS = ['inquiry.received', 'inquiry.unattended', 'quote.accepted', 'payment.disputed', 'security.alert'] as const
export type InspectableEffectiveEvent = (typeof INSPECTABLE_EFFECTIVE_EVENTS)[number]

export type DevicePlatformKind = 'ios' | 'android' | 'desktop' | 'unknown'
export type PushPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'
export type PushDeviceStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED'

export interface PushDeviceRecord {
  readonly id: string
  readonly label: string | null
  readonly status: PushDeviceStatus
  readonly lastSeenAt?: string | null
}

export interface PushDevicesPage {
  readonly items: readonly PushDeviceRecord[]
  readonly nextCursor: string | null
}

export interface InquiryEscalationThresholds {
  readonly remindMinutes: number
  readonly escalateMinutes: number
}

export interface EffectivePreferenceView {
  readonly channels: readonly string[] | null
  readonly digest: boolean | null
  readonly quietStartMinute: number | null
  readonly quietEndMinute: number | null
  readonly timeZone: string | null
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMBEDDED_UUID_REGEX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const WHOLE_DIGITS_REGEX = /^[0-9]+$/

const pushDeviceItemSchema = z.object({
  id: z.string().regex(UUID_REGEX),
  label: z.string().nullable(),
  status: z.enum(['ACTIVE', 'EXPIRED', 'REVOKED']),
  lastSeenAt: z.string().nullable().optional(),
})

const pushDevicesResponseSchema = z.object({
  items: z.array(pushDeviceItemSchema),
  nextCursor: z.string().regex(UUID_REGEX).nullable(),
})

const inquiryEscalationSchema = z.strictObject({
  remindMinutes: z.number().int().min(SLA_REMIND_MIN).max(SLA_REMIND_MAX),
  escalateMinutes: z.number().int().min(SLA_ESCALATE_MIN).max(SLA_ESCALATE_MAX),
})

const minuteNullableSchema = z.number().int().min(0).max(1439).nullable()

const effectivePreferenceResponseSchema = z.strictObject({
  preference: z.strictObject({
    channels: z.array(z.string()).nullable(),
    digest: z.boolean().nullable(),
    quietStartMinute: minuteNullableSchema,
    quietEndMinute: minuteNullableSchema,
    timeZone: z
      .string()
      .regex(/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+){0,2}$/)
      .nullable(),
  }),
})

export function parsePushDevicesPayload(raw: unknown): { ok: true; value: PushDevicesPage } | { ok: false } {
  const parsed = pushDevicesResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  return {
    ok: true,
    value: {
      items: parsed.data.items,
      nextCursor: parsed.data.nextCursor,
    },
  }
}

export function inferDevicePlatform(label: string | null): DevicePlatformKind {
  if (!label?.trim()) return 'unknown'
  const lower = label.toLowerCase()
  if (/\b(?:iphone|ipad|ipod|ios|ipados)\b/.test(lower)) return 'ios'
  if (/\b(?:android|pixel|galaxy|xiaomi|harmony)\b/.test(lower)) return 'android'
  if (/\b(?:mac|macos|macbook|windows|linux|desktop|chrome|edge|firefox|safari)\b/.test(lower)) return 'desktop'
  return 'unknown'
}

/**
 * 脱敏设备展示名：剥离可能混入 label 的原始 UUID 或冗余括号，空白时回退为“已登记推送终端 #N”。
 */
export function sanitizeDeviceLabel(label: string | null, ordinal: number, fallbackPrefix: string): string {
  const safeOrdinal = Number.isInteger(ordinal) && ordinal > 0 ? ordinal : 1
  if (!label) return `${fallbackPrefix} #${safeOrdinal}`
  const cleaned = label
    .replace(EMBEDDED_UUID_REGEX, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s·\-:]+|[\s·\-:]+$/g, '')
    .trim()
  if (!cleaned) return `${fallbackPrefix} #${safeOrdinal}`
  return cleaned.slice(0, 80)
}

export function parseInquiryEscalationPayload(raw: unknown): { ok: true; value: InquiryEscalationThresholds } | { ok: false } {
  const parsed = inquiryEscalationSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  return { ok: true, value: parsed.data }
}

export function validateEscalationDraft(
  remindInput: string,
  escalateInput: string,
):
  | { ok: true; value: InquiryEscalationThresholds }
  | { ok: false; field: 'remindMinutes' | 'escalateMinutes'; reason: 'invalid_remind' | 'invalid_escalate' | 'escalate_before_remind' } {
  const trimmedRemind = remindInput.trim()
  if (!WHOLE_DIGITS_REGEX.test(trimmedRemind)) {
    return { ok: false, field: 'remindMinutes', reason: 'invalid_remind' }
  }
  const remindMinutes = Number(trimmedRemind)
  if (!Number.isSafeInteger(remindMinutes) || remindMinutes < SLA_REMIND_MIN || remindMinutes > SLA_REMIND_MAX) {
    return { ok: false, field: 'remindMinutes', reason: 'invalid_remind' }
  }

  const trimmedEscalate = escalateInput.trim()
  if (!WHOLE_DIGITS_REGEX.test(trimmedEscalate)) {
    return { ok: false, field: 'escalateMinutes', reason: 'invalid_escalate' }
  }
  const escalateMinutes = Number(trimmedEscalate)
  if (!Number.isSafeInteger(escalateMinutes) || escalateMinutes < SLA_ESCALATE_MIN || escalateMinutes > SLA_ESCALATE_MAX) {
    return { ok: false, field: 'escalateMinutes', reason: 'invalid_escalate' }
  }

  if (escalateMinutes < remindMinutes) {
    return { ok: false, field: 'escalateMinutes', reason: 'escalate_before_remind' }
  }

  return {
    ok: true,
    value: { remindMinutes, escalateMinutes },
  }
}

export function parseEffectivePreferencePayload(raw: unknown): { ok: true; value: EffectivePreferenceView } | { ok: false } {
  const parsed = effectivePreferenceResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  const { quietStartMinute, quietEndMinute } = parsed.data.preference
  if ((quietStartMinute === null) !== (quietEndMinute === null)) return { ok: false }
  if (quietStartMinute !== null && quietStartMinute === quietEndMinute) return { ok: false }
  return { ok: true, value: parsed.data.preference }
}

export function validateQuietHoursWindow(
  startHour: number,
  endHour: number,
): { ok: true; overnight: boolean } | { ok: false; reason: 'same_hour' | 'out_of_range' } {
  if (!Number.isInteger(startHour) || !Number.isInteger(endHour) || startHour < 0 || startHour > 23 || endHour < 0 || endHour > 23) {
    return { ok: false, reason: 'out_of_range' }
  }
  if (startHour === endHour) {
    return { ok: false, reason: 'same_hour' }
  }
  return { ok: true, overnight: startHour > endHour }
}

export function formatHourClock(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

export function formatMinuteClock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

export function moveChannelOrder<T>(list: readonly T[], index: number, direction: 'up' | 'down'): T[] {
  const copy = [...list]
  if (index < 0 || index >= copy.length) return copy
  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= copy.length) return copy
  const current = copy[index]
  const neighbor = copy[targetIndex]
  if (current === undefined || neighbor === undefined) return copy
  copy[index] = neighbor
  copy[targetIndex] = current
  return copy
}
