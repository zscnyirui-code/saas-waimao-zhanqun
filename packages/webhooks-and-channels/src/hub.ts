import { AppError } from '@platform/core'
import { wrapUntrustedData } from '@platform/guards'
import { hmacSha256Hex, normalizeIdentifier, resolveChannelHmacKey, sha256Hex, verifyWebhookSignature } from './crypto.ts'
import type {
  NormalizedInboundChannelMessage,
  RedactedSuppressionRecord,
  SocialEngagementSnapshot,
  SuppressionReason,
  WebhooksAndChannelsDeps,
  WebhooksAndChannelsHub,
} from './types.ts'

type MailFeedbackKind = 'HARD_BOUNCE' | 'SPAM_COMPLAINT' | 'BUYER_UNSUBSCRIBE'
type InboundChannel = 'WHATSAPP' | 'EMAIL_REPLY' | 'ZALO'
type SocialPostStatus = 'PUBLISHED' | 'FAILED'

interface SuppressionEntry {
  readonly record: RedactedSuppressionRecord
  readonly reasons: Set<SuppressionReason>
}

const VALID_MAIL_FEEDBACK_KINDS = new Set<MailFeedbackKind>(['HARD_BOUNCE', 'SPAM_COMPLAINT', 'BUYER_UNSUBSCRIBE'])
const VALID_SOCIAL_STATUSES = new Set<SocialPostStatus>(['PUBLISHED', 'FAILED'])
const VALID_INBOUND_CHANNELS = new Set<InboundChannel>(['WHATSAPP', 'EMAIL_REPLY', 'ZALO'])
const DEFAULT_MAX_COMPLAINT_RATE_BPS = 10

function parseJsonObject(rawBody: string, errorCode: 'invalid_input' | 'validation_failed'): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    throw new AppError(errorCode, 'webhook body must be valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AppError(errorCode, 'webhook payload must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('validation_failed', `field "${fieldName}" must be a non-empty string`, { field: fieldName })
  }
  return value.trim()
}

function requireNonNegativeInt(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new AppError('validation_failed', `field "${fieldName}" must be a non-negative integer`, { field: fieldName })
  }
  return value
}

export function createWebhooksAndChannelsHub(deps: WebhooksAndChannelsDeps): WebhooksAndChannelsHub {
  const hmacKey = resolveChannelHmacKey(deps.hmacKeyMaterial)
  const now = deps.now ?? (() => new Date())
  const maxComplaintRateBps = deps.maxComplaintRateBps ?? DEFAULT_MAX_COMPLAINT_RATE_BPS
  if (!Number.isFinite(maxComplaintRateBps) || maxComplaintRateBps < 0) {
    throw new AppError('invalid_input', 'maxComplaintRateBps must be a non-negative finite number')
  }

  const suppressionsByTenant = new Map<string, Map<string, SuppressionEntry>>()
  const processedMailEvents = new Set<string>()
  const sentCountByTenant = new Map<string, number>()
  const complaintCountByTenant = new Map<string, number>()
  const complaintPausedTenants = new Set<string>()

  const processedSocialEvents = new Map<string, SocialEngagementSnapshot>()
  const socialSnapshotsByPost = new Map<string, SocialEngagementSnapshot>()

  const processedInboundByEvent = new Map<string, NormalizedInboundChannelMessage>()
  const processedInboundByExtId = new Map<string, NormalizedInboundChannelMessage>()

  function upsertSuppression(
    tenantId: string,
    normalizedEmail: string,
    reason: SuppressionReason,
  ): { readonly record: RedactedSuppressionRecord; readonly added: boolean } {
    const emailHash = sha256Hex(normalizedEmail)
    let tenantMap = suppressionsByTenant.get(tenantId)
    if (!tenantMap) {
      tenantMap = new Map<string, SuppressionEntry>()
      suppressionsByTenant.set(tenantId, tenantMap)
    }

    const existing = tenantMap.get(emailHash)
    if (existing) {
      existing.reasons.add(reason)
      return { record: existing.record, added: false }
    }

    const record: RedactedSuppressionRecord = {
      tenantId,
      recipientEmailSha256: emailHash,
      reason,
      createdAtIso: now().toISOString(),
    }
    tenantMap.set(emailHash, {
      record,
      reasons: new Set<SuppressionReason>([reason]),
    })
    return { record, added: true }
  }

  return {
    signWebhookBody(rawBody: string): string {
      return hmacSha256Hex(hmacKey, rawBody)
    },

    async ingestMailFeedbackWebhook(input) {
      verifyWebhookSignature(hmacKey, input.rawBody, input.signature)
      const payload = parseJsonObject(input.rawBody, 'invalid_input')

      const eventId = requireNonEmptyString(payload.eventId, 'eventId')
      const tenantId = requireNonEmptyString(payload.tenantId, 'tenantId')
      const recipientEmail = requireNonEmptyString(payload.recipientEmail, 'recipientEmail')
      const feedbackKindRaw = requireNonEmptyString(payload.feedbackKind, 'feedbackKind')
      if (!VALID_MAIL_FEEDBACK_KINDS.has(feedbackKindRaw as MailFeedbackKind)) {
        throw new AppError('validation_failed', `unsupported feedbackKind: ${feedbackKindRaw}`, { field: 'feedbackKind' })
      }
      const feedbackKind = feedbackKindRaw as MailFeedbackKind

      const eventKey = `${tenantId}\0${eventId}`
      if (processedMailEvents.has(eventKey)) {
        return { deduplicated: true, suppressionAdded: false }
      }
      processedMailEvents.add(eventKey)

      const { record, added } = upsertSuppression(tenantId, normalizeIdentifier(recipientEmail), feedbackKind)

      if (feedbackKind === 'SPAM_COMPLAINT') {
        const nextComplaints = (complaintCountByTenant.get(tenantId) ?? 0) + 1
        complaintCountByTenant.set(tenantId, nextComplaints)
        const sentCount = sentCountByTenant.get(tenantId) ?? 0
        const complaintRateExceeded = sentCount === 0 ? nextComplaints > 0 : (nextComplaints * 10_000) / sentCount > maxComplaintRateBps
        if (complaintRateExceeded) {
          complaintPausedTenants.add(tenantId)
        }
      }

      await deps.audit.record({
        tenantId,
        actor: { type: 'PROVIDER', id: 'mail_feedback_webhook' },
        action: 'mail.feedback.ingested',
        targetType: 'suppression_record',
        targetId: record.recipientEmailSha256,
        metadata: {
          eventId,
          feedbackKind,
          suppressionAdded: added,
          complaintPaused: complaintPausedTenants.has(tenantId),
        },
      })

      return { deduplicated: false, suppressionAdded: added }
    },

    recordBuyerErasureSuppressionTombstone(tenantId: string, buyerEmail: string): RedactedSuppressionRecord {
      const tid = tenantId.trim()
      const normalized = normalizeIdentifier(buyerEmail)
      if (!tid || !normalized) {
        throw new AppError('invalid_input', 'tenantId and buyerEmail must be non-empty')
      }
      const { record } = upsertSuppression(tid, normalized, 'GDPR_ERASURE_TOMBSTONE')
      void deps.audit.record({
        tenantId: tid,
        actor: { type: 'SYSTEM', id: null },
        action: 'mail.suppression.gdpr_tombstone_recorded',
        targetType: 'suppression_record',
        targetId: record.recipientEmailSha256,
        metadata: {
          reason: 'GDPR_ERASURE_TOMBSTONE',
        },
      })
      return record
    },

    isRecipientSuppressed(tenantId: string, buyerEmail: string): boolean {
      const tid = tenantId.trim()
      const normalized = normalizeIdentifier(buyerEmail)
      if (!tid || !normalized) {
        return false
      }
      const emailHash = sha256Hex(normalized)
      return suppressionsByTenant.get(tid)?.has(emailHash) ?? false
    },

    listSuppressionRecords(tenantId: string): readonly RedactedSuppressionRecord[] {
      const tid = tenantId.trim()
      const tenantMap = suppressionsByTenant.get(tid)
      if (!tenantMap) {
        return []
      }
      return Array.from(tenantMap.values(), (entry) => entry.record)
    },

    isTenantOutboundMailPausedByComplaints(tenantId: string): boolean {
      return complaintPausedTenants.has(tenantId.trim())
    },

    async sendGuardedEmail(input) {
      const tid = input.tenantId.trim()
      const normalizedTo = normalizeIdentifier(input.toEmail)
      const idempotencyKey = input.idempotencyKey.trim()
      if (!tid || !normalizedTo || !idempotencyKey) {
        throw new AppError('invalid_input', 'tenantId, toEmail, and idempotencyKey must be non-empty')
      }

      const emailHash = sha256Hex(normalizedTo)
      const suppressionEntry = suppressionsByTenant.get(tid)?.get(emailHash)

      if (input.category === 'SECURITY_OTP') {
        if (suppressionEntry?.reasons.has('HARD_BOUNCE')) {
          return { sent: false, blockedReason: 'recipient_suppressed' }
        }
      } else {
        if (suppressionEntry !== undefined) {
          return { sent: false, blockedReason: 'recipient_suppressed' }
        }
        if (complaintPausedTenants.has(tid)) {
          return { sent: false, blockedReason: 'tenant_complaint_rate_paused' }
        }
      }

      const sendResult = await deps.mailAdapter.sendMail({
        tenantId: tid,
        to: normalizedTo,
        subject: input.subject,
        bodyText: input.textBody,
        idempotencyKey,
      })

      if (!sendResult.deduplicated) {
        sentCountByTenant.set(tid, (sentCountByTenant.get(tid) ?? 0) + 1)
      }

      return { sent: true }
    },

    async ingestSocialCallbackWebhook(input) {
      verifyWebhookSignature(hmacKey, input.rawBody, input.signature)
      const payload = parseJsonObject(input.rawBody, 'validation_failed')

      const eventId = requireNonEmptyString(payload.eventId, 'eventId')
      const tenantId = requireNonEmptyString(payload.tenantId, 'tenantId')
      const postId = requireNonEmptyString(payload.postId, 'postId')
      const statusRaw = requireNonEmptyString(payload.status, 'status')
      if (!VALID_SOCIAL_STATUSES.has(statusRaw as SocialPostStatus)) {
        throw new AppError('validation_failed', `invalid social post status: ${statusRaw}`, { field: 'status' })
      }
      const status = statusRaw as SocialPostStatus

      const impressions = requireNonNegativeInt(payload.impressions, 'impressions')
      const clicks = requireNonNegativeInt(payload.clicks, 'clicks')
      if (clicks > impressions) {
        throw new AppError('validation_failed', 'clicks cannot exceed impressions', { impressions, clicks })
      }

      const eventKey = `${tenantId}\0${eventId}`
      const existing = processedSocialEvents.get(eventKey)
      if (existing) {
        return { deduplicated: true, snapshot: existing }
      }

      const snapshot: SocialEngagementSnapshot = {
        tenantId,
        postId,
        status,
        impressions,
        clicks,
        updatedAtIso: now().toISOString(),
      }
      processedSocialEvents.set(eventKey, snapshot)
      socialSnapshotsByPost.set(`${tenantId}\0${postId}`, snapshot)

      await deps.audit.record({
        tenantId,
        actor: { type: 'PROVIDER', id: 'social_callback_webhook' },
        action: 'social.callback.ingested',
        targetType: 'social_post',
        targetId: postId,
        metadata: {
          eventId,
          status,
          impressions,
          clicks,
        },
      })

      return { deduplicated: false, snapshot }
    },

    getSocialEngagementSnapshot(tenantId: string, postId: string): SocialEngagementSnapshot | null {
      const tid = tenantId.trim()
      const pid = postId.trim()
      if (!tid || !pid) {
        return null
      }
      return socialSnapshotsByPost.get(`${tid}\0${pid}`) ?? null
    },

    async ingestInboundChannelWebhook(input) {
      verifyWebhookSignature(hmacKey, input.rawBody, input.signature)
      const payload = parseJsonObject(input.rawBody, 'invalid_input')

      const eventId = requireNonEmptyString(payload.eventId, 'eventId')
      const tenantId = requireNonEmptyString(payload.tenantId, 'tenantId')
      const channelRaw = requireNonEmptyString(payload.channel, 'channel')
      if (!VALID_INBOUND_CHANNELS.has(channelRaw as InboundChannel)) {
        throw new AppError('validation_failed', `unsupported inbound channel: ${channelRaw}`, { field: 'channel' })
      }
      const channel = channelRaw as InboundChannel
      const externalMessageId = requireNonEmptyString(payload.externalMessageId, 'externalMessageId')
      const senderHandle = requireNonEmptyString(payload.senderHandle, 'senderHandle')
      if (typeof payload.body !== 'string') {
        throw new AppError('validation_failed', 'field "body" must be a string', { field: 'body' })
      }

      const eventKey = `${tenantId}\0${eventId}`
      const extMsgKey = `${tenantId}\0${channel}\0${externalMessageId}`
      const existing = processedInboundByEvent.get(eventKey) ?? processedInboundByExtId.get(extMsgKey)
      if (existing) {
        return { deduplicated: true, message: existing }
      }

      const senderHandleHash = sha256Hex(normalizeIdentifier(senderHandle))
      const envelope = wrapUntrustedData('BUYER_MESSAGE', `${channel}:${externalMessageId}`, payload.body)
      const message: NormalizedInboundChannelMessage = {
        id: `in-${sha256Hex(`${tenantId}:${channel}:${externalMessageId}:${eventId}`).slice(0, 16)}`,
        tenantId,
        channel,
        externalMessageId,
        senderHandleHash,
        wrappedSafeBody: envelope.safePayload,
        injectionDetected: envelope.injection.detected,
      }

      processedInboundByEvent.set(eventKey, message)
      processedInboundByExtId.set(extMsgKey, message)

      await deps.audit.record({
        tenantId,
        actor: { type: 'BUYER', id: null },
        action: envelope.injection.detected ? 'channel.inbound.injection_detected' : 'channel.inbound.ingested',
        targetType: 'inbound_channel_message',
        targetId: message.id,
        metadata: {
          eventId,
          channel,
          externalMessageId,
          senderHandleHash,
          injectionDetected: envelope.injection.detected,
          matchedRules: envelope.injection.matchedRules,
        },
      })

      return { deduplicated: false, message }
    },
  }
}
