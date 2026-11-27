// FRZ-06 / J5 外部系统的统一适配器接口、组件治理清单、租户编排与 local 档位 builtin/sandbox 契约。
// 遵循 ADR-0003 与 ARCHITECTURE.md §4、§6：
//   - APP_PROFILE='local'：9 个开源系统走 builtin，外部付费账号服务走确定性 sandbox（结果必带 sandbox: true）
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

// ---------------------------------------------------------------- J5-08 / J5-09 跨系统租户映射、开户与级联删除编排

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

export interface AuthAdapter extends TenantSystemLifecycle {
  readonly impl: AdapterImplementationKind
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
}

export interface ObjectStorageAdapter extends TenantSystemLifecycle {
  readonly impl: AdapterImplementationKind
  putObject(input: { tenantId: string; path: string; body: Uint8Array | string; contentType: string }): Promise<StoredObjectMeta>
  getObject(input: { tenantId: string; path: string }): Promise<{ body: Uint8Array; meta: StoredObjectMeta } | null>
  createSignedReadUrl(input: { tenantId: string; path: string; expiresInSec: number; nowMs?: number }): string
  verifySignedReadUrl(url: string, nowMs?: number): { valid: boolean; tenantId?: string; path?: string }
}

export interface EdgeRoutePointer {
  readonly hostname: string
  readonly tenantId: string
  readonly releaseId: string
  readonly storagePrefix: string
}

export interface EdgeKvAdapter extends TenantSystemLifecycle {
  readonly impl: AdapterImplementationKind
  putRoute(pointer: EdgeRoutePointer): Promise<void>
  resolveHost(hostname: string): Promise<EdgeRoutePointer | null>
  deleteRoute(hostname: string, tenantId: string): Promise<void>
  /** R-106：以数据库 edge_route 真相表为准对账修复边缘 KV */
  reconcileWithTruth(truthRoutes: readonly EdgeRoutePointer[]): Promise<{ added: number; updated: number; removed: number }>
}

export interface CustomDomainAdapter extends TenantSystemLifecycle {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
  requestHostnameSsl(input: { tenantId: string; hostname: string }): Promise<{
    readonly sandbox: boolean
    readonly txtRecordName: string
    readonly txtRecordValue: string
    readonly status: 'PENDING_DNS' | 'ACTIVE'
  }>
}

// ---------------------------------------------------------------- 3. 邮件与短信收件箱沙盒（SES / SMS / Novu builtin+sandbox）

export interface OutboundMailMessage {
  readonly id: string
  readonly tenantId: string
  readonly to: string
  readonly subject: string
  readonly bodyText: string
  readonly idempotencyKey: string
  readonly sandbox: boolean
}

export interface MailSmsAdapter extends TenantSystemLifecycle {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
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

export interface PaymentAdapter extends TenantSystemLifecycle {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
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

export interface SocialAggregatorAdapter extends TenantSystemLifecycle {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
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

export interface KybScreeningAdapter extends TenantSystemLifecycle {
  readonly impl: 'sandbox' | 'cloud_live'
  readonly sandbox: boolean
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

export interface PlatformAdapterSuite {
  readonly profile: AppProfile
  readonly components: readonly OssComponentEntry[]
  readonly orchestrator: ProvisionOrchestrator
  readonly auth: AuthAdapter
  readonly storage: ObjectStorageAdapter
  readonly edgeKv: EdgeKvAdapter
  readonly customDomain: CustomDomainAdapter
  readonly mail: MailSmsAdapter
  readonly payment: PaymentAdapter
  readonly social: SocialAggregatorAdapter
  readonly kyb: KybScreeningAdapter
}
