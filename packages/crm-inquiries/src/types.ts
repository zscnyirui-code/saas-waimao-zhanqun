// A6 通知中心 + D1 询盘入口反垃圾与可靠落库 + D2 询盘收件箱 + D3 回复助手 + D4 客户线索 + D5 站点 AI 客服领域契约。

import type { MailSmsAdapter } from '@platform/adapters'
import type { AuditSink, FactReader, TenantContext, WalletGate } from '@platform/core'

export type InquiryStatus = 'NEW' | 'IN_PROGRESS' | 'QUOTED' | 'NEGOTIATING' | 'WON' | 'LOST' | 'SPAM'
export type InquiryIntentTier = 'HIGH_INTENT' | 'NORMAL' | 'SUSPICIOUS'

/**
 * D1-01/12 (D1-FORM-QUANTITY-CONTEXT-CRM):
 * 未选品正常联系表单（CONTACT_FORM）按对应提交单独保留的显式采购数量与表单来源上下文。
 * 不绑定或追挂后选商品，不推断单位、价格或报价。
 */
export interface InquiryFormQuantityContext {
  /** 对应提交在当前询盘会话中的序号（首笔为 1，按短时合并顺序递增，与 message 分段对应） */
  readonly submissionOrder: number
  /** 表单入口来源（仅未选品 CONTACT_FORM 记录） */
  readonly entryKind: 'CONTACT_FORM'
  /** 买家在该笔联系表单显式填写的有限正数采购数量 */
  readonly quantity: number
  /** 该笔提交受理时间（ISO 8601 UTC） */
  readonly submittedAtIso: string
}

export interface InquirySubmissionInput {
  readonly tenantId: string
  readonly idempotencyKey: string
  readonly entryKind: 'CONTACT_FORM' | 'QUOTE_FORM' | 'STICKY_BAR' | 'PRODUCT_BUTTON' | 'INQUIRY_CART' | 'AI_CHAT_HANDOFF'
  readonly buyerName: string
  readonly buyerEmail: string
  readonly buyerPhone?: string
  readonly companyName?: string
  /** A sample order's delivery address and a chosen call time, kept apart from the buyer's message */
  readonly shippingAddress?: string
  readonly preferredCallTime?: string
  readonly message: string
  readonly productIds?: readonly string[]
  readonly requestedQuantity?: number
  /** D1-04 隐形人机验证通过标志与隐藏诱饵蜜罐字段 */
  readonly turnstileVerified: boolean
  readonly honeypotValue?: string
  readonly hasValidMxRecord?: boolean
  /** D1-09 仅用于解析国家并做限流哈希，入库记录绝不保存买家完整 IP 地址 */
  readonly sourceIpForRateLimit: string
  readonly resolvedCountryCode: string | null
  readonly utmSource?: string
  readonly sourceSocialPostId?: string
  readonly landingPath?: string
  /** D1-07 平台每日合成探针标记（入库校验链路连通性，但对商户收件箱列表隐藏） */
  readonly syntheticProbe?: boolean
}

export interface InquiryRecord {
  readonly id: string
  readonly tenantId: string
  readonly contactId: string
  readonly status: InquiryStatus
  readonly intentTier: InquiryIntentTier
  readonly intentReasons: readonly string[]
  readonly spamScore: number
  readonly quarantinedAsSpam: boolean
  readonly syntheticProbe: boolean
  readonly assignedToUserId: string | null
  readonly buyerName: string
  readonly buyerEmail: string
  readonly buyerPhone: string | null
  /** D1-12 买家显式填写的公司原名；未填写时不设、不从邮箱域名或正文推断 */
  readonly companyName?: string
  readonly shippingAddress?: string
  readonly preferredCallTime?: string
  readonly inferredCompanyDomain: string | null
  /** D1-09 只存国家，绝不存完整 IP */
  readonly buyerCountry: string | null
  readonly message: string
  readonly mergedSubmissionCount: number
  readonly productIds: readonly string[]
  /** Only an explicit quantity for one unambiguous product, never inferred from the message. */
  readonly requestedQuantity?: number
  /** 未选品联系表单（CONTACT_FORM）按对应提交单独保留的采购数量与表单来源；未填或已选品时不设 */
  readonly formQuantityContexts?: readonly InquiryFormQuantityContext[]
  readonly sourceSocialPostId: string | null
  /** D1-05 首次商品询盘的推广来源与站内落地路径，不含查询串或片段。 */
  readonly utmSource?: string
  readonly landingPath?: string
  readonly createdAtIso: string
  readonly firstRespondedAtIso: string | null
}

export interface MerchantNotificationReceipt {
  readonly deliveryStatus: 'DELIVERED' | 'DEGRADED_FALLBACK' | 'FAILED' | 'SKIPPED'
  readonly channel: 'NONE' | 'EMAIL_FREE' | 'PAID_PUSH'
  readonly billingMode: 'NONE' | 'FREE_INCLUDED' | 'METERED_PAID'
  readonly chargedMicros: number
  readonly attemptFailed: boolean
}

export interface InquirySubmissionResult {
  inquiry: InquiryRecord
  /** 仅创建此询盘编号的调用携带；重放、换键补充不携带，不属于询盘记录或公开回执。 */
  readonly created?: true
  deduplicated: boolean
  merchantNotified: boolean
  notificationChannel: 'NONE' | 'EMAIL_FREE' | 'PAID_PUSH'
  notificationReceipt?: MerchantNotificationReceipt
}

export interface ContactRecord {
  readonly id: string
  readonly tenantId: string
  readonly email: string
  readonly name: string
  readonly companyDomain: string | null
  readonly inquiryCount: number
}

export interface AssignmentPolicy {
  readonly mode: 'MANUAL' | 'ROUND_ROBIN' | 'BY_COUNTRY_OR_PRODUCT'
  readonly salesMemberIds: readonly string[]
  readonly countryMap?: Readonly<Record<string, string>>
}

export interface StorefrontChatReply {
  readonly mode: 'AI_ANSWER' | 'LEAD_CAPTURE_PROMPT' | 'HANDOFF_TO_COLLEAGUE' | 'BUDGET_DEGRADED_LEAVE_MESSAGE'
  /** D5-01 欧盟 AI 法强制披露：首句或标识明确告知访客正在与 AI 对话 */
  readonly aiDisclosureIncluded: boolean
  readonly replyText: string
  readonly redactedLogSafePreview: string
}

export interface CrmInquiriesDeps {
  readonly mail: MailSmsAdapter
  readonly audit: AuditSink
  readonly walletForTenant: (tenantId: string) => WalletGate
  readonly factsForTenant: (tenantId: string) => FactReader
  readonly merchantNotifier?: (input: {
    readonly tenantId: string
    readonly idempotencyKey: string
    readonly channel: 'PAID_PUSH' | 'EMAIL_FREE'
  }) => Promise<{ readonly ok: boolean }>
  readonly now?: () => Date
}

export interface CrmInquiriesService {
  setAssignmentPolicy(tenantId: string, policy: AssignmentPolicy): void
  // D1 提交、反垃圾隔离、幂等去重、短时重复合并、探针隐身、自动建客户与通知降级（A6 + A5-14）
  submitInquiry(input: InquirySubmissionInput): Promise<InquirySubmissionResult>
  // D2 列表（自动排除 syntheticProbe 与跨租户数据；支持 SALES 仅看本人与 VIEWER 脱敏联系方式）、状态流转、超时升级、保留期清理与二次验证 CSV 导出
  listMerchantInquiries(ctx: TenantContext, opts?: { includeSpam?: boolean; salesOwnOnly?: boolean }): readonly InquiryRecord[]
  transitionInquiryStatus(ctx: TenantContext, inquiryId: string, nextStatus: InquiryStatus): Promise<InquiryRecord>
  findOverdueUnrespondedInquiries(tenantId: string, slaMinutes?: number): readonly InquiryRecord[]
  purgeExpiredInquiries(tenantId: string, retentionMonths?: number): { deletedSpam: number; deletedExpiredNormal: number }
  exportInquiriesCsv(ctx: TenantContext, opts: { stepUpVerified: boolean }): Promise<string>
  // D3 仅基于已确认事实生成回复草稿（严禁编造未确认数字/证书）
  draftFactBoundReply(
    ctx: TenantContext,
    input: { inquiryId: string; referencedFactIds: readonly string[]; templateBody: string },
  ): Promise<{ draftText: string }>
  // D4 客户列表
  listContacts(tenantId: string): readonly ContactRecord[]
  // D5 站点 AI 客服（开场 AI 披露、问价格/交期/定制转留资、禁承诺未发布信息、买家日预算耗尽自动降级留言）
  handleStorefrontChatTurn(input: {
    tenantId: string
    sessionId: string
    visitorMessage: string
    publishedFactsSummary: readonly string[]
    dailyChatBudgetExhausted?: boolean
    locale?: 'en' | 'zh' | 'zh-TW'
  }): Promise<StorefrontChatReply>
}
