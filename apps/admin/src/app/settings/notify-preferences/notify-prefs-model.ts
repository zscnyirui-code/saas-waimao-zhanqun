// 个人通知偏好与 iPhone 网页推送引导纯领域模型（RSC-safe，零 client 指令，零硬编码色值）。
import { z } from 'zod'
import type zhMessages from './messages.zh-CN.json'

export type NotifyPrefsMessages = typeof zhMessages

/** 覆盖新询盘、高优升级、报价状态、站点发布质检、账单提醒与安全告警的 8 项核心可通知事件（全部隶属 @platform/core NOTIFIABLE_EVENTS）。 */
export const MATRIX_EVENT_KEYS = [
  'inquiry.received',
  'inquiry.unattended',
  'quote.accepted',
  'site.published',
  'site.publish_failed',
  'wallet.low_balance',
  'payment.failed',
  'security.alert',
] as const

export type MatrixEventKey = (typeof MATRIX_EVENT_KEYS)[number]

export const MATRIX_CHANNELS = ['IN_APP', 'EMAIL', 'WEB_PUSH'] as const
export type MatrixChannelCode = (typeof MATRIX_CHANNELS)[number]

export const COMMON_IANA_TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
] as const

export type DevicePlatformKind = 'ios' | 'android' | 'desktop' | 'unknown'
export type PushPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'
export type PushDeviceStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED'
export type IosGuideStepStatus = 'done' | 'current' | 'upcoming'

export interface EffectivePreferenceSnapshot {
  readonly channels: readonly string[] | null
  readonly digest: boolean | null
  readonly quietStartMinute: number | null
  readonly quietEndMinute: number | null
  readonly timeZone: string | null
}

export interface EventChannelRowDraft {
  readonly eventType: MatrixEventKey
  readonly inApp: boolean
  readonly email: boolean
  readonly webPush: boolean
  readonly digest: boolean
  readonly inheritedDefault: boolean
}

export interface PushDeviceRecord {
  readonly id: string
  readonly shortRef: string
  readonly label: string | null
  readonly status: PushDeviceStatus
  readonly lastSeenAt?: string | null
}

export interface PushDevicesPage {
  readonly items: readonly PushDeviceRecord[]
  readonly nextCursor: string | null
}

export interface IosWebPushGuideState {
  readonly isIosDevice: boolean
  readonly isSafariBrowser: boolean
  readonly isStandalonePwa: boolean
  readonly canRequestPushInCurrentContext: boolean
  readonly stepStatuses: readonly [IosGuideStepStatus, IosGuideStepStatus, IosGuideStepStatus, IosGuideStepStatus]
}

export interface NotifyPrefsContext {
  readonly workspaceRef: string
  readonly memberRef: string
  readonly pushChannelConnected: boolean
}

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const IANA_TZ_SHAPE_RE = /^(?:UTC|[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){1,2})$/

function deterministicShortHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function toShortRef(rawId: string, prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  const normalized = typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim().toLowerCase() : safePrefix
  return `${safePrefix}-${deterministicShortHash(normalized)}`
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function redactRawUuid(value: string, prefix = 'REF'): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${safePrefix}-000000`
  }
  return value.replace(UUID_GLOBAL_RE, (matched) => toShortRef(matched, safePrefix))
}

export function buildNotifyPrefsContext(input: { rawTenantId: string; rawUserId: string; pushChannelConnected?: boolean }): NotifyPrefsContext {
  return {
    workspaceRef: toShortRef(input.rawTenantId, 'WSP'),
    memberRef: toShortRef(input.rawUserId, 'MBR'),
    pushChannelConnected: Boolean(input.pushChannelConnected),
  }
}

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

export function parseEffectivePreferencePayload(raw: unknown): { ok: true; value: EffectivePreferenceSnapshot } | { ok: false } {
  const parsed = effectivePreferenceResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  const { quietStartMinute, quietEndMinute } = parsed.data.preference
  if ((quietStartMinute === null) !== (quietEndMinute === null)) return { ok: false }
  if (quietStartMinute !== null && quietStartMinute === quietEndMinute) return { ok: false }
  return { ok: true, value: parsed.data.preference }
}

export function isMatrixEventKey(value: string): value is MatrixEventKey {
  return (MATRIX_EVENT_KEYS as readonly string[]).includes(value)
}

export function deriveRowDraftFromEffective(eventType: MatrixEventKey, effective: EffectivePreferenceSnapshot | null): EventChannelRowDraft {
  if (!effective || effective.channels === null) {
    return {
      eventType,
      inApp: true,
      email: true,
      webPush: false,
      digest: effective?.digest ?? false,
      inheritedDefault: true,
    }
  }
  const normalized = new Set(effective.channels.map((ch) => ch.trim().toUpperCase()))
  return {
    eventType,
    // In-app notifications cannot be turned off and are not stored as a channel choice.
    inApp: true,
    email: normalized.has('EMAIL'),
    webPush: normalized.has('WEB_PUSH'),
    digest: effective.digest ?? false,
    inheritedDefault: false,
  }
}

export function toggleRowChannel(row: EventChannelRowDraft, channel: MatrixChannelCode): EventChannelRowDraft {
  if (channel === 'IN_APP') {
    return { ...row, inApp: !row.inApp, inheritedDefault: false }
  }
  if (channel === 'EMAIL') {
    return { ...row, email: !row.email, inheritedDefault: false }
  }
  return { ...row, webPush: !row.webPush, inheritedDefault: false }
}

export function toggleRowDigest(row: EventChannelRowDraft): EventChannelRowDraft {
  return { ...row, digest: !row.digest, inheritedDefault: false }
}

export function buildPreferencesPutBody(
  rows: readonly EventChannelRowDraft[],
  options?: {
    pushChannelConnected?: boolean
    preservedWebPushByEvent?: Readonly<Record<string, boolean>>
  },
): {
  preferences: Array<{
    eventType: MatrixEventKey
    channels: MatrixChannelCode[]
    digest: boolean
  }>
} {
  const pushConnected = options?.pushChannelConnected ?? true
  return {
    preferences: rows.map((row) => {
      const channels: MatrixChannelCode[] = []
      if (row.inApp) channels.push('IN_APP')
      if (row.email) channels.push('EMAIL')
      const includeWebPush = pushConnected ? row.webPush : Boolean(options?.preservedWebPushByEvent?.[row.eventType])
      if (includeWebPush) channels.push('WEB_PUSH')
      return {
        eventType: row.eventType,
        channels,
        digest: row.digest,
      }
    }),
  }
}

export function isValidIanaTimeZone(tz: string): boolean {
  if (typeof tz !== 'string' || !IANA_TZ_SHAPE_RE.test(tz.trim())) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() })
    return true
  } catch {
    return false
  }
}

export function validateQuietHoursDraft(input: {
  startHour: number
  endHour: number
  timeZone: string
}):
  | { ok: true; overnight: boolean; durationHours: number }
  | { ok: false; field: 'endHour' | 'timeZone'; reason: 'same_hour' | 'out_of_range' | 'invalid_timezone' } {
  if (!isValidIanaTimeZone(input.timeZone)) {
    return { ok: false, field: 'timeZone', reason: 'invalid_timezone' }
  }
  if (
    !Number.isInteger(input.startHour) ||
    !Number.isInteger(input.endHour) ||
    input.startHour < 0 ||
    input.startHour > 23 ||
    input.endHour < 0 ||
    input.endHour > 23
  ) {
    return { ok: false, field: 'endHour', reason: 'out_of_range' }
  }
  if (input.startHour === input.endHour) {
    return { ok: false, field: 'endHour', reason: 'same_hour' }
  }
  const overnight = input.startHour > input.endHour
  const durationHours = overnight ? 24 - input.startHour + input.endHour : input.endHour - input.startHour
  return { ok: true, overnight, durationHours }
}

export function formatHourClock(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

export function formatMinuteClock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

const pushDeviceItemSchema = z.object({
  id: z.string().regex(UUID_EXACT_RE),
  label: z.string().nullable(),
  status: z.enum(['ACTIVE', 'EXPIRED', 'REVOKED']),
  lastSeenAt: z.string().nullable().optional(),
})

const pushDevicesResponseSchema = z.object({
  items: z.array(pushDeviceItemSchema),
  nextCursor: z.string().regex(UUID_EXACT_RE).nullable(),
})

export function parsePushDevicesPayload(raw: unknown): { ok: true; value: PushDevicesPage } | { ok: false } {
  const parsed = pushDevicesResponseSchema.safeParse(raw)
  if (!parsed.success) return { ok: false }
  return {
    ok: true,
    value: {
      items: parsed.data.items.map((item) => ({
        id: item.id,
        shortRef: toShortRef(item.id, 'DEV'),
        label: item.label,
        status: item.status,
        lastSeenAt: item.lastSeenAt ?? null,
      })),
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

export function sanitizeDeviceLabel(label: string | null, ordinal: number, fallbackPrefix: string): string {
  const safeOrdinal = Number.isInteger(ordinal) && ordinal > 0 ? ordinal : 1
  if (!label) return `${fallbackPrefix} #${safeOrdinal}`
  const cleaned = label
    .replace(UUID_GLOBAL_RE, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s·\-:]+|[\s·\-:]+$/g, '')
    .trim()
  if (!cleaned) return `${fallbackPrefix} #${safeOrdinal}`
  return cleaned.slice(0, 80)
}

/**
 * 识别 iOS / iPadOS Safari 与主屏幕独立 Web App（standalone）状态，生成四步开启引导进度。
 */
export function detectIosWebPushEnvironment(input: {
  userAgent: string
  maxTouchPoints?: number
  standalone: boolean
  permission: PushPermissionState
}): IosWebPushGuideState {
  const ua = typeof input.userAgent === 'string' ? input.userAgent : ''
  const isTouchMacIpad = /\bMacintosh\b/i.test(ua) && (input.maxTouchPoints ?? 0) > 1
  const isIosDevice = /\b(?:iPhone|iPad|iPod)\b/i.test(ua) || isTouchMacIpad
  const isThirdPartyIosBrowser = /\b(?:CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo)\b/i.test(ua)
  const isSafariBrowser = isIosDevice && !isThirdPartyIosBrowser && /\b(?:Safari|AppleWebKit)\b/i.test(ua)
  const isStandalonePwa = Boolean(input.standalone)

  if (isIosDevice) {
    if (!isStandalonePwa) {
      if (!isSafariBrowser) {
        return {
          isIosDevice: true,
          isSafariBrowser: false,
          isStandalonePwa: false,
          canRequestPushInCurrentContext: false,
          stepStatuses: ['current', 'upcoming', 'upcoming', 'upcoming'],
        }
      }
      return {
        isIosDevice: true,
        isSafariBrowser: true,
        isStandalonePwa: false,
        canRequestPushInCurrentContext: false,
        stepStatuses: ['done', 'current', 'upcoming', 'upcoming'],
      }
    }

    if (input.permission === 'granted') {
      return {
        isIosDevice: true,
        isSafariBrowser,
        isStandalonePwa: true,
        canRequestPushInCurrentContext: true,
        stepStatuses: ['done', 'done', 'done', 'done'],
      }
    }

    return {
      isIosDevice: true,
      isSafariBrowser,
      isStandalonePwa: true,
      canRequestPushInCurrentContext: input.permission !== 'unsupported',
      stepStatuses: ['done', 'done', 'done', 'current'],
    }
  }

  return {
    isIosDevice: false,
    isSafariBrowser: false,
    isStandalonePwa,
    canRequestPushInCurrentContext: input.permission !== 'unsupported',
    stepStatuses: input.permission === 'granted' ? ['done', 'done', 'done', 'done'] : ['upcoming', 'upcoming', 'upcoming', 'upcoming'],
  }
}
