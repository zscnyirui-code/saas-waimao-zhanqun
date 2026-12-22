// PKG-32：A6 14类事件六渠道通知中心（免打扰时区+安全豁免、合并发送、故障回退链、15分钟一次性签名链接、出站脱敏）+ D2 内部协作 + D3 双语回复/附件/线程归并/WA24h窗/报价跟进 + D4 分级黑名单与买家PII级联擦除。

import type { MailSmsAdapter } from '@platform/adapters'
import type { AdminLocale, AuditSink, FactReader, SiteLocale, TenantContext, WalletGate } from '@platform/core'
import { createCrmContactsProHandlers } from './crm-contacts-impl.ts'
import { createNotificationsHubHandlers } from './notifications-hub-impl.ts'
import { createReplyAssistantHandlers } from './reply-assistant-impl.ts'
import { getRegisteredCrmServiceStore } from './store.ts'
import type { CrmInquiriesService, InquiryRecord } from './types.ts'

// ---------------- A6 通知中心（A6-01, 03..10） ----------------

export const STANDARD_NOTIFICATION_EVENTS = [
  'INQUIRY_NEW_RECEIVED',
  'INQUIRY_SLA_OVERDUE',
  'QUOTE_BUYER_VIEWED',
  'PAYMENT_MILESTONE_SUCCEEDED',
  'PAYMENT_DISPUTE_OPENED',
  'WALLET_BALANCE_LOW',
  'WALLET_DEPLETED',
  'CERT_EXPIRING_SOON',
  'SITE_PUBLISH_COMPLETED',
  'SITE_SMOKE_ROLLBACK_ALERT',
  'DOMAIN_SSL_ISSUE',
  'SOCIAL_TOKEN_EXPIRED',
  'SECURITY_NEW_DEVICE_LOGIN',
  'SECURITY_OWNERSHIP_TRANSFER',
] as const

export type NotificationEventCode = (typeof STANDARD_NOTIFICATION_EVENTS)[number]
export type NotificationChannelKind = 'IN_APP' | 'WEB_PUSH' | 'EMAIL' | 'TELEGRAM' | 'WHATSAPP_TEMPLATE' | 'WECHAT_TEMPLATE'

export interface MemberNotificationPreference {
  readonly tenantId: string
  readonly userId: string
  readonly locale: AdminLocale
  readonly timeZone: string
  readonly preferredChannels: readonly NotificationChannelKind[]
  /** 免打扰开始与结束小时（0..23，按成员个人 timeZone 计算，支持跨午夜如 22 -> 8） */
  readonly dndStartHourLocal?: number
  readonly dndEndHourLocal?: number
  /** 与 0154 的已生效偏好同名：本地零点起的分钟，成对给出；双 null 表示关闭。不能与旧整点字段混用。 */
  readonly quietStartMinute?: number | null
  readonly quietEndMinute?: number | null
  readonly whatsappPaidOptIn?: boolean
}

export interface NotificationDispatchResult {
  readonly eventId: string
  readonly status: 'DELIVERED' | 'DEFERRED_DND' | 'BATCH_QUEUED' | 'FALLBACK_DELIVERED'
  readonly deliveredChannel: NotificationChannelKind | null
  readonly bypassedDndForSecurity: boolean
  readonly walletChargedMicros: number
  readonly redactedSummary: string
}

export interface QuickActionTokenGrant {
  readonly token: string
  readonly expiresAtMs: number
  readonly actionKind: 'VIEW_INQUIRY' | 'APPROVE_SOCIAL_DRAFT' | 'ACKNOWLEDGE_ALERT'
}

export interface TelegramBindingRecord {
  readonly tenantId: string
  readonly userId: string
  readonly chatId: string
  readonly handle: string | null
  readonly status: 'PENDING_VERIFICATION' | 'VERIFIED'
  readonly verifiedAtIso: string | null
  readonly updatedAtIso: string
}

// ---------------- D2-06 / D3 / D4 ----------------

export interface InquiryInternalNote {
  readonly id: string
  readonly tenantId: string
  readonly inquiryId: string
  readonly authorUserId: string
  readonly body: string
  readonly mentionedUserIds: readonly string[]
  readonly followUpDueAtIso: string | null
  readonly createdAtIso: string
}

export interface InquirySummaryAndLanguage {
  readonly detectedLocale: SiteLocale
  readonly coreRequirements: readonly string[]
  readonly mentionedQuantities: readonly string[]
  readonly suggestedClarifyingQuestions: readonly string[]
}

export interface BilingualReplyDraft {
  readonly autonomyLockedAtL1: true
  readonly autoSent: false
  readonly buyerLocale: SiteLocale
  readonly buyerDraftText: string
  readonly merchantChineseReference: string
  readonly attachedVerifiedItems: readonly { readonly id: string; readonly kind: 'DATASHEET' | 'CERTIFICATE' | 'REAL_PHOTO'; readonly label: string }[]
}

export interface QuoteFollowUpDraft {
  readonly quoteId: string
  readonly stage: 'DAY_3_GENTLE' | 'DAY_7_FOLLOWUP' | 'DAY_14_FOLLOWUP'
  readonly draftSubject: string
  readonly draftBody: string
}

export type CustomerTierTag = 'VIP' | 'NORMAL' | 'WATCH' | 'COMPETITOR' | 'BLACKLIST'

export interface EnrichedCompanyAccountView {
  readonly companyDomain: string
  readonly tenantId: string
  readonly contacts: readonly {
    readonly contactId: string
    readonly email: string
    readonly name: string
    readonly jobTitle: string | null
    readonly tierTag: CustomerTierTag
    readonly inquiryCount: number
  }[]
  readonly totalInquiries: number
}

export interface NotificationsAndCrmProDeps {
  readonly crm: CrmInquiriesService
  readonly mail: MailSmsAdapter
  readonly audit: AuditSink
  readonly walletForTenant: (tenantId: string) => WalletGate
  readonly factsForTenant: (tenantId: string) => FactReader
  readonly signingSecret?: string
  readonly channelSender?: (channel: NotificationChannelKind, recipient: string, payload: string) => Promise<{ readonly ok: boolean }>
  /**
   * 第 4 参数是投递前复核过的目标：href 为规范化地址，pinnedIps 为复核通过的公网 IP；发送器只能连这些 IP，不得再解析一次（防 DNS 重绑定）。
   * pinnedIps 恒非空：IP 字面量端点为该 IP，主机名端点为解析并复核通过的结果；解析失败或为空时不投递。
   */
  readonly outboundWebhookSender?: (
    url: string,
    bodyJson: string,
    signatureHeader: string,
    target: { readonly href: string; readonly pinnedIps: readonly string[] },
    options?: { readonly signal: AbortSignal },
  ) => Promise<{ readonly status: number }>
  /**
   * 投递前解析商户 Webhook 主机并复核公网。不注入时使用 createDefaultWebhookHostResolver()（独立 Resolver，8.8.8.8，A+AAAA），
   * 解析失败、结果为空或任一 IP 非公网都拒绝投递（fail-closed）；注入时只用注入的解析器。
   */
  readonly resolveWebhookHostIps?: (hostname: string) => Promise<readonly string[]>
  /** 单次异步投递的整体等待预算，含准备、发送、尽力而为的审计；默认 15000 毫秒。依赖可协作响应取消。 */
  readonly webhookDispatchDeadlineMs?: number
  readonly now?: () => Date
}

export interface NotificationsAndCrmProHub {
  // A6 通知中心
  listRegisteredEventCatalog(): readonly { readonly code: NotificationEventCode; readonly isSecurityCritical: boolean; readonly batchable: boolean }[]
  setMemberNotificationPreference(pref: MemberNotificationPreference): void
  dispatchNotification(input: {
    readonly tenantId: string
    readonly recipientUserId: string
    readonly recipientEmail: string
    readonly eventCode: NotificationEventCode
    readonly rawSubjectName?: string
    readonly rawBuyerEmail?: string
    readonly rawBuyerMessage?: string
    readonly coalesceWindowMs?: number
  }): Promise<NotificationDispatchResult>
  flushCoalescedNotifications(
    tenantId: string,
    recipientUserId: string,
    recipientEmail: string,
  ): Promise<{ readonly flushedBatches: number; readonly mergedCount: number }>
  listInAppInbox(
    tenantId: string,
    userId: string,
  ): readonly { readonly eventId: string; readonly eventCode: NotificationEventCode; readonly summary: string; readonly createdAtIso: string }[]
  createOneTimeQuickActionLink(input: {
    readonly tenantId: string
    readonly userId: string
    readonly actionKind: QuickActionTokenGrant['actionKind']
    readonly targetId: string
  }): QuickActionTokenGrant
  consumeOneTimeQuickActionLink(token: string): {
    readonly tenantId: string
    readonly userId: string
    readonly actionKind: QuickActionTokenGrant['actionKind']
    readonly targetId: string
  }
  bindTelegramChannel(input: {
    readonly tenantId: string
    readonly userId: string
    readonly chatId: string
    readonly handle?: string | null
    readonly verificationCode: string
  }): TelegramBindingRecord
  verifyTelegramBinding(input: { readonly tenantId: string; readonly userId: string; readonly verificationCode: string }): TelegramBindingRecord
  getTelegramBinding(tenantId: string, userId: string): TelegramBindingRecord | null
  unbindTelegramChannel(tenantId: string, userId: string): void

  // D2-06 询盘内部协作备注、@提及与跟进提醒
  addInquiryInternalNote(
    ctx: TenantContext,
    input: { readonly inquiryId: string; readonly body: string; readonly followUpDueAtIso?: string | null },
  ): Promise<InquiryInternalNote>
  listInquiryInternalNotes(ctx: TenantContext, inquiryId: string): readonly InquiryInternalNote[]

  // D3 AI 辅助回复、附件选择器、邮件线程归并、WhatsApp 24h 会话窗与未读报价自动跟进草稿
  summarizeAndDetectInquiryLanguage(ctx: TenantContext, inquiryId: string): InquirySummaryAndLanguage
  draftBilingualReplyWithAttachments(
    ctx: TenantContext,
    input: {
      readonly inquiryId: string
      readonly targetLocale?: SiteLocale
      readonly referencedFactIds: readonly string[]
      readonly requestedAttachments?: readonly {
        readonly id: string
        readonly kind: 'DATASHEET' | 'CERTIFICATE' | 'REAL_PHOTO'
        readonly label: string
        readonly verified: boolean
      }[]
    },
  ): Promise<BilingualReplyDraft>
  ingestInboundEmailReplyToThread(input: {
    readonly tenantId: string
    readonly messageId: string
    readonly inReplyToMessageId?: string
    readonly referencesHeader?: readonly string[]
    readonly fromEmail: string
    readonly bodyText: string
  }): { readonly mergedIntoInquiryId: string | null; readonly messageCountInThread: number }
  bindOutboundThreadMessageId(tenantId: string, inquiryId: string, outboundMessageId: string): void
  evaluateWhatsAppSendWindow(input: {
    readonly tenantId: string
    readonly lastBuyerInboundAtIso: string
    readonly messageKind: 'FREE_TEXT' | 'APPROVED_TEMPLATE'
  }): { readonly allowed: boolean; readonly hoursSinceLastInbound: number; readonly requiredMode: 'FREE_TEXT_OK' | 'TEMPLATE_REQUIRED' }
  generateUnviewedQuoteFollowUpDrafts(input: {
    readonly tenantId: string
    readonly quotes: readonly {
      readonly quoteId: string
      readonly inquiryId: string
      readonly sentAtIso: string
      readonly buyerViewedAtIso: string | null
      readonly buyerRepliedAtIso: string | null
    }[]
  }): readonly QuoteFollowUpDraft[]
  upsertReplySnippet(ctx: TenantContext, snippet: { readonly key: string; readonly locale: SiteLocale; readonly content: string }): void
  listReplySnippets(ctx: TenantContext, locale?: SiteLocale): readonly { readonly key: string; readonly locale: SiteLocale; readonly content: string }[]

  // D4 客户分级黑名单、公司域名聚合、筛选导出、CRM 出站 Webhook 与买家个人数据一键级联擦除
  enrichAndTagContact(
    ctx: TenantContext,
    input: { readonly email: string; readonly name?: string; readonly jobTitle?: string; readonly tierTag: CustomerTierTag },
  ): Promise<void>
  submitInquiryWithBlacklistGuard(input: Parameters<CrmInquiriesService['submitInquiry']>[0]): Promise<{
    readonly inquiry: InquiryRecord
    readonly autoQuarantinedByBlacklist: boolean
  }>
  listCompanyAccountsByDomain(ctx: TenantContext): readonly EnrichedCompanyAccountView[]
  exportFilteredContactsCsv(ctx: TenantContext, opts: { readonly stepUpVerified: boolean; readonly tierTag?: CustomerTierTag }): Promise<string>
  registerOutboundCrmWebhook(ctx: TenantContext, input: { readonly endpointUrl: string; readonly secret: string }): void
  dispatchCrmWebhookEvent(
    tenantId: string,
    eventType: 'inquiry.created' | 'inquiry.status_changed',
    payload: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly delivered: number }>
  recordChatSessionPiiForErasure(tenantId: string, sessionId: string, buyerEmail: string, transcript: string): void
  eraseBuyerPersonalDataCascade(
    ctx: TenantContext,
    input: { readonly buyerEmail: string; readonly stepUpVerified: boolean },
  ): Promise<{
    readonly scrubbedContacts: number
    readonly scrubbedInquiries: number
    readonly scrubbedChatSessions: number
    readonly suppressionTombstoneSha256: string
  }>
}

export function createNotificationsAndCrmProHub(deps: NotificationsAndCrmProDeps): NotificationsAndCrmProHub {
  const crmStore = getRegisteredCrmServiceStore(deps.crm)
  const getNow = (): Date => (deps.now ? deps.now() : crmStore ? crmStore.now() : new Date())

  return {
    ...createNotificationsHubHandlers(deps, getNow),
    ...createReplyAssistantHandlers(deps, crmStore, getNow),
    ...createCrmContactsProHandlers(deps, crmStore, getNow),
  }
}
