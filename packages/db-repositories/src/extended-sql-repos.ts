// PKG-34：接通 0001_init.sql 其余全部 20 张 PostgreSQL 真实数据表（运行于 @platform/db 的 pglite / bridge / pg + FORCE RLS 之上，零改动迁移文件）。

import type { EventType } from '@platform/core'
import type { Db } from '@platform/db'
import { createExtendedCatalogAndSiteRepositories } from './extended-catalog-and-site-repo.ts'
import { createExtendedOpsAndWorkflowRepositories } from './extended-ops-and-workflow-repo.ts'

export interface PgAssetRow {
  readonly id: string
  readonly tenantId: string
  readonly kind: 'IMAGE' | 'VIDEO' | 'DOCUMENT'
  readonly origin: 'UPLOADED' | 'AI_GENERATED' | 'AI_EDITED' | 'LICENSED_STOCK'
  readonly storageKey: string
  readonly sha256: string
  readonly isFactualDepiction: boolean
  readonly aiModel: string | null
}

export interface PgCategoryRow {
  readonly id: string
  readonly tenantId: string
  readonly parentId: string | null
  readonly nameZh: string
  readonly slug: string
  readonly sortOrder: number
}

export interface PgProductRow {
  readonly id: string
  readonly tenantId: string
  readonly categoryId: string | null
  readonly sku: string | null
  readonly modelNo: string | null
  readonly nameZh: string
  readonly slug: string
  readonly status: 'DRAFT' | 'ACTIVE' | 'DISCONTINUED'
}

export interface PgSiteDomainRow {
  readonly id: string
  readonly tenantId: string
  readonly siteId: string
  readonly hostname: string
  readonly isPrimary: boolean
  readonly status: 'PENDING_DNS' | 'VERIFYING' | 'ACTIVE' | 'FAILED' | 'REMOVED'
}

export interface PgWorkflowRunRow {
  readonly id: string
  readonly tenantId: string
  readonly workflowKey: 'W1_INTAKE' | 'W2_SITE_BUILD' | 'W3_SITE_EDIT' | 'W4_INQUIRY' | 'W5_WEEKLY_BRIEF' | 'E1_QUOTE_APPROVAL'
  readonly status: 'QUEUED' | 'RUNNING' | 'WAITING_APPROVAL' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'
  readonly costMicros: number
  readonly budgetMicros: number
  readonly idempotencyKey: string | null
}

export interface ExtendedPgRepositories {
  // 1. legal_acceptance（A1-09 协议签署落库与唯一版本幂等）
  recordLegalAcceptanceInDb(input: {
    readonly tenantId: string
    readonly userId: string
    readonly docType: 'TERMS' | 'DPA' | 'PRIVACY' | 'AI_NOTICE'
    readonly docVersion: string
  }): Promise<{ readonly id: string; readonly docType: string; readonly docVersion: string }>
  listLegalAcceptancesFromDb(
    tenantId: string,
    userId?: string,
  ): Promise<readonly { readonly docType: string; readonly docVersion: string; readonly acceptedBy: string }[]>

  // 2. company_profile + asset + brand（B3 / B5 真库落表与 SQL CHECK: AI 图禁设 is_factual_depiction）
  upsertCompanyProfileInDb(input: {
    readonly tenantId: string
    readonly userId?: string
    readonly businessModels: readonly ('OEM' | 'ODM' | 'OWN_BRAND' | 'WHOLESALE' | 'TRADING' | 'SERVICE')[]
    readonly targetMarkets: readonly string[]
    readonly introZh: string | null
  }): Promise<{
    readonly tenantId: string
    readonly businessModels: readonly string[]
    readonly targetMarkets: readonly string[]
    readonly introZh: string | null
  }>
  insertAssetInDb(input: {
    readonly tenantId: string
    readonly userId?: string
    readonly kind: 'IMAGE' | 'VIDEO' | 'DOCUMENT'
    readonly origin: PgAssetRow['origin']
    readonly storageKey: string
    readonly mimeType: string
    readonly sizeBytes: number
    readonly sha256: string
    readonly isFactualDepiction?: boolean
    readonly aiModel?: string | null
  }): Promise<PgAssetRow>
  upsertBrandInDb(input: {
    readonly tenantId: string
    readonly userId?: string
    readonly logoAssetId: string | null
    readonly designTokens: Record<string, unknown>
    readonly tone: 'INDUSTRIAL' | 'PREMIUM' | 'FRIENDLY' | 'TECHNICAL'
  }): Promise<{ readonly tenantId: string; readonly logoAssetId: string | null; readonly tone: string }>

  // 3. product_category + product + product_asset + glossary_term（B4 / B7 复合租户外键隔离）
  insertCategoryInDb(input: {
    readonly tenantId: string
    readonly userId?: string
    readonly parentId?: string | null
    readonly nameZh: string
    readonly slug: string
    readonly sortOrder?: number
  }): Promise<PgCategoryRow>
  upsertProductInDb(input: {
    readonly tenantId: string
    readonly userId?: string
    readonly categoryId?: string | null
    readonly sku?: string | null
    readonly modelNo?: string | null
    readonly nameZh: string
    readonly slug: string
    readonly status?: 'DRAFT' | 'ACTIVE' | 'DISCONTINUED'
  }): Promise<PgProductRow>
  bindProductAssetInDb(input: {
    readonly tenantId: string
    readonly userId?: string
    readonly productId: string
    readonly assetId: string
    readonly role: 'MAIN' | 'GALLERY' | 'DATASHEET' | 'CERTIFICATE'
  }): Promise<void>
  listTenantProductsFromDb(tenantId: string, userId?: string): Promise<readonly PgProductRow[]>
  upsertGlossaryTermInDb(input: {
    readonly tenantId: string
    readonly userId?: string
    readonly sourceZh: string
    readonly locale: string
    readonly target: string
    readonly note?: string | null
  }): Promise<{ readonly id: string; readonly sourceZh: string; readonly locale: string; readonly target: string }>
  listGlossaryTermsFromDb(
    tenantId: string,
    locale?: string,
    userId?: string,
  ): Promise<readonly { readonly sourceZh: string; readonly locale: string; readonly target: string }[]>

  // 4. site_domain + mail_dns_setup（C8 唯一主域索引与营销发信独立子域 CHECK 约束）
  ensureSiteRowInDb(tenantId: string, defaultLocale?: string): Promise<{ readonly siteId: string }>
  bindSiteDomainInDb(input: {
    readonly tenantId: string
    readonly siteId: string
    readonly hostname: string
    readonly isPrimary: boolean
    readonly status?: PgSiteDomainRow['status']
  }): Promise<PgSiteDomainRow>
  upsertMailDnsSetupInDb(input: {
    readonly tenantId: string
    readonly domainId: string
    readonly provider: 'GOOGLE_WORKSPACE' | 'MICROSOFT_365' | 'ZOHO' | 'OTHER'
    readonly purpose: 'STAFF_MAILBOX' | 'TRANSACTIONAL' | 'MARKETING'
    readonly sendingSubdomain?: string | null
    readonly expectedRecords: Record<string, unknown>
  }): Promise<{ readonly id: string; readonly purpose: string; readonly status: string }>

  // 5. inquiry_event + notification_binding + notification（D2 时间线与 A6 幂等去重通知表）
  appendInquiryEventInDb(input: {
    readonly tenantId: string
    readonly inquiryId: string
    readonly type: 'NOTE' | 'STATUS_CHANGE' | 'ASSIGN' | 'REPLY_DRAFTED' | 'REPLY_SENT' | 'RISK_FLAG' | 'PAYMENT_CHANGE_ALERT'
    readonly actorType: 'USER' | 'AI' | 'SYSTEM'
    readonly actorId?: string | null
    readonly payload: Record<string, unknown>
  }): Promise<{ readonly id: string; readonly type: string }>
  listInquiryEventsFromDb(
    tenantId: string,
    inquiryId: string,
  ): Promise<readonly { readonly id: string; readonly type: string; readonly payload: Record<string, unknown> }[]>
  upsertNotificationBindingInDb(input: {
    readonly tenantId: string
    readonly userId: string
    readonly channel: 'WECHAT' | 'WHATSAPP' | 'ZALO' | 'EMAIL' | 'TELEGRAM'
    readonly address: string
  }): Promise<{ readonly id: string; readonly channel: string; readonly address: string; readonly verifiedAt: string | null }>
  enqueueNotificationInDb(input: {
    readonly tenantId: string
    readonly userId: string
    readonly channel: 'WECHAT' | 'WHATSAPP' | 'ZALO' | 'EMAIL' | 'IN_APP'
    readonly templateKey: string
    /** A6-03：显式可通知事件，0154 起保存；摘要等无单一来源的通知省略。 */
    readonly eventType?: EventType
    readonly payload: Record<string, unknown>
    readonly dedupeKey: string
  }): Promise<{ readonly notificationId: string; readonly deduplicated: boolean }>

  // 6. onboarding_project + checklist_item + time_entry（A3 / 运营平台角色写、租户 RLS 只读）
  upsertOnboardingAndChecklistByPlatform(input: {
    readonly staffId: string
    readonly reason: string
    readonly tenantId: string
    readonly stage: 'COLLECTING' | 'EXTRACTING' | 'CONFIRMING' | 'BUILDING' | 'QA' | 'LAUNCHED'
    readonly checklistKey: string
    readonly checklistStatus: 'TODO' | 'DONE' | 'NA' | 'BLOCKED'
    readonly minutesWorked?: number
  }): Promise<{ readonly projectId: string; readonly stage: string; readonly checklistStatus: string }>
  getTenantOnboardingFromDb(
    tenantId: string,
  ): Promise<{ readonly stage: string; readonly checklist: readonly { readonly key: string; readonly status: string }[] } | null>

  // 7. workflow_run + workflow_step + approval_request（H2 状态镜像与审批挂起落表）
  startWorkflowRunInDb(input: {
    readonly tenantId: string
    readonly workflowKey: PgWorkflowRunRow['workflowKey']
    readonly workflowVersion: string
    readonly budgetMicros: number
    readonly idempotencyKey: string
    readonly triggerInfo?: Record<string, unknown>
  }): Promise<{ readonly run: PgWorkflowRunRow; readonly deduplicated: boolean }>
  recordWorkflowStepAndApprovalInDb(input: {
    readonly tenantId: string
    readonly runId: string
    readonly stepKey: string
    readonly kind: 'AI' | 'PROGRAM' | 'HUMAN'
    readonly stepStatus: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SKIPPED'
    readonly approval?: {
      readonly subjectType: 'FACT_BATCH' | 'SPEC_VERSION' | 'SITE_RELEASE' | 'REPLY_DRAFT' | 'OUTREACH_EMAIL' | 'SOCIAL_POST' | 'QUOTE'
      readonly subjectId: string
      readonly requestedFromUserId: string
      readonly channel: 'WECHAT' | 'WHATSAPP' | 'ZALO' | 'EMAIL' | 'IN_APP'
      readonly summaryZh: string
      readonly expiresAtIso: string
    }
  }): Promise<{ readonly stepId: string; readonly approvalId: string | null }>

  // 8. model_endpoint + model_policy + model_call + usage_record + subscription（H1 数据库 PII 触发器守卫 + I4 计量与订阅）
  registerModelEndpointByPlatform(input: {
    readonly staffId: string
    readonly reason: string
    readonly key: string
    readonly provider: string
    readonly model: string
    readonly baseUrl: string
    readonly hosting: 'SELF_HOSTED' | 'VENDOR'
    readonly dataRegion: string
    readonly allowsPersonalData: boolean
  }): Promise<{ readonly endpointId: string }>
  registerModelPolicyByPlatform(input: {
    readonly staffId: string
    readonly reason: string
    readonly taskKey: string
    readonly dataLevel: 'PUBLIC' | 'INTERNAL' | 'PERSONAL' | 'RESTRICTED'
    readonly primaryEndpointId: string
    readonly fallbackEndpointId?: string | null
    readonly requiresCnConsent?: boolean
    readonly requiresEligibility?: boolean
    readonly enabled?: boolean
    readonly maxOutputTokens: number
    readonly timeoutMs: number
  }): Promise<{ readonly policyId: string }>
  recordModelCallInDb(input: {
    readonly tenantId: string
    readonly endpointId: string
    readonly taskKey: string
    readonly dataLevel: 'PUBLIC' | 'INTERNAL' | 'PERSONAL'
    readonly promptVersion: string
    readonly inputTokens: number
    readonly outputTokens: number
    readonly costMicros: number
    readonly status: 'OK' | 'ERROR' | 'TIMEOUT' | 'FALLBACK_OK'
  }): Promise<{ readonly callId: string }>
  incrementUsageAndUpsertSubscriptionByPlatform(input: {
    readonly staffId: string
    readonly reason: string
    readonly tenantId: string
    readonly meter: 'AI_COST_MICROS' | 'STORAGE_BYTES' | 'INQUIRIES' | 'WHATSAPP_MESSAGES' | 'STAFF_MINUTES' | 'PAGEVIEWS'
    readonly periodDate: string
    readonly deltaQuantity: number
    readonly subscription?: {
      readonly plan: string
      readonly status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED'
      readonly billingEntity: 'MY' | 'US'
      readonly currency: 'MYR' | 'SGD' | 'VND' | 'USD'
      readonly periodStart: string
      readonly periodEnd: string
    }
  }): Promise<{ readonly currentQuantity: number }>
  listTenantUsageRecordsFromDb(tenantId: string): Promise<readonly { readonly meter: string; readonly periodDate: string; readonly quantity: number }[]>
}

export function createExtendedPgRepositories(db: Db): ExtendedPgRepositories {
  return {
    ...createExtendedCatalogAndSiteRepositories(db),
    ...createExtendedOpsAndWorkflowRepositories(db),
  }
}
