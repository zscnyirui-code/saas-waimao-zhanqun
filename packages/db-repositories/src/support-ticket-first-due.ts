import { AppError, isoDateSchema } from '@platform/core'
import type { Tx } from '@platform/db'
import { assertUuidInput, toIsoTimestamp } from './helpers.ts'

export interface TicketWorkingHours {
  /** 当日工作起始时刻（HH:MM，如 '09:00'） */
  readonly start: string
  /** 当日工作结束时刻（HH:MM，如 '18:00'，须晚于 start） */
  readonly end: string
}

export interface TicketWorkingCalendar {
  /** IANA 时区标识（如 'Asia/Shanghai'、'Asia/Ho_Chi_Minh'、'America/New_York'） */
  readonly timeZone: string
  /** 每周常规工作日（0=周日 .. 6=周六）；缺省为周一至周五 [1, 2, 3, 4, 5] */
  readonly workingWeekdays?: readonly number[]
  /** 休息日 / 法定节假日（YYYY-MM-DD） */
  readonly holidays?: readonly string[]
  /** 调休补班工作日（YYYY-MM-DD） */
  readonly makeupWorkdays?: readonly string[]
  /** 可选每日工作时段；未传时按工作自然日 24 小时计算 1 个工作日 */
  readonly workHours?: TicketWorkingHours
}

export interface AssignOrdinaryTicketFirstResponseDueInput {
  readonly tenantId: string
  readonly ticketId: string
  readonly startedAt: Date | string
  readonly calendar?: TicketWorkingCalendar | null
}

export interface AssignOrdinaryTicketFirstResponseDueResult {
  readonly ticketId: string
  readonly category: 'GENERAL' | 'SITE'
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
  readonly changed: boolean
}

const DEFAULT_WORKING_WEEKDAYS = [1, 2, 3, 4, 5] as const
const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/
const EXPLICIT_TZ_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i
const MAX_CALENDAR_SCAN_DAYS = 370

interface NormalizedCalendar {
  readonly formatter: Intl.DateTimeFormat
  readonly workingWeekdays: ReadonlySet<number>
  readonly holidays: ReadonlySet<string>
  readonly makeupWorkdays: ReadonlySet<string>
  readonly startMinute: number
  readonly endMinute: number
}

function parseStartedAt(raw: Date | string): Date {
  if (raw instanceof Date) {
    if (!Number.isFinite(raw.getTime())) {
      throw new AppError('invalid_input', 'startedAt 不是有效的 Date 时间')
    }
    return new Date(raw.getTime())
  }
  if (typeof raw !== 'string') {
    throw new AppError('invalid_input', 'startedAt 必须是 Date 或带显式时区偏移的 ISO 时间字符串')
  }
  const trimmed = raw.trim()
  const match = EXPLICIT_TZ_TIMESTAMP_RE.exec(trimmed)
  if (!match?.[1] || !isoDateSchema.safeParse(match[1]).success) {
    throw new AppError('invalid_input', 'startedAt 必须包含合法日历日期与显式时区偏移')
  }
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) {
    throw new AppError('invalid_input', 'startedAt 无法解析为有效时间戳')
  }
  return new Date(ms)
}

function parseMinuteOfDay(value: unknown, field: string): number {
  if (typeof value !== 'string' || !HH_MM_RE.test(value)) {
    throw new AppError('invalid_input', `${field} 必须是 HH:MM 格式（00:00..24:00）`)
  }
  if (value === '24:00') return 1440
  const [h, m] = value.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

function parseIsoDateSet(raw: readonly string[] | undefined, field: string): Set<string> {
  const out = new Set<string>()
  if (raw === undefined) return out
  if (!Array.isArray(raw)) {
    throw new AppError('invalid_input', `${field} 必须是 YYYY-MM-DD 日期字符串数组`)
  }
  for (const item of raw) {
    const parsed = isoDateSchema.safeParse(item)
    if (!parsed.success) {
      throw new AppError('invalid_input', `${field} 包含非法日历日期`)
    }
    out.add(parsed.data)
  }
  return out
}

function normalizeCalendar(calendar: TicketWorkingCalendar): NormalizedCalendar {
  if (!calendar || typeof calendar !== 'object' || Array.isArray(calendar)) {
    throw new AppError('invalid_input', 'calendar 必须是有效的工作日历对象')
  }
  if (typeof calendar.timeZone !== 'string' || calendar.timeZone.trim().length === 0 || calendar.timeZone !== calendar.timeZone.trim()) {
    throw new AppError('invalid_input', 'calendar.timeZone 必须是非空的 IANA 时区名称')
  }
  let formatter: Intl.DateTimeFormat
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: calendar.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
  } catch {
    throw new AppError('invalid_input', `无效的时区标识：${calendar.timeZone}`)
  }

  const rawWeekdays = calendar.workingWeekdays ?? DEFAULT_WORKING_WEEKDAYS
  if (!Array.isArray(rawWeekdays) || rawWeekdays.length === 0) {
    throw new AppError('invalid_input', 'workingWeekdays 至少需要包含一个工作日（0..6）')
  }
  const workingWeekdays = new Set<number>()
  for (const wd of rawWeekdays) {
    if (typeof wd !== 'number' || !Number.isInteger(wd) || wd < 0 || wd > 6 || workingWeekdays.has(wd)) {
      throw new AppError('invalid_input', 'workingWeekdays 仅接受 0..6 的不重复整数')
    }
    workingWeekdays.add(wd)
  }

  const holidays = parseIsoDateSet(calendar.holidays, 'holidays')
  const makeupWorkdays = parseIsoDateSet(calendar.makeupWorkdays, 'makeupWorkdays')
  for (const day of holidays) {
    if (makeupWorkdays.has(day)) {
      throw new AppError('invalid_input', `日期 ${day} 不能同时配置为休息日与调休工作日`)
    }
  }

  let startMinute = 0
  let endMinute = 1440
  if (calendar.workHours !== undefined) {
    if (!calendar.workHours || typeof calendar.workHours !== 'object') {
      throw new AppError('invalid_input', 'workHours 必须包含 start 与 end')
    }
    startMinute = parseMinuteOfDay(calendar.workHours.start, 'workHours.start')
    endMinute = parseMinuteOfDay(calendar.workHours.end, 'workHours.end')
    if (endMinute <= startMinute) {
      throw new AppError('invalid_input', 'workHours.end 必须晚于 workHours.start')
    }
  }

  return {
    formatter,
    workingWeekdays,
    holidays,
    makeupWorkdays,
    startMinute,
    endMinute,
  }
}

function readZonedParts(
  utcMs: number,
  formatter: Intl.DateTimeFormat,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = formatter.formatToParts(new Date(utcMs))
  let year = 0
  let month = 0
  let day = 0
  let hour = 0
  let minute = 0
  let second = 0
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value)
    else if (part.type === 'month') month = Number(part.value)
    else if (part.type === 'day') day = Number(part.value)
    else if (part.type === 'hour') hour = Number(part.value)
    else if (part.type === 'minute') minute = Number(part.value)
    else if (part.type === 'second') second = Number(part.value)
  }
  return { year, month, day, hour: hour === 24 ? 0 : hour, minute, second }
}

function formatDateYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function addCalendarDays(dateYmd: string, deltaDays: number): string {
  const [y, m, d] = dateYmd.split('-').map(Number)
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + deltaDays))
  return formatDateYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())
}

function weekdayOfYmd(dateYmd: string): number {
  const [y, m, d] = dateYmd.split('-').map(Number)
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay()
}

function zonedMinuteToUtcMs(dateYmd: string, minuteOfDay: number, formatter: Intl.DateTimeFormat): number {
  if (minuteOfDay === 1440) {
    return zonedMinuteToUtcMs(addCalendarDays(dateYmd, 1), 0, formatter)
  }
  const [y, m, d] = dateYmd.split('-').map(Number)
  const hour = Math.floor(minuteOfDay / 60)
  const minute = minuteOfDay % 60
  const targetAsUtc = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, hour, minute, 0, 0)

  let guess = targetAsUtc
  for (let pass = 0; pass < 2; pass += 1) {
    const p = readZonedParts(guess, formatter)
    const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0)
    guess = targetAsUtc - (wallAsUtc - guess)
  }
  return guess
}

function isWorkingDate(dateYmd: string, cal: NormalizedCalendar): boolean {
  if (cal.holidays.has(dateYmd)) return false
  if (cal.makeupWorkdays.has(dateYmd)) return true
  return cal.workingWeekdays.has(weekdayOfYmd(dateYmd))
}

/**
 * A7-02：按显式起算时间点、时区与工作日历（周末、休息日、调休补班、可选工作时段）计算 1 个工作日的首次响应期限。
 */
export function computeOneWorkingDayDueAt(startedAt: Date | string, calendar: TicketWorkingCalendar): Date {
  const start = parseStartedAt(startedAt)
  const cal = normalizeCalendar(calendar)
  const startMs = start.getTime()

  const initialParts = readZonedParts(startMs, cal.formatter)
  let currentDate = formatDateYmd(initialParts.year, initialParts.month, initialParts.day)
  let remainingMs = (cal.endMinute - cal.startMinute) * 60_000

  for (let offset = 0; offset < MAX_CALENDAR_SCAN_DAYS; offset += 1) {
    if (isWorkingDate(currentDate, cal)) {
      const windowStartMs = zonedMinuteToUtcMs(currentDate, cal.startMinute, cal.formatter)
      const windowEndMs = zonedMinuteToUtcMs(currentDate, cal.endMinute, cal.formatter)
      if (windowEndMs > windowStartMs && startMs < windowEndMs) {
        const effectiveStartMs = Math.max(startMs, windowStartMs)
        const availableMs = windowEndMs - effectiveStartMs
        if (availableMs >= remainingMs) {
          return new Date(effectiveStartMs + remainingMs)
        }
        remainingMs -= availableMs
      }
    }
    currentDate = addCalendarDays(currentDate, 1)
  }

  throw new AppError('invalid_input', '工作日历在可扫描范围内不存在足够的工作日')
}

interface TicketDueRow {
  readonly id: string
  readonly category: string
  readonly first_response_due_at: Date | string | null
  readonly first_responded_at: Date | string | null
}

/**
 * A7-02：平台侧（app_platform）为单张 GENERAL / SITE 普通工单计算并写入首次响应期限。
 * - 未传 calendar（null / undefined）时保留现有值，不默认加 24 小时，不猜测线上策略，不扫描历史空值行；
 * - 已有 first_response_due_at 时幂等返回 changed=false，不重置期限或实际首响；
 * - 非 GENERAL / SITE 特殊工单拒绝写入（precondition_failed）。
 */
export async function assignOrdinaryTicketFirstResponseDueInDb(
  tx: Tx,
  input: AssignOrdinaryTicketFirstResponseDueInput,
): Promise<AssignOrdinaryTicketFirstResponseDueResult> {
  if (tx.role !== 'app_platform') {
    throw new AppError('forbidden', '仅平台角色可写入工单首次响应期限')
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('invalid_input', '缺少有效的工单期限计算参数')
  }

  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const ticketId = assertUuidInput(input.ticketId, 'ticketId')
  const startedAt = parseStartedAt(input.startedAt)
  const computedDueAt = input.calendar !== undefined && input.calendar !== null ? computeOneWorkingDayDueAt(startedAt, input.calendar) : null

  const existingRes = await tx.query<TicketDueRow>(
    `SELECT id, category, first_response_due_at, first_responded_at
       FROM ticket
      WHERE tenant_id = $1::uuid AND id = $2::uuid
        FOR UPDATE`,
    [tenantId, ticketId],
  )
  const row = existingRes.rows[0]
  if (!row) {
    throw new AppError('not_found', '工单不存在')
  }
  if (row.category !== 'GENERAL' && row.category !== 'SITE') {
    throw new AppError('precondition_failed', '仅支持为 GENERAL 或 SITE 普通工单写入首次响应期限')
  }

  if (row.first_response_due_at !== null || computedDueAt === null) {
    return {
      ticketId: row.id,
      category: row.category,
      firstResponseDueAt: toIsoTimestamp(row.first_response_due_at),
      firstRespondedAt: toIsoTimestamp(row.first_responded_at),
      changed: false,
    }
  }

  const updatedRes = await tx.query<TicketDueRow>(
    `UPDATE ticket
        SET first_response_due_at = $3::timestamptz
      WHERE tenant_id = $1::uuid
        AND id = $2::uuid
        AND category IN ('GENERAL', 'SITE')
        AND first_response_due_at IS NULL
      RETURNING id, category, first_response_due_at, first_responded_at`,
    [tenantId, ticketId, computedDueAt.toISOString()],
  )
  const updated = updatedRes.rows[0]
  if (!updated || (updated.category !== 'GENERAL' && updated.category !== 'SITE')) {
    throw new AppError('conflict', '工单期限状态已并发变更')
  }

  return {
    ticketId: updated.id,
    category: updated.category,
    firstResponseDueAt: toIsoTimestamp(updated.first_response_due_at),
    firstRespondedAt: toIsoTimestamp(updated.first_responded_at),
    changed: true,
  }
}
