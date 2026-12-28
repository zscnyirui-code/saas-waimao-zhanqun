import type zhMessages from './messages.zh-CN.json'

export type NotificationRecoveryMessages = typeof zhMessages

export type DeliveryRecordStatus = 'delivered' | 'sent' | 'queued' | 'failed' | 'bounced' | 'complained'
export type RecoveryActorRole = 'owner' | 'admin' | 'editor' | 'sales' | 'finance' | 'viewer'

export const INQUIRIES_LIST_ENDPOINT = '/api/merchant/inquiries'

export interface InquirySummaryOption {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly buyerDisplay: string
  readonly channelLabel: string
  readonly receivedAtDisplay: string
}

export interface NormalizedDeliveryRecord {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly status: DeliveryRecordStatus
  readonly targetEmail: string
  readonly channel: string
  readonly failureReason: string | null
  readonly retryCount: number
  readonly lastAttemptAtIso: string | null
  readonly lastAttemptAtDisplay: string
  readonly isRecoverableFailure: boolean
  /** A newer queued or delivered copy exists, so there is nothing left to recover on this row. */
  readonly resent?: boolean
  readonly superseded?: boolean
}

export interface ParsedInquiryDeliveriesSnapshot {
  readonly inquiryId: string
  readonly inquiryShortRef: string
  readonly actorRole: RecoveryActorRole
  readonly canResend: boolean
  readonly mailChannelConfigured: boolean
  readonly records: readonly NormalizedDeliveryRecord[]
  readonly failedCount: number
  readonly deliveredCount: number
  readonly queuedCount: number
}

export type FallbackEmailValidationResult = { readonly ok: true; readonly email: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' }

export interface QueuedResendReceipt {
  /** What the server saw after trying to send. */
  readonly outcome?: 'queued' | 'sent' | 'failed'
  readonly deliveryShortRef: string
  readonly queueRef: string
  readonly targetEmail: string
  readonly mode: 'original' | 'fallback'
}

const RAW_UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const LOCAL_EMAIL_PART_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/
const DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const DOMAIN_TLD_RE = /^[A-Za-z]{2,24}$/

export function buildInquiryDeliveriesEndpoint(inquiryId: string): string {
  return `/api/merchant/inquiries/${encodeURIComponent(inquiryId.trim())}/deliveries`
}

export function buildDeliveryResendEndpoint(inquiryId: string, deliveryId: string): string {
  return `/api/merchant/inquiries/${encodeURIComponent(inquiryId.trim())}/deliveries/${encodeURIComponent(deliveryId.trim())}/resend`
}

function fnv1aHex(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function buildRecoveryScopeKey(tenantId: string, userId: string, locale: string): string {
  const left = fnv1aHex(`tenant:${tenantId.trim()}`)
  const right = fnv1aHex(`user:${userId.trim()}:${locale.trim()}`, 0x9e3779b9)
  return `inq-rec-${left}-${right}`
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toShortEntityRef(rawId: string, prefix: 'INQ' | 'DLV' | 'QUE' | 'SCP' | 'REF' = 'REF'): string {
  const clean = rawId.trim() || 'empty'
  const digest = fnv1aHex(`${prefix}:${clean}`).slice(0, 6).toUpperCase()
  return `${prefix}-${digest}`
}

export function redactRawUuids(value: string, prefix = 'REF'): string {
  if (!value) return ''
  const normalizedPrefix = (prefix.trim().toUpperCase() || 'REF') as 'INQ' | 'DLV' | 'QUE' | 'SCP' | 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, normalizedPrefix))
}

export function normalizeRecoveryActorRole(raw: unknown): RecoveryActorRole {
  if (typeof raw !== 'string') return 'admin'
  const lower = raw.trim().toLowerCase()
  if (lower === 'owner') return 'owner'
  if (lower === 'admin') return 'admin'
  if (lower === 'editor') return 'editor'
  if (lower === 'sales') return 'sales'
  if (lower === 'finance') return 'finance'
  if (lower === 'viewer' || lower === 'readonly' || lower === 'read_only') return 'viewer'
  return 'admin'
}

export function normalizeDeliveryStatus(raw: unknown): DeliveryRecordStatus {
  if (typeof raw !== 'string') return 'queued'
  const lower = raw.trim().toLowerCase()
  if (lower === 'bounced' || lower === 'hard_bounce' || lower === 'soft_bounce' || lower === 'bounce') {
    return 'bounced'
  }
  if (lower === 'complained') return 'complained'
  if (lower === 'failed' || lower === 'suppressed' || lower === 'rejected' || lower === 'error' || lower === 'undeliverable') {
    return 'failed'
  }
  // accepted by the provider is not yet in the buyer's mailbox
  if (lower === 'sent' || lower === 'accepted') return 'sent'
  if (lower === 'delivered' || lower === 'completed') return 'delivered'
  return 'queued'
}

export function isRecoverableDeliveryStatus(status: DeliveryRecordStatus): boolean {
  return status === 'failed' || status === 'bounced'
}

export function countFailedDeliveries(records: readonly Pick<NormalizedDeliveryRecord, 'status'>[]): number {
  let count = 0
  for (const item of records) {
    if (isRecoverableDeliveryStatus(item.status)) count += 1
  }
  return count
}

export function shouldRenderRecoveryPanel(
  input: readonly Pick<NormalizedDeliveryRecord, 'status'>[] | { readonly failedCount: number } | null | undefined,
): boolean {
  if (!input) return false
  if (Array.isArray(input)) {
    return countFailedDeliveries(input) > 0
  }
  const candidate = input as { readonly failedCount: number }
  return typeof candidate.failedCount === 'number' && candidate.failedCount > 0
}

export function validateFallbackEmail(raw: string): FallbackEmailValidationResult {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, reason: 'EMPTY' }
  }
  if (trimmed.length > 254 || /\s/.test(trimmed)) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }

  const atIndex = trimmed.indexOf('@')
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf('@')) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }

  const localPart = trimmed.slice(0, atIndex)
  const domainPart = trimmed.slice(atIndex + 1)

  if (
    localPart.length === 0 ||
    localPart.length > 64 ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    !LOCAL_EMAIL_PART_RE.test(localPart)
  ) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }

  if (domainPart.length === 0 || domainPart.length > 253 || domainPart.includes('..')) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }

  const labels = domainPart.split('.')
  if (labels.length < 2) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }
  for (const label of labels) {
    if (!label || label.length > 63 || !DOMAIN_LABEL_RE.test(label)) {
      return { ok: false, reason: 'INVALID_FORMAT' }
    }
  }
  const tld = labels[labels.length - 1] ?? ''
  if (!DOMAIN_TLD_RE.test(tld)) {
    return { ok: false, reason: 'INVALID_FORMAT' }
  }

  return { ok: true, email: trimmed }
}

export function formatIsoTimestampDisplay(iso: string | null | undefined): {
  readonly iso: string | null
  readonly display: string
} {
  if (typeof iso !== 'string' || !iso.trim()) {
    return { iso: null, display: '' }
  }
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) {
    return { iso: null, display: '' }
  }
  const normalizedIso = parsed.toISOString()
  return {
    iso: normalizedIso,
    display: `${normalizedIso.slice(0, 16).replace('T', ' ')} UTC`,
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function unwrapEnvelope(payload: unknown): unknown {
  const rec = asRecord(payload)
  if (!rec) return payload
  if ('data' in rec && rec.data !== undefined) return rec.data
  return rec
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const k of keys) {
    const val = obj[k]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  }
  return null
}

function pickNonNegativeInt(obj: Record<string, unknown>, keys: readonly string[], fallback = 0): number {
  for (const k of keys) {
    const val = obj[k]
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return Math.floor(val)
    }
  }
  return fallback
}

export function parseInquiriesListPayload(payload: unknown): readonly InquirySummaryOption[] {
  const unwrapped = unwrapEnvelope(payload)
  let rawItems: unknown[] = []
  if (Array.isArray(unwrapped)) {
    rawItems = unwrapped
  } else {
    const obj = asRecord(unwrapped)
    if (obj) {
      if (Array.isArray(obj.items)) rawItems = obj.items
      else if (Array.isArray(obj.inquiries)) rawItems = obj.inquiries
    }
  }

  const seen = new Set<string>()
  const out: InquirySummaryOption[] = []
  rawItems.forEach((entry, idx) => {
    const rec = asRecord(entry)
    if (!rec) return
    const rawId = pickString(rec, ['id', 'inquiryId']) ?? `inquiry-${idx + 1}`
    if (seen.has(rawId)) return
    seen.add(rawId)

    const shortRef = toShortEntityRef(rawId, 'INQ')
    const safeKey = `inq-${fnv1aHex(rawId)}-${idx}`
    const buyerRaw = pickString(rec, ['buyerCompany', 'buyerName', 'buyerEmail']) ?? shortRef
    const channelRaw = pickString(rec, ['channel']) ?? 'WEB'
    const ts = formatIsoTimestampDisplay(pickString(rec, ['receivedAtIso', 'updatedAtIso', 'createdAtIso']))

    out.push({
      rawId,
      safeKey,
      shortRef,
      buyerDisplay: redactRawUuids(buyerRaw, 'INQ'),
      channelLabel: redactRawUuids(channelRaw.toUpperCase(), 'REF'),
      receivedAtDisplay: ts.display,
    })
  })
  return out
}

export function parseDeliveriesSnapshotPayload(
  payload: unknown,
  fallbackInquiryId: string,
  options?: { readonly actorRole?: RecoveryActorRole; readonly forceMailChannelConfigured?: boolean },
): ParsedInquiryDeliveriesSnapshot {
  const unwrapped = unwrapEnvelope(payload)
  const container = asRecord(unwrapped)

  const inquiryId = (container ? pickString(container, ['inquiryId', 'id']) : null) ?? (fallbackInquiryId.trim() || 'default-inquiry')
  const inquiryShortRef = toShortEntityRef(inquiryId, 'INQ')

  const rawRole = container ? (container.actorRole ?? container.role) : undefined
  const actorRole = normalizeRecoveryActorRole(rawRole ?? options?.actorRole ?? 'admin')

  let mailChannelConfigured = true
  if (typeof options?.forceMailChannelConfigured === 'boolean') {
    mailChannelConfigured = options.forceMailChannelConfigured
  } else if (container) {
    if (typeof container.mailChannelConfigured === 'boolean') {
      mailChannelConfigured = container.mailChannelConfigured
    } else if (typeof container.channelConfigured === 'boolean') {
      mailChannelConfigured = container.channelConfigured
    }
  }

  const explicitCanResend = container && typeof container.canResend === 'boolean' ? container.canResend : true
  const explicitCanWrite = container && typeof container.canWrite === 'boolean' ? container.canWrite : true
  const canResend = actorRole !== 'viewer' && explicitCanResend && explicitCanWrite

  let rawList: unknown[] = []
  if (Array.isArray(unwrapped)) {
    rawList = unwrapped
  } else if (container) {
    if (Array.isArray(container.items)) rawList = container.items
    else if (Array.isArray(container.deliveries)) rawList = container.deliveries
    else if (Array.isArray(container.records)) rawList = container.records
    else if (Array.isArray(container.outboundMessages)) rawList = container.outboundMessages
  }

  const records: NormalizedDeliveryRecord[] = []
  rawList.forEach((entry, idx) => {
    const rec = asRecord(entry)
    if (!rec) return
    const rawId = pickString(rec, ['id', 'deliveryId']) ?? `delivery-${idx + 1}`
    const shortRef = toShortEntityRef(rawId, 'DLV')
    const safeKey = `dlv-${fnv1aHex(rawId)}-${idx}`
    const status = normalizeDeliveryStatus(rec.status)
    const rawEmail = pickString(rec, ['targetEmail', 'toEmail', 'recipient', 'email']) ?? ''
    const targetEmail = redactRawUuids(rawEmail, 'REF')
    const rawChannel = pickString(rec, ['channel', 'source']) ?? 'EMAIL'
    const rawReason = pickString(rec, ['failureReason', 'skipReason', 'errorMessage', 'reason'])
    const failureReason = rawReason ? redactRawUuids(rawReason, 'REF') : null
    const retryCount = pickNonNegativeInt(rec, ['retryCount', 'attempts', 'attemptCount'], 0)
    const rawLastAttempt = pickString(rec, ['lastAttemptAtIso', 'failedAtIso', 'deliveredAtIso', 'sentAtIso', 'updatedAtIso', 'createdAtIso'])
    const ts = formatIsoTimestampDisplay(rawLastAttempt)

    const resent = rec.resent === true
    records.push({
      rawId,
      safeKey,
      shortRef,
      status,
      targetEmail,
      channel: rawChannel.toUpperCase(),
      failureReason,
      retryCount,
      lastAttemptAtIso: ts.iso,
      lastAttemptAtDisplay: ts.display,
      isRecoverableFailure: isRecoverableDeliveryStatus(status) && !resent && rec.superseded !== true,
      resent,
      superseded: rec.superseded === true,
    })
  })

  return buildSnapshotWithRecountedRecords({
    inquiryId,
    inquiryShortRef,
    actorRole,
    canResend,
    mailChannelConfigured,
    records,
  })
}

export function buildSnapshotWithRecountedRecords(base: {
  readonly inquiryId: string
  readonly inquiryShortRef: string
  readonly actorRole: RecoveryActorRole
  readonly canResend: boolean
  readonly mailChannelConfigured: boolean
  readonly records: readonly NormalizedDeliveryRecord[]
}): ParsedInquiryDeliveriesSnapshot {
  let failedCount = 0
  let deliveredCount = 0
  let queuedCount = 0

  for (const r of base.records) {
    if (r.status === 'failed' || r.status === 'bounced') failedCount += r.resent || r.superseded ? 0 : 1
    else if (r.status === 'delivered') deliveredCount += 1
    else if (r.status === 'queued') queuedCount += 1
  }

  return {
    ...base,
    failedCount,
    deliveredCount,
    queuedCount,
  }
}

export function parseResendQueueResponse(
  payload: unknown,
  fallbackRecord: NormalizedDeliveryRecord,
  mode: 'original' | 'fallback',
  requestedTargetEmail: string,
): {
  readonly updatedRecord: NormalizedDeliveryRecord
  readonly receipt: QueuedResendReceipt
  readonly channelReportedUnconfigured: boolean
} {
  const unwrapped = unwrapEnvelope(payload)
  const rec = asRecord(unwrapped)

  if (rec && (rec.mailChannelConfigured === false || rec.channelConfigured === false)) {
    return {
      updatedRecord: fallbackRecord,
      receipt: {
        deliveryShortRef: fallbackRecord.shortRef,
        queueRef: toShortEntityRef(fallbackRecord.rawId, 'QUE'),
        targetEmail: requestedTargetEmail,
        mode,
      },
      channelReportedUnconfigured: true,
    }
  }

  const nextEmailRaw = (rec ? pickString(rec, ['targetEmail', 'toEmail', 'fallbackEmail', 'recipient']) : null) ?? requestedTargetEmail
  const nextEmail = redactRawUuids(nextEmailRaw, 'REF')
  const nextRetryCount = rec ? pickNonNegativeInt(rec, ['retryCount', 'attempts'], fallbackRecord.retryCount + 1) : fallbackRecord.retryCount + 1
  const rawQueueId = (rec ? pickString(rec, ['queueJobId', 'jobId', 'deliveryId', 'id']) : null) ?? fallbackRecord.rawId
  const queueRef = toShortEntityRef(rawQueueId, 'QUE')
  const rawQueuedAt = rec ? pickString(rec, ['queuedAtIso', 'updatedAtIso', 'createdAtIso']) : null
  const ts = formatIsoTimestampDisplay(rawQueuedAt ?? new Date().toISOString())

  const updatedRecord: NormalizedDeliveryRecord = {
    ...fallbackRecord,
    status: 'queued',
    targetEmail: nextEmail,
    failureReason: null,
    retryCount: nextRetryCount,
    lastAttemptAtIso: ts.iso,
    lastAttemptAtDisplay: ts.display,
    isRecoverableFailure: false,
  }

  return {
    updatedRecord,
    receipt: {
      deliveryShortRef: fallbackRecord.shortRef,
      queueRef,
      targetEmail: nextEmail,
      mode,
    },
    channelReportedUnconfigured: false,
  }
}

export function formatTemplateMessage(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (_full, key: string) => vars[key] ?? '')
}
