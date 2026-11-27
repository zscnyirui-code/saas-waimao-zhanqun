// A3 自助开通向导 + A7 帮助与一键自助诊断 + H7 经营助手（RBAC继承+确认卡） + 全平台 12 包纯后端集成运行时契约。

import type { BuiltinWalletLedger, PlatformAdapterSuite } from '@platform/adapters'
import type { KnowledgeRetrievalEngine, ModelGateway, PromptEvalRegistry } from '@platform/ai-gateway'
import type { CatalogFactsService } from '@platform/catalog-facts'
import type { Permission, TenantContext } from '@platform/core'
import type { CrmInquiriesService } from '@platform/crm-inquiries'
import type { GrowthOpsService } from '@platform/growth-ops'
import type { IndustryPackRegistry } from '@platform/industry-packs'
import type { ExternalImportSourceKind, IntakeParserEngine } from '@platform/parser'
import type { SiteEngine } from '@platform/site-engine'
import type { TenancyService } from '@platform/tenancy'
import type { TradePaymentsService } from '@platform/trade-payments'
import type { AutopilotGuard, WorkflowEngine } from '@platform/workflows'

// ---------------------------------------------------------------- A3 自助开通向导

export const ONBOARDING_STEP_CODES = [
  'SELECT_INDUSTRY',
  'IMPORT_MATERIALS',
  'CONFIRM_CANDIDATE_FACTS',
  'CHECK_MINIMUM_READINESS',
  'PREVIEW_FREE_LAYOUT',
  'FIRST_TOPUP_AND_ESTIMATE',
  'GENERATE_SITE_DRAFT',
  'PREVIEW_SAMPLE_GUARD',
  'CONFIGURE_SUBDOMAIN',
  'RUN_RELEASE_QA',
  'PUBLISH_FIRST_SITE',
] as const

export type OnboardingStepCode = (typeof ONBOARDING_STEP_CODES)[number]

export type MissingReadinessItem = 'COMPANY_NAME' | 'AT_LEAST_3_PRODUCTS_WITH_REAL_PHOTO' | 'CONTACT_INFO'

export interface OnboardingSessionState {
  readonly tenantId: string
  readonly industryCode: string | null
  readonly currentStepIndex: number
  readonly currentStep: OnboardingStepCode
  readonly completedSteps: readonly OnboardingStepCode[]
  readonly containsSampleData: boolean
  readonly watermarkRequired: boolean
  readonly publishedReleaseId: string | null
  readonly reminderCountSent: number
  readonly optedOutReminders: boolean
  readonly startedAtIso: string
  readonly lastActiveAtIso: string
  readonly stepDurationMsByCode: Readonly<Record<string, number>>
}

export interface ReadinessCheckResult {
  readonly ready: boolean
  readonly missingItems: readonly MissingReadinessItem[]
  readonly confirmedCompanyName: string | null
  readonly qualifiedProductCount: number
  readonly hasConfirmedContact: boolean
}

export interface OnboardingSourceImportInput {
  readonly tenantId: string
  readonly sourceKind: ExternalImportSourceKind
  readonly sourceUrlOrRef: string
  readonly ownershipAttested: boolean
  readonly robotsDisallowed?: boolean
  readonly rawEntries: readonly {
    readonly subjectType: 'COMPANY' | 'PRODUCT' | 'FACTORY'
    readonly subjectId?: string | null
    readonly attributeKey: string
    readonly rawValue: string
  }[]
}

// ---------------------------------------------------------------- A7 帮助与支持、一键自助诊断与负反馈回流

export type DiagnosticCheckKind = 'DOMAIN_DNS_SSL' | 'INQUIRY_FORM_PROBE' | 'SOCIAL_ACCOUNT_TOKEN' | 'PAYOUT_ACCOUNT_STATUS'

export interface DiagnosticCheckItem {
  readonly check: DiagnosticCheckKind
  readonly healthy: boolean
  readonly summary: string
  readonly fixSteps: readonly string[]
}

export interface SelfServiceDiagnosticReport {
  readonly tenantId: string
  readonly checkedAtIso: string
  readonly allHealthy: boolean
  readonly items: readonly DiagnosticCheckItem[]
}

export interface HelpArticle {
  readonly slug: string
  readonly title: string
  readonly category: 'ONBOARDING' | 'BILLING' | 'DOMAIN' | 'INQUIRY' | 'PAYMENTS' | 'COMPLIANCE'
  readonly body: string
}

export interface H3NegativeFeedbackRecord {
  readonly id: string
  readonly tenantId: string
  readonly scene: string
  readonly traceId: string
  readonly sanitizedReason: string
  readonly createdAtIso: string
}

export interface SupportEscalationTicket {
  readonly ticketId: string
  readonly tenantId: string
  readonly subject: string
  readonly attachedDiagnostics: SelfServiceDiagnosticReport
  readonly status: 'OPEN'
}

// ---------------------------------------------------------------- H7 经营助手（对话入口）

export type MerchantAssistantIntent =
  | 'EDIT_SITE_PATCH'
  | 'QUERY_ANALYTICS'
  | 'DRAFT_INQUIRY_REPLY'
  | 'PREPARE_QUOTE_DRAFT'
  | 'PUBLISH_SITE_RELEASE'
  | 'SEND_APPROVED_QUOTE'
  | 'EXPLAIN_INTERCEPTION'
  | 'UNKNOWN_UNSUPPORTED'

export interface PendingActionConfirmationCard {
  readonly cardId: string
  readonly tenantId: string
  readonly requestedByUserId: string
  readonly intent: 'EDIT_SITE_PATCH' | 'PUBLISH_SITE_RELEASE' | 'SEND_APPROVED_QUOTE'
  readonly requiredPermission: Permission
  readonly summary: string
  readonly impactPreview: Readonly<Record<string, unknown>>
  readonly status: 'PENDING_CONFIRMATION' | 'CONFIRMED_EXECUTED' | 'CANCELLED'
  readonly createdAtIso: string
}

export interface MerchantAssistantTurnResult {
  readonly intent: MerchantAssistantIntent
  readonly mode: 'DIRECT_READONLY_ANSWER' | 'CONFIRMATION_REQUIRED' | 'UNSUPPORTED_REFUSAL'
  readonly answerText: string
  readonly redactedPromptPreview: string
  readonly confirmationCard: PendingActionConfirmationCard | null
  readonly dataPayload?: Readonly<Record<string, unknown>>
}

// ---------------------------------------------------------------- 全平台统一纯后端运行时与编排服务

export interface PlatformBackendRuntime {
  readonly adapters: PlatformAdapterSuite
  readonly wallet: BuiltinWalletLedger
  readonly growthOps: GrowthOpsService
  readonly tenancy: TenancyService
  readonly parser: IntakeParserEngine
  readonly industryRegistry: IndustryPackRegistry
  readonly catalogFacts: CatalogFactsService
  readonly modelGateway: ModelGateway
  readonly promptEval: PromptEvalRegistry
  readonly knowledgeRetrieval: KnowledgeRetrievalEngine
  readonly workflows: WorkflowEngine
  readonly autopilot: AutopilotGuard
  readonly siteEngine: SiteEngine
  readonly crmInquiries: CrmInquiriesService
  readonly tradePayments: TradePaymentsService
  readonly orchestration: PlatformOrchestrationService
}

export interface PlatformOrchestrationService {
  // A3 自助开通向导
  startOrResumeOnboarding(ctx: TenantContext, industryCode?: string): OnboardingSessionState
  advanceOnboardingStep(ctx: TenantContext, completedStep: OnboardingStepCode, elapsedMs?: number): OnboardingSessionState
  rollbackOnboardingStep(ctx: TenantContext, targetStep: OnboardingStepCode): OnboardingSessionState
  importExternalMaterialsInWizard(ctx: TenantContext, input: OnboardingSourceImportInput): Promise<{ importedCandidateCount: number }>
  checkMinimumReadiness(tenantId: string): Promise<ReadinessCheckResult>
  previewFreeLayoutWithoutModel(tenantId: string): {
    readonly invokedPaidModel: false
    readonly sections: readonly string[]
    readonly estimatedFirstGenRangeUsdMicros: { readonly min: number; readonly max: number }
  }
  enableSampleWatermarkPreview(ctx: TenantContext): OnboardingSessionState
  clearSampleDataForRealPublish(ctx: TenantContext): OnboardingSessionState
  assertPublishAllowedFromWizard(tenantId: string): void
  evaluateOnboardingChurnReminders(tenantId: string, hoursSinceLastActive: number): {
    readonly shouldSendReminder: boolean
    readonly totalRemindersSent: number
  }
  optOutOnboardingReminders(tenantId: string): void

  // A7 帮助与一键自助诊断
  registerHelpArticle(article: HelpArticle): void
  runSelfServiceDiagnostics(ctx: TenantContext, opts?: { domainHostname?: string }): Promise<SelfServiceDiagnosticReport>
  answerHelpCenterQuestion(
    ctx: TenantContext,
    question: string,
  ): {
    readonly answer: string
    readonly matchedArticleSlugs: readonly string[]
    readonly executedSideEffects: 0
    readonly refusedWriteAttempt: boolean
  }
  submitNegativeGenerationFeedback(
    ctx: TenantContext,
    input: { scene: string; traceId: string; rawReasonText: string },
  ): H3NegativeFeedbackRecord
  listH3FeedbackCandidates(tenantId: string): readonly H3NegativeFeedbackRecord[]
  escalateSupportTicket(ctx: TenantContext, input: { subject: string; domainHostname?: string }): Promise<SupportEscalationTicket>

  // H7 经营助手（对话入口）
  classifyMerchantAssistantIntent(utterance: string): MerchantAssistantIntent
  handleMerchantAssistantTurn(
    ctx: TenantContext,
    input: {
      utterance: string
      targetId?: string
      interceptionReasons?: readonly string[]
      patchPayload?: Readonly<Record<string, unknown>>
    },
  ): Promise<MerchantAssistantTurnResult>
  confirmAssistantActionCard(ctx: TenantContext, cardId: string): Promise<PendingActionConfirmationCard>
}
