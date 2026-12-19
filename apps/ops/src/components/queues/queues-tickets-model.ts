// 运营台五队列真实计数、吉隆坡工作时间期限计算、工单乐观锁并发领取、完整处置流与通知降级重试纯领域模型（不声明 use client 以保持服务端/客户端边界纯净）。

export const OPS_FIVE_QUEUE_KEYS = ['kyb_verification', 'abuse_risk', 'merchant_support', 'chargeback_dispute', 'privacy_compliance'] as const

export type OpsFiveQueueKey = (typeof OPS_FIVE_QUEUE_KEYS)[number]

export type MalaysiaSlaState = 'normal' | 'expiring_soon' | 'overdue'

export interface MalaysiaSlaSnapshot {
  readonly state: MalaysiaSlaState
  readonly remainingBusinessMinutes: number
  readonly overdueBusinessMinutes: number
  readonly dueAtIso: string
  readonly dueAtKlFormatted: string
}

export type OpsTicketLifecycleStatus = 'unassigned' | 'in_progress' | 'replied' | 'waiting_merchant' | 'resolved'

export type OpsEmailNotificationState = 'not_triggered' | 'sent' | 'degraded_unconfigured' | 'degraded_send_failed'

export type OpsEmailChannelMode = 'configured_ok' | 'unconfigured' | 'send_failed'

export type OpsTicketErrorCode =
  | 'already_claimed_conflict'
  | 'resolution_required'
  | 'ticket_closed_immutable'
  | 'reply_body_required'
  | 'transfer_target_required'
  | 'transfer_reason_too_short'
  | 'staff_id_required'

export interface OpsTicketTransferEntry {
  readonly fromStaffId: string | null
  readonly toStaffId: string
  readonly toDisplayName: string
  readonly reason: string
  readonly transferredAt: string
}

export interface OpsTicketTimelineEntry {
  readonly id: string
  readonly at: string
  readonly actorStaffId: string
  readonly actorDisplayName: string | null
  readonly action: 'claim' | 'reply' | 'transfer' | 'waiting_merchant' | 'resolve' | 'retry_email'
  readonly detail: string
}

export interface OpsTicketRecord {
  readonly ticketId: string
  readonly tenantId: string
  readonly queue: OpsFiveQueueKey
  readonly subject: string
  readonly status: OpsTicketLifecycleStatus
  readonly version: number
  readonly assigneeStaffId: string | null
  readonly assigneeDisplayName: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly slaTargetBusinessMinutes: number
  readonly slaDueAt: string
  readonly firstRepliedAt: string | null
  readonly lastReplyBody: string | null
  readonly waitingMerchantNote: string | null
  readonly transferHistory: readonly OpsTicketTransferEntry[]
  readonly resolutionSummary: string | null
  readonly resolvedAt: string | null
  readonly resolvedByStaffId: string | null
  readonly emailNotificationState: OpsEmailNotificationState
  readonly inAppNotificationWritten: boolean
  readonly emailRetryCount: number
  readonly timeline: readonly OpsTicketTimelineEntry[]
}

export type OpsTicketMutationResult =
  | {
      readonly ok: true
      readonly ticket: OpsTicketRecord
    }
  | {
      readonly ok: false
      readonly errorCode: OpsTicketErrorCode
      readonly currentTicket: OpsTicketRecord
      readonly holderStaffId?: string | null
      readonly holderDisplayName?: string | null
    }

export interface OpsQueueCountEntry {
  readonly connected: boolean
  readonly count: number | null
  readonly badgeText: string
}

export const KUALA_LUMPUR_UTC_OFFSET_MS = 8 * 60 * 60 * 1000
export const MALAYSIA_WORKDAY_START_HOUR = 9
export const MALAYSIA_WORKDAY_END_HOUR = 18
export const MALAYSIA_EXPIRING_SOON_THRESHOLD_MINUTES = 60
export const MIN_DISPOSITION_REASON_LENGTH = 4

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const MINUTE_MS = 60 * 1000
const WORK_START_OFFSET_MS = MALAYSIA_WORKDAY_START_HOUR * HOUR_MS
const WORK_END_OFFSET_MS = MALAYSIA_WORKDAY_END_HOUR * HOUR_MS

export const DEFAULT_QUEUE_SLA_BUSINESS_MINUTES: Record<OpsFiveQueueKey, number> = {
  kyb_verification: 240,
  abuse_risk: 540,
  merchant_support: 540,
  chargeback_dispute: 1080,
  privacy_compliance: 1620,
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function toEpochMs(isoOrMs: string | number): number {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) {
    throw new Error('Invalid timestamp input')
  }
  return ms
}

function isMalaysiaWorkdayIndex(klDayIndex: number): boolean {
  const dow = new Date(klDayIndex * DAY_MS).getUTCDay()
  return dow >= 1 && dow <= 5
}

export function formatMalaysiaDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_UTC_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const hms = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${ymd} ${hms} UTC+8`
}

/**
 * 计算两个时刻之间经过的马来西亚工作时间毫秒数（Asia/Kuala_Lumpur, UTC+8，周一至周五 09:00–18:00）。
 */
export function calculateElapsedMalaysiaBusinessMs(fromIsoOrMs: string | number, toIsoOrMs: string | number): number {
  const startMs = toEpochMs(fromIsoOrMs)
  const endMs = toEpochMs(toIsoOrMs)
  if (endMs <= startMs) return 0

  const startKl = startMs + KUALA_LUMPUR_UTC_OFFSET_MS
  const endKl = endMs + KUALA_LUMPUR_UTC_OFFSET_MS
  const startDay = Math.floor(startKl / DAY_MS)
  const endDay = Math.floor(endKl / DAY_MS)

  let elapsedMs = 0
  for (let day = startDay; day <= endDay; day += 1) {
    if (!isMalaysiaWorkdayIndex(day)) continue
    const dayBase = day * DAY_MS
    const workStart = dayBase + WORK_START_OFFSET_MS
    const workEnd = dayBase + WORK_END_OFFSET_MS
    const segStart = Math.max(startKl, workStart)
    const segEnd = Math.min(endKl, workEnd)
    if (segEnd > segStart) {
      elapsedMs += segEnd - segStart
    }
  }
  return elapsedMs
}

export function calculateElapsedMalaysiaBusinessMinutes(fromIsoOrMs: string | number, toIsoOrMs: string | number): number {
  return Math.floor(calculateElapsedMalaysiaBusinessMs(fromIsoOrMs, toIsoOrMs) / MINUTE_MS)
}

/**
 * 从起点时刻按马来西亚工作时间（周一至周五 09:00–18:00，UTC+8）顺延指定工作分钟数，返回截止时刻 UTC ISO 字符串。
 */
export function addMalaysiaBusinessMinutes(startIsoOrMs: string | number, targetBusinessMinutes: number): string {
  const startMs = toEpochMs(startIsoOrMs)
  let remainingMs = Math.max(0, Math.round(targetBusinessMinutes * MINUTE_MS))
  let cursorKl = startMs + KUALA_LUMPUR_UTC_OFFSET_MS

  if (remainingMs === 0) {
    return new Date(startMs).toISOString()
  }

  while (remainingMs > 0) {
    const day = Math.floor(cursorKl / DAY_MS)
    const dayBase = day * DAY_MS
    const workStart = dayBase + WORK_START_OFFSET_MS
    const workEnd = dayBase + WORK_END_OFFSET_MS

    if (!isMalaysiaWorkdayIndex(day) || cursorKl >= workEnd) {
      cursorKl = (day + 1) * DAY_MS + WORK_START_OFFSET_MS
      continue
    }

    if (cursorKl < workStart) {
      cursorKl = workStart
    }

    const availableMs = workEnd - cursorKl
    if (remainingMs <= availableMs) {
      cursorKl += remainingMs
      remainingMs = 0
    } else {
      remainingMs -= availableMs
      cursorKl = (day + 1) * DAY_MS + WORK_START_OFFSET_MS
    }
  }

  return new Date(cursorKl - KUALA_LUMPUR_UTC_OFFSET_MS).toISOString()
}

/**
 * 计算马来西亚工作时间 SLA 剩余工作分钟数与超时三态（normal / expiring_soon <=60 工作分钟 / overdue）。
 */
export function computeMalaysiaSlaStatus(input: {
  readonly createdAt?: string | number
  readonly targetBusinessMinutes?: number
  readonly dueAt?: string | number
  readonly nowMs: number
}): MalaysiaSlaSnapshot {
  const dueAtIso =
    input.dueAt !== undefined
      ? new Date(toEpochMs(input.dueAt)).toISOString()
      : addMalaysiaBusinessMinutes(input.createdAt ?? input.nowMs, input.targetBusinessMinutes ?? 540)
  const dueMs = Date.parse(dueAtIso)
  const nowMs = input.nowMs

  if (nowMs < dueMs) {
    const remainingMs = calculateElapsedMalaysiaBusinessMs(nowMs, dueMs)
    const remainingBusinessMinutes = Math.ceil(remainingMs / MINUTE_MS)
    const state: MalaysiaSlaState = remainingBusinessMinutes <= MALAYSIA_EXPIRING_SOON_THRESHOLD_MINUTES ? 'expiring_soon' : 'normal'
    return {
      state,
      remainingBusinessMinutes,
      overdueBusinessMinutes: 0,
      dueAtIso,
      dueAtKlFormatted: formatMalaysiaDateTime(dueMs),
    }
  }

  const overdueMs = calculateElapsedMalaysiaBusinessMs(dueMs, nowMs)
  const overdueBusinessMinutes = Math.ceil(overdueMs / MINUTE_MS)
  return {
    state: 'overdue',
    remainingBusinessMinutes: overdueBusinessMinutes === 0 ? 0 : -overdueBusinessMinutes,
    overdueBusinessMinutes,
    dueAtIso,
    dueAtKlFormatted: formatMalaysiaDateTime(dueMs),
  }
}

/**
 * 计算五队列真实待办计数：未连接真库或该队列数据源尚未接入时诚实返回 null 与 "—"，绝不编造假队列数字。
 */
export function computeFiveQueueCounts(input: {
  readonly connected: boolean
  readonly items?: readonly OpsTicketRecord[]
  readonly connectedQueues?: ReadonlySet<OpsFiveQueueKey>
}): Record<OpsFiveQueueKey, OpsQueueCountEntry> {
  const hasGlobalFeed = input.connected && input.items !== undefined
  const counts: Record<OpsFiveQueueKey, number> = {
    kyb_verification: 0,
    abuse_risk: 0,
    merchant_support: 0,
    chargeback_dispute: 0,
    privacy_compliance: 0,
  }

  if (input.items) {
    for (const item of input.items) {
      if (item.status !== 'resolved') {
        counts[item.queue] += 1
      }
    }
  }

  const out = {} as Record<OpsFiveQueueKey, OpsQueueCountEntry>
  for (const key of OPS_FIVE_QUEUE_KEYS) {
    const queueConnected = input.connected && (input.connectedQueues ? input.connectedQueues.has(key) : hasGlobalFeed)
    if (!queueConnected) {
      out[key] = { connected: false, count: null, badgeText: '—' }
    } else {
      const value = counts[key]
      out[key] = { connected: true, count: value, badgeText: String(value) }
    }
  }
  return out
}

export function createOpsTicketRecord(input: {
  readonly ticketId: string
  readonly tenantId: string
  readonly queue?: OpsFiveQueueKey
  readonly subject: string
  readonly createdAt: string
  readonly slaTargetBusinessMinutes?: number
  readonly status?: OpsTicketLifecycleStatus
  readonly version?: number
  readonly assigneeStaffId?: string | null
  readonly assigneeDisplayName?: string | null
  readonly resolutionSummary?: string | null
  readonly emailNotificationState?: OpsEmailNotificationState
  readonly inAppNotificationWritten?: boolean
}): OpsTicketRecord {
  const queue = input.queue ?? 'merchant_support'
  const targetMinutes = input.slaTargetBusinessMinutes ?? DEFAULT_QUEUE_SLA_BUSINESS_MINUTES[queue]
  const createdIso = new Date(toEpochMs(input.createdAt)).toISOString()
  const dueIso = addMalaysiaBusinessMinutes(createdIso, targetMinutes)

  return {
    ticketId: input.ticketId.trim(),
    tenantId: input.tenantId.trim(),
    queue,
    subject: input.subject.trim(),
    status: input.status ?? 'unassigned',
    version: input.version ?? 1,
    assigneeStaffId: input.assigneeStaffId ?? null,
    assigneeDisplayName: input.assigneeDisplayName ?? null,
    createdAt: createdIso,
    updatedAt: createdIso,
    slaTargetBusinessMinutes: targetMinutes,
    slaDueAt: dueIso,
    firstRepliedAt: null,
    lastReplyBody: null,
    waitingMerchantNote: null,
    transferHistory: [],
    resolutionSummary: input.resolutionSummary ?? null,
    resolvedAt: input.status === 'resolved' ? createdIso : null,
    resolvedByStaffId: null,
    emailNotificationState: input.emailNotificationState ?? 'not_triggered',
    inAppNotificationWritten: input.inAppNotificationWritten ?? false,
    emailRetryCount: 0,
    timeline: [],
  }
}

function resolveEmailStateFromMode(mode: OpsEmailChannelMode | undefined): OpsEmailNotificationState {
  if (mode === 'configured_ok') return 'sent'
  if (mode === 'send_failed') return 'degraded_send_failed'
  return 'degraded_unconfigured'
}

/**
 * 工单并发乐观锁领取：校验结案不可变、expectedVersion 一致性与原处理人不覆盖原则。
 */
export function claimOpsTicket(
  ticket: OpsTicketRecord,
  input: {
    readonly staffId: string
    readonly staffDisplayName: string
    readonly expectedVersion: number
    readonly nowMs?: number
  },
): OpsTicketMutationResult {
  if (ticket.status === 'resolved') {
    return { ok: false, errorCode: 'ticket_closed_immutable', currentTicket: ticket }
  }

  const staffId = typeof input.staffId === 'string' ? input.staffId.trim() : ''
  if (staffId === '') {
    return { ok: false, errorCode: 'staff_id_required', currentTicket: ticket }
  }

  const hasOtherAssignee = ticket.assigneeStaffId !== null && ticket.assigneeStaffId !== staffId
  const versionMismatch = input.expectedVersion !== ticket.version
  if (hasOtherAssignee || versionMismatch) {
    return {
      ok: false,
      errorCode: 'already_claimed_conflict',
      currentTicket: ticket,
      holderStaffId: ticket.assigneeStaffId,
      holderDisplayName: ticket.assigneeDisplayName,
    }
  }

  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString()
  const displayName = input.staffDisplayName.trim() || staffId
  const nextVersion = ticket.version + 1

  return {
    ok: true,
    ticket: {
      ...ticket,
      status: ticket.status === 'unassigned' ? 'in_progress' : ticket.status,
      version: nextVersion,
      assigneeStaffId: staffId,
      assigneeDisplayName: displayName,
      updatedAt: nowIso,
      timeline: [
        ...ticket.timeline,
        {
          id: `${ticket.ticketId}-evt-${nextVersion}`,
          at: nowIso,
          actorStaffId: staffId,
          actorDisplayName: displayName,
          action: 'claim',
          detail: displayName,
        },
      ],
    },
  }
}

/**
 * 回复商户：写入站内通知并按外部邮件通道配置状态推进（未配置或发送失败时进入诚实降级态）。
 */
export function replyOpsTicket(
  ticket: OpsTicketRecord,
  input: {
    readonly actorStaffId: string
    readonly actorDisplayName?: string
    readonly replyBody: string
    readonly emailChannelMode?: OpsEmailChannelMode
    readonly nowMs?: number
  },
): OpsTicketMutationResult {
  if (ticket.status === 'resolved') {
    return { ok: false, errorCode: 'ticket_closed_immutable', currentTicket: ticket }
  }

  const actorId = typeof input.actorStaffId === 'string' ? input.actorStaffId.trim() : ''
  if (actorId === '') {
    return { ok: false, errorCode: 'staff_id_required', currentTicket: ticket }
  }

  const body = typeof input.replyBody === 'string' ? input.replyBody.trim() : ''
  if (body === '') {
    return { ok: false, errorCode: 'reply_body_required', currentTicket: ticket }
  }

  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString()
  const actorName = input.actorDisplayName?.trim() || null
  const nextVersion = ticket.version + 1
  const emailState = resolveEmailStateFromMode(input.emailChannelMode)

  return {
    ok: true,
    ticket: {
      ...ticket,
      status: 'replied',
      version: nextVersion,
      assigneeStaffId: ticket.assigneeStaffId ?? actorId,
      assigneeDisplayName: ticket.assigneeDisplayName ?? actorName ?? actorId,
      updatedAt: nowIso,
      firstRepliedAt: ticket.firstRepliedAt ?? nowIso,
      lastReplyBody: body,
      inAppNotificationWritten: true,
      emailNotificationState: emailState,
      timeline: [
        ...ticket.timeline,
        {
          id: `${ticket.ticketId}-evt-${nextVersion}`,
          at: nowIso,
          actorStaffId: actorId,
          actorDisplayName: actorName,
          action: 'reply',
          detail: body,
        },
      ],
    },
  }
}

/**
 * 转交同事：强制要求接收人与不少于 4 个字符的转交原因。
 */
export function transferOpsTicket(
  ticket: OpsTicketRecord,
  input: {
    readonly actorStaffId: string
    readonly actorDisplayName?: string
    readonly targetStaffId: string
    readonly targetDisplayName?: string
    readonly reason: string
    readonly nowMs?: number
  },
): OpsTicketMutationResult {
  if (ticket.status === 'resolved') {
    return { ok: false, errorCode: 'ticket_closed_immutable', currentTicket: ticket }
  }

  const actorId = typeof input.actorStaffId === 'string' ? input.actorStaffId.trim() : ''
  if (actorId === '') {
    return { ok: false, errorCode: 'staff_id_required', currentTicket: ticket }
  }

  const targetId = typeof input.targetStaffId === 'string' ? input.targetStaffId.trim() : ''
  if (targetId === '') {
    return { ok: false, errorCode: 'transfer_target_required', currentTicket: ticket }
  }

  const trimmedReason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (trimmedReason.length < MIN_DISPOSITION_REASON_LENGTH) {
    return { ok: false, errorCode: 'transfer_reason_too_short', currentTicket: ticket }
  }

  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString()
  const targetName = input.targetDisplayName?.trim() || targetId
  const nextVersion = ticket.version + 1

  return {
    ok: true,
    ticket: {
      ...ticket,
      status: 'in_progress',
      version: nextVersion,
      assigneeStaffId: targetId,
      assigneeDisplayName: targetName,
      updatedAt: nowIso,
      transferHistory: [
        ...ticket.transferHistory,
        {
          fromStaffId: ticket.assigneeStaffId,
          toStaffId: targetId,
          toDisplayName: targetName,
          reason: trimmedReason,
          transferredAt: nowIso,
        },
      ],
      timeline: [
        ...ticket.timeline,
        {
          id: `${ticket.ticketId}-evt-${nextVersion}`,
          at: nowIso,
          actorStaffId: actorId,
          actorDisplayName: input.actorDisplayName?.trim() || null,
          action: 'transfer',
          detail: `${targetName}: ${trimmedReason}`,
        },
      ],
    },
  }
}

/**
 * 标记为等待商户补充（waiting_merchant）。
 */
export function markOpsTicketWaitingMerchant(
  ticket: OpsTicketRecord,
  input: {
    readonly actorStaffId: string
    readonly actorDisplayName?: string
    readonly note?: string
    readonly emailChannelMode?: OpsEmailChannelMode
    readonly nowMs?: number
  },
): OpsTicketMutationResult {
  if (ticket.status === 'resolved') {
    return { ok: false, errorCode: 'ticket_closed_immutable', currentTicket: ticket }
  }

  const actorId = typeof input.actorStaffId === 'string' ? input.actorStaffId.trim() : ''
  if (actorId === '') {
    return { ok: false, errorCode: 'staff_id_required', currentTicket: ticket }
  }

  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString()
  const note = input.note?.trim() || null
  const nextVersion = ticket.version + 1

  return {
    ok: true,
    ticket: {
      ...ticket,
      status: 'waiting_merchant',
      version: nextVersion,
      updatedAt: nowIso,
      waitingMerchantNote: note,
      inAppNotificationWritten: input.emailChannelMode !== undefined ? true : ticket.inAppNotificationWritten,
      emailNotificationState: input.emailChannelMode !== undefined ? resolveEmailStateFromMode(input.emailChannelMode) : ticket.emailNotificationState,
      timeline: [
        ...ticket.timeline,
        {
          id: `${ticket.ticketId}-evt-${nextVersion}`,
          at: nowIso,
          actorStaffId: actorId,
          actorDisplayName: input.actorDisplayName?.trim() || null,
          action: 'waiting_merchant',
          detail: note ?? 'waiting_merchant',
        },
      ],
    },
  }
}

/**
 * 结案归档：必须填写不少于 4 个字符的处理结果摘要（缺失返回 resolution_required）；一旦进入 resolved 终态永久不可变。
 */
export function resolveOpsTicket(
  ticket: OpsTicketRecord,
  input: {
    readonly actorStaffId: string
    readonly actorDisplayName?: string
    readonly resolutionSummary: string
    readonly emailChannelMode?: OpsEmailChannelMode
    readonly nowMs?: number
  },
): OpsTicketMutationResult {
  if (ticket.status === 'resolved') {
    return { ok: false, errorCode: 'ticket_closed_immutable', currentTicket: ticket }
  }

  const actorId = typeof input.actorStaffId === 'string' ? input.actorStaffId.trim() : ''
  if (actorId === '') {
    return { ok: false, errorCode: 'staff_id_required', currentTicket: ticket }
  }

  const summary = typeof input.resolutionSummary === 'string' ? input.resolutionSummary.trim() : ''
  if (summary.length < MIN_DISPOSITION_REASON_LENGTH) {
    return { ok: false, errorCode: 'resolution_required', currentTicket: ticket }
  }

  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString()
  const nextVersion = ticket.version + 1

  return {
    ok: true,
    ticket: {
      ...ticket,
      status: 'resolved',
      version: nextVersion,
      updatedAt: nowIso,
      resolutionSummary: summary,
      resolvedAt: nowIso,
      resolvedByStaffId: actorId,
      inAppNotificationWritten: true,
      emailNotificationState: input.emailChannelMode !== undefined ? resolveEmailStateFromMode(input.emailChannelMode) : ticket.emailNotificationState,
      timeline: [
        ...ticket.timeline,
        {
          id: `${ticket.ticketId}-evt-${nextVersion}`,
          at: nowIso,
          actorStaffId: actorId,
          actorDisplayName: input.actorDisplayName?.trim() || null,
          action: 'resolve',
          detail: summary,
        },
      ],
    },
  }
}

/**
 * 尝试重开工单：一旦处于 resolved 结案终态，严格拒绝并返回 ticket_closed_immutable。
 */
export function reopenOpsTicket(
  ticket: OpsTicketRecord,
  _input: {
    readonly actorStaffId: string
    readonly reason?: string
    readonly nowMs?: number
  },
): OpsTicketMutationResult {
  if (ticket.status === 'resolved') {
    return { ok: false, errorCode: 'ticket_closed_immutable', currentTicket: ticket }
  }
  return { ok: true, ticket }
}

/**
 * 仅重试外部邮件通知：不改写工单会话内容与生命周期状态，仅针对外部邮件通道执行重试。
 */
export function retryOpsTicketEmail(
  ticket: OpsTicketRecord,
  input: {
    readonly actorStaffId: string
    readonly actorDisplayName?: string
    readonly emailChannelMode: OpsEmailChannelMode
    readonly nowMs?: number
  },
): OpsTicketMutationResult {
  const actorId = typeof input.actorStaffId === 'string' ? input.actorStaffId.trim() : ''
  if (actorId === '') {
    return { ok: false, errorCode: 'staff_id_required', currentTicket: ticket }
  }

  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString()
  const nextEmailState = resolveEmailStateFromMode(input.emailChannelMode)
  const nextRetryCount = ticket.emailRetryCount + 1

  return {
    ok: true,
    ticket: {
      ...ticket,
      updatedAt: nowIso,
      inAppNotificationWritten: true,
      emailNotificationState: nextEmailState,
      emailRetryCount: nextRetryCount,
      timeline: [
        ...ticket.timeline,
        {
          id: `${ticket.ticketId}-email-retry-${nextRetryCount}`,
          at: nowIso,
          actorStaffId: actorId,
          actorDisplayName: input.actorDisplayName?.trim() || null,
          action: 'retry_email',
          detail: nextEmailState,
        },
      ],
    },
  }
}

export interface OpsTicketStore {
  getSnapshot(): OpsTicketRecord
  claim(input: Parameters<typeof claimOpsTicket>[1]): OpsTicketMutationResult
  reply(input: Parameters<typeof replyOpsTicket>[1]): OpsTicketMutationResult
  transfer(input: Parameters<typeof transferOpsTicket>[1]): OpsTicketMutationResult
  markWaitingMerchant(input: Parameters<typeof markOpsTicketWaitingMerchant>[1]): OpsTicketMutationResult
  resolve(input: Parameters<typeof resolveOpsTicket>[1]): OpsTicketMutationResult
  reopen(input: Parameters<typeof reopenOpsTicket>[1]): OpsTicketMutationResult
  retryEmail(input: Parameters<typeof retryOpsTicketEmail>[1]): OpsTicketMutationResult
}

export function createOpsTicketStore(initialTicket: OpsTicketRecord): OpsTicketStore {
  let state = initialTicket

  return {
    getSnapshot() {
      return state
    },
    claim(input) {
      const res = claimOpsTicket(state, input)
      if (res.ok) state = res.ticket
      return res
    },
    reply(input) {
      const res = replyOpsTicket(state, input)
      if (res.ok) state = res.ticket
      return res
    },
    transfer(input) {
      const res = transferOpsTicket(state, input)
      if (res.ok) state = res.ticket
      return res
    },
    markWaitingMerchant(input) {
      const res = markOpsTicketWaitingMerchant(state, input)
      if (res.ok) state = res.ticket
      return res
    },
    resolve(input) {
      const res = resolveOpsTicket(state, input)
      if (res.ok) state = res.ticket
      return res
    },
    reopen(input) {
      const res = reopenOpsTicket(state, input)
      if (res.ok) state = res.ticket
      return res
    },
    retryEmail(input) {
      const res = retryOpsTicketEmail(state, input)
      if (res.ok) state = res.ticket
      return res
    },
  }
}
