// 询盘双语回复工作台十类子状态、三大真实业务动作校验、分渠道送达恢复与升级时间线纯同构领域模型（无客户端指令、零副作用）。

import type { EnabledAdminLocale } from '@platform/i18n'
import { toShortQuoteRef } from '@/app/quotes/editor/[quoteId]/quote-editor-model'

export const INQUIRY_STUDIO_STATES = [
  'spam',
  'quarantine',
  'converted_quote',
  'internal_note',
  'attachment_preview',
  'needs_approval',
  'blocked',
  'send_failed_retry',
  'sent_receipt',
  'readonly_non_assignee',
] as const

export type InquiryStudioState = (typeof INQUIRY_STUDIO_STATES)[number]

export const INQUIRY_ACTOR_ROLES = ['owner', 'admin', 'member', 'viewer'] as const
export type InquiryActorRole = (typeof INQUIRY_ACTOR_ROLES)[number]

export const INQUIRY_DELIVERY_CHANNELS = ['email', 'in_app', 'web_push', 'whatsapp', 'telegram', 'wechat', 'zalo'] as const
export type InquiryDeliveryChannel = (typeof INQUIRY_DELIVERY_CHANNELS)[number]

export type InquiryDeliveryStatus = 'delivered' | 'sent' | 'queued' | 'failed' | 'retrying' | 'unconfigured' | 'complained'

export type InquiryShortRefPrefix = 'INQ' | 'DRF' | 'QTE' | 'DLV' | 'EVT' | 'ATT' | 'MBR' | 'REF'

export type ReplyDraftTone = 'SHORT' | 'DETAILED' | 'FOLLOW_UP'

export const INQUIRY_API_ENDPOINTS = {
  list: '/api/merchant/inquiries',
  detail: (inquiryId: string): string => `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}`,
  patchInquiry: (inquiryId: string): string => `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}`,
  replyDraft: (inquiryId: string): string => `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/reply-draft`,
  replySend: (inquiryId: string): string => `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/reply-send`,
  quoteDrafts: (inquiryId: string): string => `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/quote-drafts`,
  deliveries: (inquiryId: string): string => `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/deliveries`,
  deliveryRetry: (inquiryId: string, deliveryId: string): string =>
    `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/deliveries/${encodeURIComponent(deliveryId)}/retry`,
  events: (inquiryId: string): string => `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/events`,
  quoteWorkbenchHref: (quoteId: string): string => `/quotes?quote=${encodeURIComponent(quoteId)}`,
} as const

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
const ESCALATION_EVENT_RE = /ESCALAT|OVERDUE|SLA_TIMEOUT|SLA_BREACH/i

const STUDIO_STATE_SET: ReadonlySet<string> = new Set(INQUIRY_STUDIO_STATES)

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function toShortInquiryRef(rawId: string, prefix: InquiryShortRefPrefix = 'REF'): string {
  const cleaned = String(rawId ?? '').trim()
  if (!cleaned) return `${prefix}-00000000`
  return `${prefix}-${fnv1aHex(cleaned.toLowerCase())}`
}

export function redactRawUuids(value: string, prefix: InquiryShortRefPrefix = 'REF'): string {
  if (!value) return ''
  return String(value).replace(RAW_UUID_GLOBAL_RE, (matched) => toShortInquiryRef(matched, prefix))
}

export function buildInquiryStudioScopeKey(tenantId: string, userId: string, locale: string): string {
  return `inq-studio-${fnv1aHex(`${tenantId}:${userId}:${locale}`)}`
}

export function buildIdempotencyKey(prefix: string, inquiryId: string, seed: string | number = 1): string {
  const safePrefix =
    String(prefix ?? 'act')
      .replace(/[^A-Za-z0-9_.-]/g, '')
      .slice(0, 24) || 'act'
  const safeSeed =
    String(seed ?? 1)
      .replace(/[^A-Za-z0-9_.-]/g, '')
      .slice(0, 24) || '1'
  return `inq_${safePrefix}_${fnv1aHex(inquiryId)}_${safeSeed}`
}

export function normalizeInquiryActorRole(raw: string | null | undefined): InquiryActorRole {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (normalized === 'owner') return 'owner'
  if (normalized === 'admin') return 'admin'
  if (normalized === 'viewer' || normalized === 'readonly' || normalized === 'read_only') return 'viewer'
  if (normalized === 'member' || normalized === 'sales' || normalized === 'editor' || normalized === 'finance') return 'member'
  return 'viewer'
}

export interface InquiryPendingFieldInput {
  readonly key: string
  readonly kind: 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'
  readonly label: string
}

export interface NormalizedInquiryPendingField {
  readonly key: string
  readonly kind: 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'
  readonly label: string
}

export interface InquiryAttachmentInput {
  readonly id: string
  readonly fileName: string
  readonly mimeType?: string | null
  readonly sizeLabel: string
  readonly scanStatus?: 'clean' | 'pending' | 'quarantined' | string
  readonly safeSummary?: string | null
}

export interface NormalizedInquiryAttachment {
  readonly id: string
  readonly shortRef: string
  readonly fileName: string
  readonly mimeType: string
  readonly sizeLabel: string
  readonly scanStatus: 'clean' | 'pending' | 'quarantined'
  readonly safeSummary: string
}

export interface InquiryReplyDraftInput {
  readonly id: string
  readonly status?: 'DRAFT' | 'NEEDS_APPROVAL' | 'BLOCKED' | 'FAILED' | 'SENT' | string
  readonly tone?: ReplyDraftTone | string | null
  readonly language?: string | null
  readonly subject?: string | null
  readonly body?: string | null
  readonly translation?: string | null
  readonly translationLocale?: 'zh-CN' | 'en' | string | null
  readonly pendingFields?: readonly InquiryPendingFieldInput[]
  readonly sentAtIso?: string | null
  readonly channelConfigured?: boolean
  readonly deliveryEnvironment?: 'SANDBOX_QUEUE' | 'LIVE' | string | null
  readonly blockReason?: string | null
  readonly blockSuggestion?: string | null
  readonly failureReason?: string | null
}

export interface NormalizedInquiryReplyDraft {
  readonly id: string
  readonly shortRef: string
  readonly status: 'DRAFT' | 'NEEDS_APPROVAL' | 'BLOCKED' | 'FAILED' | 'SENT'
  readonly tone: ReplyDraftTone
  readonly language: string
  readonly subject: string
  readonly body: string
  readonly translation: string | null
  readonly translationLocale: 'zh-CN' | 'en' | null
  readonly pendingFields: readonly NormalizedInquiryPendingField[]
  readonly sentAtIso: string | null
  readonly channelConfigured: boolean
  readonly deliveryEnvironment: 'SANDBOX_QUEUE' | 'LIVE'
  readonly blockReason: string | null
  readonly blockSuggestion: string | null
  readonly failureReason: string | null
}

export interface InquiryDeliveryRecordInput {
  readonly id: string
  readonly channel: InquiryDeliveryChannel | string
  readonly status: InquiryDeliveryStatus | string
  readonly recipientMasked?: string | null
  readonly attempts?: number
  readonly updatedAtIso?: string | null
  readonly failureReason?: string | null
}

export interface NormalizedInquiryDeliveryRecord {
  readonly id: string
  readonly shortRef: string
  readonly channel: InquiryDeliveryChannel
  readonly status: InquiryDeliveryStatus
  readonly recipientMasked: string
  readonly attempts: number
  readonly updatedAtIso: string
  readonly failureReason: string | null
}

export interface InquiryLifecycleEventInput {
  readonly id: string
  readonly kind?: string | null
  readonly type?: string | null
  readonly isEscalatedOverdue?: boolean
  readonly escalationLevel?: string | null
  readonly actorDisplay?: string | null
  readonly summary?: string | null
  readonly occurredAtIso?: string | null
}

export interface NormalizedInquiryLifecycleEvent {
  readonly id: string
  readonly shortRef: string
  readonly kind: string
  readonly isEscalatedOverdue: boolean
  readonly escalationLevel: string | null
  readonly actorDisplay: string
  readonly summary: string | null
  readonly occurredAtIso: string
}

export interface InquiryStudioItemInput {
  readonly id: string
  readonly reference?: string | null
  readonly buyerName?: string | null
  readonly buyerCompany?: string | null
  readonly buyerCountry?: string | null
  readonly buyerEmail?: string | null
  readonly buyerPhone?: string | null
  readonly shippingAddress?: string | null
  readonly hasShippingAddress?: boolean
  readonly preferredCallTime?: string | null
  readonly channel?: string | null
  readonly status?: string | null
  readonly isMine?: boolean
  readonly assigneeDisplay?: string | null
  /** The subject the buyer wrote, when there is one. */
  readonly subject?: string | null
  readonly message?: string | null
  readonly receivedAtIso?: string | null
  readonly piiRedacted?: boolean
  readonly buyerErased?: boolean
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
  readonly subState?: InquiryStudioState | null
  readonly linkedQuoteId?: string | null
  readonly internalNote?: string | null
  readonly attachments?: readonly InquiryAttachmentInput[]
  readonly draft?: InquiryReplyDraftInput | null
  readonly deliveries?: readonly InquiryDeliveryRecordInput[]
  readonly events?: readonly InquiryLifecycleEventInput[]
}

export interface NormalizedInquiryStudioItem {
  readonly id: string
  readonly shortRef: string
  readonly buyerName: string
  readonly buyerCompany: string
  readonly buyerCountry: string
  readonly buyerEmail: string
  readonly buyerPhone: string
  readonly shippingAddress: string | null
  readonly hasShippingAddress?: boolean
  readonly preferredCallTime: string | null
  readonly channel: string
  readonly status: string
  readonly isMine: boolean
  readonly assigneeDisplay: string | null
  readonly subject: string | null
  readonly message: string
  readonly receivedAtIso: string
  readonly piiRedacted: boolean
  readonly buyerErased?: boolean
  readonly sellerNameMissing?: boolean
  readonly sellerNameSeen?: string
  readonly subState: InquiryStudioState | null
  readonly linkedQuoteId: string | null
  readonly linkedQuoteShortRef: string | null
  readonly internalNote: string | null
  readonly attachments: readonly NormalizedInquiryAttachment[]
  readonly draft: NormalizedInquiryReplyDraft | null
  readonly deliveries: readonly NormalizedInquiryDeliveryRecord[] | null
  readonly events: readonly NormalizedInquiryLifecycleEvent[] | null
}

export interface InquiryStudioSnapshotInput {
  readonly actorRole?: InquiryActorRole | string | null
  readonly actorMemberId?: string | null
  readonly channelConfigured?: boolean
  readonly initialSelectedInquiryId?: string | null
  readonly inquiries?: readonly InquiryStudioItemInput[]
}

export interface NormalizedInquiryStudioSnapshot {
  readonly actorRole: InquiryActorRole
  readonly actorMemberShortRef: string | null
  readonly channelConfigured: boolean
  readonly initialSelectedInquiryId: string | null
  readonly inquiries: readonly NormalizedInquiryStudioItem[]
}

function normalizeTone(raw: string | null | undefined): ReplyDraftTone {
  const upper = String(raw ?? '')
    .trim()
    .toUpperCase()
  if (upper === 'SHORT' || upper === 'FOLLOW_UP' || upper === 'DETAILED') return upper
  return 'DETAILED'
}

function normalizeDraftStatus(raw: string | null | undefined): NormalizedInquiryReplyDraft['status'] {
  const upper = String(raw ?? '')
    .trim()
    .toUpperCase()
  if (upper === 'NEEDS_APPROVAL' || upper === 'BLOCKED' || upper === 'FAILED' || upper === 'SENT') return upper
  return 'DRAFT'
}

function normalizeDeliveryChannel(raw: string | null | undefined): InquiryDeliveryChannel {
  const lower = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (
    lower === 'email' ||
    lower === 'in_app' ||
    lower === 'web_push' ||
    lower === 'whatsapp' ||
    lower === 'telegram' ||
    lower === 'wechat' ||
    lower === 'zalo'
  ) {
    return lower
  }
  return 'in_app'
}

function normalizeDeliveryStatus(raw: string | null | undefined): InquiryDeliveryStatus {
  const lower = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (lower === 'delivered') return 'delivered'
  if (lower === 'sent' || lower === 'accepted') return 'sent'
  if (lower === 'failed' || lower === 'bounced' || lower === 'rejected') return 'failed'
  if (lower === 'retrying' || lower === 'waiting') return 'retrying'
  if (lower === 'complained') return 'complained'
  if (lower === 'unconfigured') return 'unconfigured'
  return 'queued'
}

export type InquiryMailRefusal = 'bounced' | 'complained' | 'blocked' | 'paused' | 'daily_limit'

/** Why the platform refuses this mail (stored reason of migrations 0540 and 1400, or a paused workspace); null: a retry can help. */
export function inquiryMailRefusal(reason: string | null | undefined): InquiryMailRefusal | null {
  if (reason === 'bounce:permanent' || reason === 'suppressed:hard_bounce') return 'bounced'
  if (reason === 'complaint' || reason === 'suppressed:complaint') return 'complained'
  if (reason === 'sending_paused') return 'paused'
  if (reason === 'daily_limit') return 'daily_limit'
  return reason?.startsWith('suppressed:') ? 'blocked' : null
}

/** A failure reason fit to print: the stored delivery codes are not. */
export function inquiryFailureText(reason: string | null | undefined): string | null {
  return !reason || inquiryMailRefusal(reason) || reason.startsWith('bounce:') ? null : reason
}

export function normalizeInquiryAttachment(input: InquiryAttachmentInput, index = 0): NormalizedInquiryAttachment {
  const rawId = String(input.id ?? '').trim() || `att-${index + 1}`
  const scanNorm = String(input.scanStatus ?? 'clean')
    .trim()
    .toLowerCase()
  const scanStatus: NormalizedInquiryAttachment['scanStatus'] = scanNorm === 'quarantined' ? 'quarantined' : scanNorm === 'pending' ? 'pending' : 'clean'

  return {
    id: rawId,
    shortRef: toShortInquiryRef(rawId, 'ATT'),
    fileName: redactRawUuids(String(input.fileName ?? '').trim() || `attachment-${index + 1}.pdf`, 'ATT'),
    mimeType: redactRawUuids(String(input.mimeType ?? '').trim() || 'application/octet-stream', 'ATT'),
    sizeLabel: redactRawUuids(String(input.sizeLabel ?? '').trim() || '—', 'ATT'),
    scanStatus,
    safeSummary: redactRawUuids(String(input.safeSummary ?? '').trim(), 'ATT'),
  }
}

export function normalizeInquiryReplyDraft(input: InquiryReplyDraftInput, defaultChannelConfigured = false): NormalizedInquiryReplyDraft {
  const rawId = String(input.id ?? '').trim() || 'draft-1'
  const rawLang = String(input.language ?? 'en').trim()
  const language = LANGUAGE_TAG_RE.test(rawLang) ? rawLang : 'en'
  const trimmedTranslation = String(input.translation ?? '').trim()
  const translation = trimmedTranslation ? redactRawUuids(trimmedTranslation, 'DRF') : null
  const rawTransLocale = String(input.translationLocale ?? '').trim()
  const translationLocale: 'zh-CN' | 'en' | null = translation ? (rawTransLocale === 'en' ? 'en' : 'zh-CN') : null
  const channelConfigured = input.channelConfigured ?? defaultChannelConfigured
  const deliveryEnvironment: 'SANDBOX_QUEUE' | 'LIVE' =
    String(input.deliveryEnvironment ?? '').toUpperCase() === 'LIVE' && channelConfigured ? 'LIVE' : 'SANDBOX_QUEUE'

  const pendingFields: NormalizedInquiryPendingField[] = (input.pendingFields ?? []).map((pf, idx) => ({
    key: redactRawUuids(String(pf.key ?? '').trim() || `field_${idx + 1}`, 'DRF'),
    kind: pf.kind === 'PRICE' || pf.kind === 'LEAD_TIME' || pf.kind === 'CERTIFICATION' ? pf.kind : 'OTHER',
    label: redactRawUuids(String(pf.label ?? '').trim() || `Pending item ${idx + 1}`, 'DRF'),
  }))

  return {
    id: rawId,
    shortRef: toShortInquiryRef(rawId, 'DRF'),
    status: normalizeDraftStatus(input.status),
    tone: normalizeTone(input.tone),
    language,
    subject: redactRawUuids(String(input.subject ?? '').trim(), 'DRF'),
    body: redactRawUuids(String(input.body ?? '').trim(), 'DRF'),
    translation,
    translationLocale,
    pendingFields,
    sentAtIso: input.sentAtIso ? redactRawUuids(String(input.sentAtIso).trim(), 'DRF') : null,
    channelConfigured,
    deliveryEnvironment,
    blockReason: input.blockReason ? redactRawUuids(String(input.blockReason).trim(), 'DRF') : null,
    blockSuggestion: input.blockSuggestion ? redactRawUuids(String(input.blockSuggestion).trim(), 'DRF') : null,
    failureReason: input.failureReason ? redactRawUuids(String(input.failureReason).trim(), 'DRF') : null,
  }
}

export function normalizeInquiryDeliveries(list: readonly InquiryDeliveryRecordInput[] | null | undefined): readonly NormalizedInquiryDeliveryRecord[] {
  if (!Array.isArray(list)) return []
  return list.map((item, idx) => {
    const rawId = String(item.id ?? '').trim() || `delivery-${idx + 1}`
    const attempts = typeof item.attempts === 'number' && Number.isInteger(item.attempts) && item.attempts >= 1 ? item.attempts : 1
    return {
      id: rawId,
      shortRef: toShortInquiryRef(rawId, 'DLV'),
      channel: normalizeDeliveryChannel(item.channel),
      status: normalizeDeliveryStatus(item.status),
      recipientMasked: redactRawUuids(String(item.recipientMasked ?? '').trim() || '—', 'DLV'),
      attempts,
      updatedAtIso: redactRawUuids(String(item.updatedAtIso ?? '').trim(), 'DLV'),
      failureReason: item.failureReason ? redactRawUuids(String(item.failureReason).trim(), 'DLV') : null,
    }
  })
}

export function normalizeInquiryEvents(list: readonly InquiryLifecycleEventInput[] | null | undefined): readonly NormalizedInquiryLifecycleEvent[] {
  if (!Array.isArray(list)) return []
  return list.map((item, idx) => {
    const rawId = String(item.id ?? '').trim() || `event-${idx + 1}`
    const rawKind = String(item.kind ?? item.type ?? 'EVENT').trim() || 'EVENT'
    const isEscalatedOverdue = Boolean(item.isEscalatedOverdue) || ESCALATION_EVENT_RE.test(rawKind)
    return {
      id: rawId,
      shortRef: toShortInquiryRef(rawId, 'EVT'),
      kind: redactRawUuids(rawKind, 'EVT'),
      isEscalatedOverdue,
      escalationLevel: item.escalationLevel ? redactRawUuids(String(item.escalationLevel).trim(), 'EVT') : null,
      actorDisplay: redactRawUuids(String(item.actorDisplay ?? '').trim() || 'System', 'MBR'),
      summary: item.summary ? redactRawUuids(String(item.summary).trim(), 'EVT') : null,
      occurredAtIso: redactRawUuids(String(item.occurredAtIso ?? '').trim(), 'EVT'),
    }
  })
}

export function normalizeInquiryStudioItem(input: InquiryStudioItemInput, index = 0, defaultChannelConfigured = false): NormalizedInquiryStudioItem {
  const rawId = String(input.id ?? '').trim() || `inquiry-${index + 1}`
  const shortRef = input.reference?.trim() || toShortInquiryRef(rawId, 'INQ')
  const rawSubState = input.subState && STUDIO_STATE_SET.has(input.subState) ? input.subState : null
  const linkedQuoteId = input.linkedQuoteId ? String(input.linkedQuoteId).trim() : null
  const internalNoteTrimmed = String(input.internalNote ?? '').trim()

  return {
    id: rawId,
    shortRef,
    buyerName: redactRawUuids(String(input.buyerName ?? '').trim() || shortRef, 'INQ'),
    buyerCompany: redactRawUuids(String(input.buyerCompany ?? '').trim() || '—', 'INQ'),
    buyerCountry: redactRawUuids(String(input.buyerCountry ?? '').trim() || '—', 'INQ'),
    buyerEmail: redactRawUuids(String(input.buyerEmail ?? '').trim() || '—', 'INQ'),
    buyerPhone: redactRawUuids(String(input.buyerPhone ?? '').trim() || '—', 'INQ'),
    shippingAddress: input.shippingAddress ? redactRawUuids(String(input.shippingAddress).trim(), 'INQ') || null : null,
    ...(input.hasShippingAddress ? { hasShippingAddress: true } : {}),
    preferredCallTime: input.preferredCallTime ? redactRawUuids(String(input.preferredCallTime).trim(), 'INQ') || null : null,
    channel: redactRawUuids(String(input.channel ?? '').trim() || 'INBOX', 'INQ'),
    status: redactRawUuids(String(input.status ?? '').trim() || 'NEW', 'INQ'),
    isMine: Boolean(input.isMine),
    assigneeDisplay: input.assigneeDisplay ? redactRawUuids(String(input.assigneeDisplay).trim(), 'MBR') : null,
    subject: redactRawUuids(String(input.subject ?? '').trim(), 'INQ') || null,
    message: redactRawUuids(String(input.message ?? '').trim(), 'INQ'),
    receivedAtIso: redactRawUuids(String(input.receivedAtIso ?? '').trim(), 'INQ'),
    piiRedacted: Boolean(input.piiRedacted),
    ...(input.buyerErased ? { buyerErased: true } : {}),
    ...(input.sellerNameMissing ? { sellerNameMissing: true } : {}),
    ...(input.sellerNameSeen ? { sellerNameSeen: input.sellerNameSeen } : {}),
    subState: rawSubState,
    linkedQuoteId,
    linkedQuoteShortRef: linkedQuoteId ? toShortQuoteRef(linkedQuoteId) : null,
    internalNote: internalNoteTrimmed ? redactRawUuids(internalNoteTrimmed, 'INQ') : null,
    attachments: (input.attachments ?? []).map((att, idx) => normalizeInquiryAttachment(att, idx)),
    draft: input.draft ? normalizeInquiryReplyDraft(input.draft, defaultChannelConfigured) : null,
    deliveries: input.deliveries !== undefined ? normalizeInquiryDeliveries(input.deliveries) : null,
    events: input.events !== undefined ? normalizeInquiryEvents(input.events) : null,
  }
}

export function normalizeInquiryStudioSnapshot(input: InquiryStudioSnapshotInput): NormalizedInquiryStudioSnapshot {
  const actorRole = normalizeInquiryActorRole(input.actorRole ?? 'viewer')
  const channelConfigured = Boolean(input.channelConfigured)
  const inquiries = (input.inquiries ?? []).map((item, idx) => normalizeInquiryStudioItem(item, idx, channelConfigured))
  const explicitSelected =
    input.initialSelectedInquiryId === null
      ? null
      : input.initialSelectedInquiryId !== undefined
        ? inquiries.some((inq) => inq.id === input.initialSelectedInquiryId)
          ? input.initialSelectedInquiryId
          : (inquiries[0]?.id ?? null)
        : (inquiries[0]?.id ?? null)

  return {
    actorRole,
    actorMemberShortRef: input.actorMemberId ? toShortInquiryRef(input.actorMemberId, 'MBR') : null,
    channelConfigured,
    initialSelectedInquiryId: explicitSelected,
    inquiries,
  }
}

/** Only the assignee may start a quote draft; a 403 for anyone else has a reason the member can act on. */
export function quoteRefusalReason(
  status: number,
  inquiry: { readonly isMine: boolean; readonly assigneeDisplay?: string | null },
): 'claim_first' | 'other_assignee' | 'failed' {
  if (status !== 403 || inquiry.isMine) return 'failed'
  return inquiry.assigneeDisplay ? 'other_assignee' : 'claim_first'
}

export function canActorMutateInquiry(params: { readonly actorRole: InquiryActorRole; readonly isMine: boolean; readonly forbidden403?: boolean }): boolean {
  if (params.forbidden403) return false
  if (params.actorRole === 'viewer') return false
  if (params.actorRole === 'owner' || params.actorRole === 'admin') return true
  return params.isMine
}

export function resolveInquiryStudioState(params: {
  readonly inquiry: NormalizedInquiryStudioItem
  readonly actorRole: InquiryActorRole
  readonly forbidden403?: boolean
  readonly activeOverlayState?: 'internal_note' | 'attachment_preview' | null
}): InquiryStudioState {
  const { inquiry, actorRole, forbidden403, activeOverlayState } = params
  if (!canActorMutateInquiry({ actorRole, isMine: inquiry.isMine, forbidden403 }) || inquiry.subState === 'readonly_non_assignee') {
    return 'readonly_non_assignee'
  }
  if (activeOverlayState === 'attachment_preview') return 'attachment_preview'
  if (activeOverlayState === 'internal_note') return 'internal_note'
  if (inquiry.subState) return inquiry.subState

  const upperStatus = inquiry.status.toUpperCase()
  if (upperStatus === 'SPAM') return 'spam'
  if (upperStatus === 'QUARANTINE' || upperStatus === 'QUARANTINED') return 'quarantine'
  if (inquiry.draft?.status === 'BLOCKED') return 'blocked'
  if (inquiry.draft?.status === 'FAILED') return 'send_failed_retry'
  if (inquiry.linkedQuoteId || upperStatus === 'QUOTED') return 'converted_quote'
  if (inquiry.draft?.status === 'SENT') return 'sent_receipt'
  if (inquiry.draft?.status === 'NEEDS_APPROVAL' || (inquiry.draft?.pendingFields.length ?? 0) > 0) return 'needs_approval'
  if (inquiry.internalNote) return 'internal_note'
  if (inquiry.attachments.length > 0) return 'attachment_preview'
  return 'needs_approval'
}

export type ReplyDraftValidationErrorCode = 'SUBJECT_REQUIRED' | 'BODY_REQUIRED'

export type ReplyDraftValidationResult =
  | {
      readonly ok: true
      readonly payload: {
        readonly language: string
        readonly tone: ReplyDraftTone
        readonly subject: string
        readonly body: string
        readonly translation: string | null
        readonly translationLocale: 'zh-CN' | 'en' | null
        readonly pendingFields: readonly NormalizedInquiryPendingField[]
      }
    }
  | { readonly ok: false; readonly code: ReplyDraftValidationErrorCode }

export function validateReplyDraftInput(params: {
  readonly subject: string
  readonly body: string
  readonly translation?: string | null
  readonly tone?: ReplyDraftTone
  readonly language?: string
  readonly pendingFields?: readonly InquiryPendingFieldInput[]
  readonly locale: EnabledAdminLocale
}): ReplyDraftValidationResult {
  const subject = String(params.subject ?? '').trim()
  if (!subject) return { ok: false, code: 'SUBJECT_REQUIRED' }
  const body = String(params.body ?? '').trim()
  if (!body) return { ok: false, code: 'BODY_REQUIRED' }

  const rawLang = String(params.language ?? 'en').trim()
  const language = LANGUAGE_TAG_RE.test(rawLang) ? rawLang : 'en'
  const tone = normalizeTone(params.tone)
  const trimmedTranslation = String(params.translation ?? '').trim()
  const translation = trimmedTranslation ? trimmedTranslation : null
  const translationLocale: 'zh-CN' | 'en' | null = translation ? (params.locale === 'en' ? 'en' : 'zh-CN') : null
  const pendingFields: NormalizedInquiryPendingField[] = (params.pendingFields ?? []).map((pf, idx) => ({
    key: String(pf.key ?? '').trim() || `field_${idx + 1}`,
    kind: pf.kind === 'PRICE' || pf.kind === 'LEAD_TIME' || pf.kind === 'CERTIFICATION' ? pf.kind : 'OTHER',
    label: String(pf.label ?? '').trim() || `Pending item ${idx + 1}`,
  }))

  return {
    ok: true,
    payload: {
      language,
      tone,
      subject,
      body,
      translation,
      translationLocale,
      pendingFields,
    },
  }
}

export function validateInternalNoteInput(
  rawNote: string,
): { readonly ok: true; readonly note: string } | { readonly ok: false; readonly code: 'NOTE_REQUIRED' } {
  const note = String(rawNote ?? '').trim()
  if (!note) return { ok: false, code: 'NOTE_REQUIRED' }
  return { ok: true, note }
}

export function filterStudioInquiries(
  inquiries: readonly NormalizedInquiryStudioItem[],
  filter: { readonly stateFilter?: 'all' | 'actionable' | 'quoted' | 'flagged'; readonly query?: string },
): readonly NormalizedInquiryStudioItem[] {
  const stateFilter = filter.stateFilter ?? 'all'
  const query = String(filter.query ?? '')
    .trim()
    .toLowerCase()

  return inquiries.filter((item) => {
    const upper = item.status.toUpperCase()
    const isFlagged = upper === 'SPAM' || upper === 'QUARANTINE' || upper === 'QUARANTINED' || item.subState === 'spam' || item.subState === 'quarantine'
    const isQuoted = Boolean(item.linkedQuoteId) || upper === 'QUOTED' || item.subState === 'converted_quote'

    if (stateFilter === 'flagged' && !isFlagged) return false
    if (stateFilter === 'quoted' && !isQuoted) return false
    if (stateFilter === 'actionable' && (isFlagged || isQuoted)) return false

    if (!query) return true
    const haystack = `${item.shortRef} ${item.buyerName} ${item.buyerCompany} ${item.buyerCountry} ${item.buyerEmail} ${item.message}`.toLowerCase()
    return haystack.includes(query)
  })
}
