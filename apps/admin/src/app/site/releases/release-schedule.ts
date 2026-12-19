// D08 站点交付：定时发布排期时间窗口与 IANA 时区纯共享校验逻辑（客户端与服务端共用，无 'use client'）。

export const MIN_SCHEDULE_LEAD_MS = 5 * 60 * 1000
export const MAX_SCHEDULE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

export const COMMON_SCHEDULE_TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Kuala_Lumpur',
  'UTC',
  'Europe/Berlin',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Asia/Dubai',
] as const

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Shanghai'

export type ScheduleValidationField = 'date' | 'time' | 'timeZone'
export type ScheduleValidationReason = 'empty_date' | 'empty_time' | 'invalid_datetime' | 'invalid_timezone' | 'past_or_too_soon' | 'too_far'

export type ScheduleValidationResult =
  | {
      readonly ok: true
      readonly scheduledAtIso: string
      readonly timeZone: string
      readonly dstAdjusted: boolean
    }
  | {
      readonly ok: false
      readonly reasonCode: ScheduleValidationReason
      readonly field: ScheduleValidationField
    }

export function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim()
  if (!trimmed) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return true
  } catch {
    return false
  }
}

function zonedParts(epochMs: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(epochMs))

  const pick = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((p) => p.type === type)?.value ?? '0'
    return Number.parseInt(raw, 10)
  }

  const hourRaw = pick('hour')
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: pick('minute'),
    second: pick('second'),
  }
}

function zonedDateKey(epochMs: number, timeZone: string): string {
  const p = zonedParts(epochMs, timeZone)
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

function zonedWallClockToEpochMs(dateStr: string, timeStr: string, timeZone: string): { epochMs: number; dstAdjusted: boolean } | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr)
  if (!dateMatch || !timeMatch) return null

  const year = Number.parseInt(dateMatch[1] ?? '', 10)
  const month = Number.parseInt(dateMatch[2] ?? '', 10)
  const day = Number.parseInt(dateMatch[3] ?? '', 10)
  const hour = Number.parseInt(timeMatch[1] ?? '', 10)
  const minute = Number.parseInt(timeMatch[2] ?? '', 10)

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null

  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null

  const desiredAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
  let guess = desiredAsUtc
  for (let i = 0; i < 3; i += 1) {
    const p = zonedParts(guess, timeZone)
    const rendered = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
    const diff = desiredAsUtc - rendered
    if (diff === 0) break
    guess += diff
  }

  const finalParts = zonedParts(guess, timeZone)
  const finalRendered = Date.UTC(finalParts.year, finalParts.month - 1, finalParts.day, finalParts.hour, finalParts.minute, finalParts.second)
  return { epochMs: guess, dstAdjusted: finalRendered !== desiredAsUtc }
}

export function validateScheduledWindow({
  date,
  time,
  timeZone,
  nowMs = Date.now(),
}: {
  readonly date: string
  readonly time: string
  readonly timeZone: string
  readonly nowMs?: number
}): ScheduleValidationResult {
  const trimmedDate = date.trim()
  if (!trimmedDate) return { ok: false, reasonCode: 'empty_date', field: 'date' }

  const trimmedTime = time.trim()
  if (!trimmedTime) return { ok: false, reasonCode: 'empty_time', field: 'time' }

  const trimmedZone = timeZone.trim()
  if (!isValidIanaTimeZone(trimmedZone)) return { ok: false, reasonCode: 'invalid_timezone', field: 'timeZone' }

  const resolved = zonedWallClockToEpochMs(trimmedDate, trimmedTime, trimmedZone)
  if (!resolved) {
    const validDateFormat = /^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)
    const dateParts = validDateFormat ? trimmedDate.split('-').map((n) => Number.parseInt(n, 10)) : []
    const realDate =
      dateParts.length === 3 &&
      new Date(Date.UTC(dateParts[0] ?? 0, (dateParts[1] ?? 1) - 1, dateParts[2] ?? 1)).getUTCDate() === dateParts[2] &&
      new Date(Date.UTC(dateParts[0] ?? 0, (dateParts[1] ?? 1) - 1, dateParts[2] ?? 1)).getUTCMonth() === (dateParts[1] ?? 1) - 1
    return { ok: false, reasonCode: 'invalid_datetime', field: realDate ? 'time' : 'date' }
  }

  const delta = resolved.epochMs - nowMs
  if (delta < MIN_SCHEDULE_LEAD_MS) {
    const todayKey = zonedDateKey(nowMs, trimmedZone)
    return { ok: false, reasonCode: 'past_or_too_soon', field: trimmedDate < todayKey ? 'date' : 'time' }
  }

  if (delta > MAX_SCHEDULE_WINDOW_MS) {
    return { ok: false, reasonCode: 'too_far', field: 'date' }
  }

  return {
    ok: true,
    scheduledAtIso: new Date(resolved.epochMs).toISOString(),
    timeZone: trimmedZone,
    dstAdjusted: resolved.dstAdjusted,
  }
}

export function formatScheduledDisplay(iso: string, timeZone: string, locale: 'zh-CN' | 'en'): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    }).format(new Date(iso))
  } catch {
    return iso
  }
}
