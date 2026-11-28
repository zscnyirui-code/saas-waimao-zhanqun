// R-057 脱敏不再发送名单（suppression_list）+ D3/A6 邮件退信与投诉率熔断 + F3/G3 社媒回执验签幂等 + D2 多渠道入站消息防注入路由契约。

import type { MailSmsAdapter } from '@platform/adapters'
import type { AuditSink } from '@platform/core'

export type SuppressionReason = 'HARD_BOUNCE' | 'SPAM_COMPLAINT' | 'BUYER_UNSUBSCRIBE' | 'GDPR_ERASURE_TOMBSTONE'

export interface RedactedSuppressionRecord {
  readonly tenantId: string
  /** R-057：只保存小写规范化邮箱的 SHA-256 脱敏摘要，买家行使删除权后仍持续阻止再次发信，且不留存明文 PII */
  readonly recipientEmailSha256: string
  readonly reason: SuppressionReason
  readonly createdAtIso: string
}

export interface SocialEngagementSnapshot {
  readonly tenantId: string
  readonly postId: string
  readonly status: 'PUBLISHED' | 'FAILED'
  readonly impressions: number
  readonly clicks: number
  readonly updatedAtIso: string
}

export interface NormalizedInboundChannelMessage {
  readonly id: string
  readonly tenantId: string
  readonly channel: 'WHATSAPP' | 'EMAIL_REPLY' | 'ZALO'
  readonly externalMessageId: string
  readonly senderHandleHash: string
  /** 经 H5 wrapUntrustedData 包裹后的安全隔离文本，防止外部聊天消息提示注入 */
  readonly wrappedSafeBody: string
  readonly injectionDetected: boolean
}

export interface WebhooksAndChannelsDeps {
  readonly mailAdapter: MailSmsAdapter
  readonly audit: AuditSink
  readonly hmacKeyMaterial?: string
  /** D3 发信投诉率熔断阈值（万分比，默认 10 bps = 0.1%） */
  readonly maxComplaintRateBps?: number
  readonly now?: () => Date
}

export interface WebhooksAndChannelsHub {
  signWebhookBody(rawBody: string): string

  // 1. 邮件退信/投诉/退订回调与 R-057 脱敏 suppression_list 守卫 + 投诉率超标自动熔断租户营销/回复发信
  ingestMailFeedbackWebhook(input: {
    readonly rawBody: string
    readonly signature: string
  }): Promise<{ readonly deduplicated: boolean; readonly suppressionAdded: boolean }>
  recordBuyerErasureSuppressionTombstone(tenantId: string, buyerEmail: string): RedactedSuppressionRecord
  isRecipientSuppressed(tenantId: string, buyerEmail: string): boolean
  listSuppressionRecords(tenantId: string): readonly RedactedSuppressionRecord[]
  isTenantOutboundMailPausedByComplaints(tenantId: string): boolean
  sendGuardedEmail(input: {
    readonly tenantId: string
    readonly toEmail: string
    readonly category: 'INQUIRY_REPLY' | 'MARKETING_DIGEST' | 'SECURITY_OTP'
    readonly subject: string
    readonly textBody: string
    readonly idempotencyKey: string
  }): Promise<{ readonly sent: boolean; readonly blockedReason?: 'recipient_suppressed' | 'tenant_complaint_rate_paused' }>

  // 2. 社媒聚合商发布状态与效果回流 Webhook（F3 / G3，10 次重放幂等，禁止负数或虚构指标）
  ingestSocialCallbackWebhook(input: {
    readonly rawBody: string
    readonly signature: string
  }): Promise<{ readonly deduplicated: boolean; readonly snapshot: SocialEngagementSnapshot }>
  getSocialEngagementSnapshot(tenantId: string, postId: string): SocialEngagementSnapshot | null

  // 3. 多渠道入站会话消息（WhatsApp / 邮件回复 / Zalo）验签、幂等去重与 H5 防注入包裹
  ingestInboundChannelWebhook(input: {
    readonly rawBody: string
    readonly signature: string
  }): Promise<{ readonly deduplicated: boolean; readonly message: NormalizedInboundChannelMessage }>
}
