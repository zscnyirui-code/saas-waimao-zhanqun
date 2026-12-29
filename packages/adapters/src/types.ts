// FRZ-06 / J5 外部系统的统一适配器接口、组件治理清单、租户编排与 local 档位 builtin/sandbox 契约。
// 遵循 ADR-0003 与 ARCHITECTURE.md §4、§6：
//   - APP_PROFILE='local'：9 个开源系统走 builtin（Hyperswitch 托管跳付走确定性 sandbox），外部付费账号服务走确定性 sandbox（结果必带 sandbox: true）
//   - APP_PROFILE='production'：任何 sandbox 实现拒绝启动并抛 precondition_failed
//   - 平台不碰钱也不碰卡号（原则四）：支付适配器绝不接收、存储或返回任何卡号/CVV 字段

import type { DataLevel } from '@platform/core'

export const APP_PROFILES = ['local', 'staging', 'production'] as const
export type AppProfile = (typeof APP_PROFILES)[number]

export type AdapterImplementationKind = 'builtin' | 'sandbox' | 'oss_remote' | 'cloud_live'

/** J5-01 开源组件与外部服务登记项 */
export interface OssComponentEntry {
  readonly code: string
  readonly name: string
  readonly roleInPlatform: string
  readonly license: string
  readonly stateful: boolean
  readonly maxDataLevel: DataLevel
  readonly localFallback: 'builtin' | 'sandbox'
  readonly exitStrategy: string
  readonly allowedEgressDomains: readonly string[]
}

// ---------------------------------------------------------------- J5-08 / J5-09 / J5-11 跨系统租户映射、开户与级联删除编排

export interface ExternalTenantMapping {
  readonly tenantId: string
  readonly systemCode: string
  readonly externalOrgId: string
  readonly status: 'ACTIVE' | 'SUSPENDED' | 'DELETED'
  readonly updatedAtIso: string
}

export interface TenantSystemLifecycle {
  readonly systemCode: string
  provisionTenant(tenantId: string, idempotencyKey: string): Promise<{ externalOrgId: string }>
  suspendTenant(tenantId: string): Promise<void>
  purgeTenantData(tenantId: string): Promise<{ deletedCount: number; proofId: string }>
  hasAnyTenantData(tenantId: string): Promise<boolean>
}

/**
 * 按租户导出与按保留期清理（J5-09）。九个受管系统的适配器接口必须实现；
 * 其他外部适配器（存储、边缘 KV、域名、邮件等）可选实现，测试与调用方自建的替身不受影响。
 * 编排（ProvisionOrchestrator）只需要基础生命周期。
 */
export interface TenantDataLifecycleOps {
  /** J5-09 导出：只读返回该租户在本系统的全部记录与规范化 JSON 的 sha256 */
  exportTenantData(tenantId: string): Promise<{ exportedCount: number; exportId: string; sha256: string; records: readonly unknown[] }>
  /**
   * J5-09 保留期到期清理：只删该租户、创建时间严格早于 olderThan 的带时间业务记录；
   * 绝不删组织/账户映射对象；幂等。purgedCount 为删除的明细记录数（如 Umami 的 pageViews/uniqueVisitors 等累计汇总指标会保留）。
   */
  purgeExpiredTenantData(tenantId: string, olderThan: Date): Promise<{ purgedCount: number; proofId: string }>
}

export interface TenantDataLifecycle extends TenantSystemLifecycle, TenantDataLifecycleOps {}

export interface ProvisionOrchestrator {
  registerSystem(sys: TenantSystemLifecycle): void
  provisionAll(tenantId: string, idempotencyKey: string): Promise<readonly ExternalTenantMapping[]>
  suspendAll(tenantId: string): Promise<void>
  /** J5-09、CH-5：逐个系统删除并留存凭证；任一系统失败则 completed=false，支持幂等重跑补齐 */
  purgeAll(tenantId: string): Promise<{
    readonly completed: boolean
    readonly results: readonly { systemCode: string; ok: boolean; proofId?: string; error?: string }[]
  }>
  getMappings(tenantId: string): readonly ExternalTenantMapping[]
}

// ---------------------------------------------------------------- 1. 认证与身份适配器（Logto builtin）

export interface AuthAdapter extends TenantDataLifecycle {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide?: string
  issueEmailOtp(email: string): Promise<{ challengeId: string; codeForLocalDevOnly?: string }>
  verifyEmailOtp(challengeId: string, code: string): Promise<{ verified: boolean; email?: string }>
  createSession(input: { tenantId: string; userId: string; ttlSec: number }): Promise<{ sessionId: string; tokenHash: string }>
  verifySession(tokenHash: string): Promise<{ tenantId: string; userId: string } | null>
  revokeTenantSessions(tenantId: string): Promise<number>
}

// ---------------------------------------------------------------- 2. 对象存储与边缘路由/域名适配器（Cloudflare 本地实现）

export interface StoredObjectMeta {
  readonly key: string
  readonly tenantId: string
  readonly sizeBytes: number
  readonly sha256: string
  readonly contentType: string
  /** 原样保存的 Content-Disposition（网关上传一律以 attachment 开头） */
  readonly contentDisposition?: string
}

export interface ObjectStorageAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide?: string
  putObject(input: { tenantId: string; path: string; body: Uint8Array | string; contentType: string; contentDisposition?: string }): Promise<StoredObjectMeta>
  getObject(input: { tenantId: string; path: string }): Promise<{ body: Uint8Array; meta: StoredObjectMeta } | null>
  /** Whether a non-empty object is there, without reading its content; a store that cannot tell leaves it out. */
  hasObject?(input: { tenantId: string; path: string }): Promise<boolean>
  createSignedReadUrl(input: { tenantId: string; path: string; expiresInSec: number; nowMs?: number }): string
  verifySignedReadUrl(url: string, nowMs?: number): { valid: boolean; tenantId?: string; path?: string }
}

export interface EdgeRoutePointer {
  readonly hostname: string
  readonly tenantId: string
  readonly releaseId: string
  readonly storagePrefix: string
}

export interface EdgeKvAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide?: string
  putRoute(pointer: EdgeRoutePointer): Promise<void>
  resolveHost(hostname: string): Promise<EdgeRoutePointer | null>
  deleteRoute(hostname: string, tenantId: string): Promise<void>
  /** R-106：以数据库 edge_route 真相表为准对账修复边缘 KV */
  reconcileWithTruth(truthRoutes: readonly EdgeRoutePointer[]): Promise<{ added: number; updated: number; removed: number }>
}

export interface CustomDomainAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  readonly replaceGuide?: string
  requestHostnameSsl(input: { tenantId: string; hostname: string }): Promise<{
    readonly sandbox: boolean
    readonly txtRecordName: string
    readonly txtRecordValue: string
    readonly status: 'PENDING_DNS' | 'ACTIVE'
  }>
}

// ---------------------------------------------------------------- 3. 邮件与短信收件箱沙盒（SES / SMS sandbox）

export interface OutboundMailMessage {
  readonly id: string
  readonly tenantId: string
  readonly to: string
  readonly subject: string
  readonly bodyText: string
  readonly idempotencyKey: string
  readonly sandbox: boolean
}

export interface MailSmsAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  readonly replaceGuide?: string
  addSuppression(tenantId: string, email: string): Promise<void>
  sendMail(input: {
    tenantId: string
    to: string
    subject: string
    bodyText: string
    idempotencyKey: string
  }): Promise<{ messageId: string; deduplicated: boolean; sandbox: boolean }>
  listInboxForTenant(tenantId: string): readonly OutboundMailMessage[]
}

// ---------------------------------------------------------------- 4. 支付机构适配器（Hyperswitch PayPal / Airwallex sandbox，严禁卡号）

export type PaymentChannel = 'HYPERSWITCH_PAYPAL' | 'AIRWALLEX_DIRECT'

export interface HostedPaymentSession {
  readonly requestId: string
  readonly tenantId: string
  readonly channel: PaymentChannel
  readonly amountMinor: number
  readonly currency: string
  /** 支付机构回调确认的实收金额（最小货币单位整数）；未收到成功回调前为 null */
  readonly settledAmountMinor: number | null
  /** 实收币种（三位大写）；未收到成功回调前为 null */
  readonly settledCurrency: string | null
  readonly checkoutUrl: string
  readonly externalRef: string
  readonly status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED'
  readonly sandbox: boolean
}

export interface WebhookProcessResult {
  readonly accepted: boolean
  readonly deduplicated: boolean
  readonly tenantId: string
  readonly requestId: string
  readonly nextStatus: HostedPaymentSession['status']
  readonly sandbox: boolean
}

export interface PaymentAdapter extends TenantDataLifecycle {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  readonly replaceGuide?: string
  createHostedCheckout(input: {
    tenantId: string
    requestId: string
    channel: PaymentChannel
    amountMinor: number
    currency: string
    idempotencyKey: string
    extraPayload?: Record<string, unknown>
  }): Promise<HostedPaymentSession>
  signWebhookPayload(rawBody: string): string
  /** 只验签、不改任何状态：与 handleWebhook 内部使用同一个常量时间比较，供入口在推进会话前做等价前置校验 */
  verifyWebhookSignature(rawBody: string, signature: string): boolean
  /** E3/E4 验收：验签 + 同一外部事件重放 10 次账目只变 1 次 */
  handleWebhook(input: { rawBody: string; signature: string }): Promise<WebhookProcessResult>
  refundPayment(input: {
    tenantId: string
    requestId: string
    amountMinor: number
    idempotencyKey: string
  }): Promise<{ refundId: string; status: 'REFUNDED'; sandbox: boolean }>
  getSession(tenantId: string, requestId: string): HostedPaymentSession | null
}

// ---------------------------------------------------------------- 5. 社媒聚合与企业验证筛查沙盒（bundle.social / KYB）

export interface PublishedSocialPost {
  readonly externalPostId: string
  readonly tenantId: string
  readonly platform: string
  readonly delivery: 'PUBLISHED' | 'TIKTOK_DRAFT_BOX'
  readonly url: string
  readonly idempotencyKey: string
  readonly sandbox: boolean
}

export interface SocialAggregatorAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  readonly replaceGuide?: string
  publishPost(input: {
    tenantId: string
    platform: string
    text: string
    delivery?: 'PUBLISHED' | 'TIKTOK_DRAFT_BOX'
    idempotencyKey: string
  }): Promise<{ post: PublishedSocialPost; deduplicated: boolean }>
  deletePost(tenantId: string, externalPostId: string): Promise<boolean>
  listTenantPosts(tenantId: string): readonly PublishedSocialPost[]
}

export interface KybScreeningAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  readonly replaceGuide?: string
  screenEntity(input: {
    tenantId: string
    legalName: string
    country: string
    beneficialOwners: readonly { name: string; residencyCountry: string }[]
  }): Promise<{
    readonly sandbox: boolean
    readonly sanctionHit: boolean
    readonly requiresManualReview: boolean
    readonly screeningRef: string
  }>
}

// ---------------------------------------------------------------- 6. 其余七个核心开源系统适配器契约（ADR-0003 builtin）

export interface ModelGatewayAdapter extends TenantDataLifecycle {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide: string
  issueTenantVirtualKey(input: {
    tenantId: string
    monthlyBudgetMinor: number
    idempotencyKey: string
  }): Promise<{ keyId: string; maskedKey: string; deduplicated: boolean }>
  completeChat(input: {
    tenantId: string
    taskKey: string
    primaryModel: string
    fallbackModel: string
    dataLevel: DataLevel
    promptText: string
    simulatePrimaryFailure?: boolean
  }): Promise<{
    modelUsed: string
    fallbackTriggered: boolean
    promptTokens: number
    completionTokens: number
    callId: string
  }>
  listTenantCalls(tenantId: string): readonly { callId: string; taskKey: string; modelUsed: string }[]
}

export interface BillingMeterAdapter extends TenantDataLifecycle {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide: string
  creditTenantWallet(input: {
    tenantId: string
    currency: 'USD'
    amountMicros: bigint
    idempotencyKey: string
  }): Promise<{ balanceMicros: bigint; deduplicated: boolean }>
  recordMeteredUsage(input: {
    tenantId: string
    metricCode: string
    costMicros: bigint
    idempotencyKey: string
  }): Promise<{ chargeId: string; remainingMicros: bigint; deduplicated: boolean }>
  getTenantBalance(tenantId: string, currency?: 'USD'): Promise<bigint>
}

export interface NotificationHubAdapter extends TenantDataLifecycle {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide: string
  setQuietHours(tenantId: string, enabled: boolean): Promise<void>
  triggerWorkflow(input: {
    tenantId: string
    eventKey: string
    recipient: string
    channel: 'EMAIL' | 'IN_APP' | 'SMS' | 'WHATSAPP'
    isSecurityCritical?: boolean
    idempotencyKey: string
  }): Promise<{ deliveryId: string; status: 'SENT' | 'DEFERRED_QUIET_HOURS'; deduplicated: boolean }>
  listDeliveries(tenantId: string): readonly {
    deliveryId: string
    eventKey: string
    status: 'SENT' | 'DEFERRED_QUIET_HOURS'
  }[]
}

export interface InboxSyncAdapter extends TenantDataLifecycle {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide: string
  openConversation(input: {
    tenantId: string
    channel: 'WEB' | 'WHATSAPP' | 'EMAIL' | 'TELEGRAM'
    buyerHandle: string
    idempotencyKey: string
  }): Promise<{ conversationId: string; deduplicated: boolean }>
  appendMessage(input: {
    tenantId: string
    conversationId: string
    sender: 'BUYER' | 'AI' | 'AGENT'
    body: string
    idempotencyKey: string
  }): Promise<{ messageId: string; deduplicated: boolean }>
  listConversations(tenantId: string): readonly {
    conversationId: string
    buyerHandle: string
    messageCount: number
  }[]
}

export interface WorkflowRuntimeAdapter extends TenantDataLifecycle {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide: string
  triggerTask(input: {
    tenantId: string
    workflowKey: string
    payload: Record<string, unknown>
    requiresApproval?: boolean
    idempotencyKey: string
  }): Promise<{ runId: string; status: 'COMPLETED' | 'WAITING_APPROVAL'; deduplicated: boolean }>
  approveRun(input: { tenantId: string; runId: string; approvedByUserId: string }): Promise<{ runId: string; status: 'COMPLETED' }>
  listRuns(tenantId: string): readonly {
    runId: string
    workflowKey: string
    status: 'COMPLETED' | 'WAITING_APPROVAL'
  }[]
}

export interface SiteAnalyticsAdapter extends TenantDataLifecycle {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide: string
  recordPageView(input: {
    tenantId: string
    siteId: string
    pathname: string
    visitorDailyHash: string
    countryCode?: string
    rawIpOrEmailForbidden?: string
  }): Promise<{ eventId: string }>
  summarizeSite(tenantId: string, siteId: string): Promise<{ pageViews: number; uniqueVisitors: number }>
}

export interface LlmObservabilityAdapter extends TenantDataLifecycle {
  readonly impl: AdapterImplementationKind
  readonly replaceGuide: string
  registerPromptVersion(input: {
    tenantId: string
    promptName: string
    template: string
    idempotencyKey: string
  }): Promise<{ versionId: string; versionNumber: number; deduplicated: boolean }>
  recordTrace(input: { tenantId: string; traceName: string; model: string; redactedInput: string; latencyMs: number }): Promise<{ traceId: string }>
  recordEvalScore(input: { tenantId: string; traceId: string; metric: string; score: number }): Promise<void>
  listTraces(tenantId: string): readonly {
    traceId: string
    traceName: string
    scores: Record<string, number>
  }[]
}

// ---------------------------------------------------------------- 7. 其余三个外部云/付费服务沙盒适配器契约（Turnstile / Messaging / Video）

export interface TurnstileCaptchaAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  readonly replaceGuide: string
  verifyToken(input: { tenantId: string; token: string; remoteAction?: string }): Promise<{ verified: boolean; sandbox: boolean; challengeId: string }>
}

export interface MessagingChannelAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  readonly replaceGuide: string
  sendChannelMessage(input: {
    tenantId: string
    channel: 'WHATSAPP' | 'TELEGRAM' | 'WECHAT'
    recipientHandle: string
    text: string
    within24hWindow?: boolean
    isApprovedTemplate?: boolean
    idempotencyKey: string
  }): Promise<{ deliveryId: string; deduplicated: boolean; sandbox: boolean }>
  listSentMessages(tenantId: string): readonly {
    deliveryId: string
    channel: string
    recipientHandle: string
    sandbox: boolean
  }[]
}

export interface VideoGenerationAdapter extends TenantSystemLifecycle, Partial<TenantDataLifecycleOps> {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  readonly replaceGuide: string
  submitVideoJob(input: {
    tenantId: string
    storyboardId: string
    durationSec: number
    aspectRatio: '9:16' | '16:9' | '1:1'
    idempotencyKey: string
  }): Promise<{
    jobId: string
    status: 'SUCCEEDED'
    durationSec: number
    previewAssetKey: string
    deduplicated: boolean
    sandbox: boolean
  }>
  getVideoJob(tenantId: string, jobId: string): { jobId: string; status: 'SUCCEEDED'; sandbox: boolean } | null
}

// ---------------------------------------------------------------- 8. 全平台外部适配器套件

export interface PlatformAdapterSuite {
  readonly profile: AppProfile
  readonly components: readonly OssComponentEntry[]
  readonly orchestrator: ProvisionOrchestrator
  readonly auth: AuthAdapter & { readonly replaceGuide: string }
  readonly storage: ObjectStorageAdapter & { readonly replaceGuide: string }
  readonly edgeKv: EdgeKvAdapter & { readonly replaceGuide: string }
  readonly customDomain: CustomDomainAdapter & { readonly replaceGuide: string }
  readonly mail: MailSmsAdapter & { readonly replaceGuide: string }
  readonly payment: PaymentAdapter & { readonly replaceGuide: string }
  readonly social: SocialAggregatorAdapter & { readonly replaceGuide: string }
  readonly kyb: KybScreeningAdapter & { readonly replaceGuide: string }
  readonly modelGateway: ModelGatewayAdapter
  readonly billing: BillingMeterAdapter
  readonly notification: NotificationHubAdapter
  readonly inbox: InboxSyncAdapter
  readonly workflow: WorkflowRuntimeAdapter
  readonly analytics: SiteAnalyticsAdapter
  readonly observability: LlmObservabilityAdapter
  readonly turnstile: TurnstileCaptchaAdapter
  readonly messaging: MessagingChannelAdapter
  readonly videoModel: VideoGenerationAdapter
}
