// H1 模型网关与模型选择（R1 25 个功能点 + R2 1 个）的类型契约。
// 对接 @platform/core 的 ModelGateway、ModelRequest、ModelResponse、WalletGate 接口。

import type { DataLevel, Modality, ModelGateway, ModelRequest, ModelResponse, WalletGate } from '@platform/core'

/** H1-03 三类端点限制类别 */
export const ENDPOINT_CATEGORIES = ['CN_DIRECT', 'OPEN_OFFSHORE', 'RESTRICTED'] as const
export type EndpointCategory = (typeof ENDPOINT_CATEGORIES)[number]

/** H1-05 商户对受限供应商的资格状态：UNKNOWN 等同不合资格（H1-05、H1-08） */
export const ELIGIBILITY_STATUSES = ['UNKNOWN', 'ELIGIBLE', 'INELIGIBLE', 'REVOKED'] as const
export type EligibilityStatus = (typeof ELIGIBILITY_STATUSES)[number]

/** H1-02、H1-21 模型端点登记与供应商数据处理台账 */
export interface ModelEndpointDef {
  readonly key: string
  readonly provider: string
  readonly model: string
  readonly category: EndpointCategory
  /** 数据处理与托管国家/地区代码（如 CN、SG、US） */
  readonly dataRegion: string
  readonly modalities: readonly Modality[]
  readonly contextWindow: number
  /** 每百万输入/输出/缓存 token 的供应商公开原价（单位：USD micros）；图片/视频用 unitPriceMicrosUsd */
  readonly inputPricePerMillionMicros: number
  readonly outputPricePerMillionMicros: number
  readonly cachedPricePerMillionMicros: number
  /** 图片每张或视频每秒原价（USD micros） */
  readonly unitPriceMicrosUsd?: number
  /** 是否支持稳定结构化 JSON Schema 输出（H1-18） */
  readonly supportsStructuredOutput: boolean
  readonly enabled: boolean
  /** H1-13、H1-24 各任务类别的评估得分（0–100） */
  readonly evalScores?: Readonly<Record<string, number>>
  /** H1-21 供应商条款：不用于训练、零保留状态 */
  readonly terms: {
    readonly usedForTraining: boolean
    readonly zeroRetentionEnabled: boolean
    readonly retentionDays: number
  }
}

/** H1-04 受限供应商地区与控制人政策 */
export interface ProviderPolicyDef {
  readonly provider: string
  readonly supportedCountries: readonly string[]
  readonly checksIncorporationCountry: boolean
  readonly checksBeneficialOwnerCountry: boolean
}

/** H1-05 商户 × 供应商资格记录 */
export interface TenantProviderEligibility {
  readonly provider: string
  readonly status: EligibilityStatus
  /** YYYY-MM-DD 复核到期日；today >= reviewDueDate 视同回到 UNKNOWN（共用规范 §5.1 模型资格状态机） */
  readonly reviewDueDate: string | null
}

/** H1-22 境内处理同意书状态 */
export interface CnProcessingConsentSnapshot {
  readonly active: boolean
  readonly signedByOwnerId: string
  readonly version: string
  /** 允许的境内供应商列表（小写，如 ['deepseek', 'dashscope_cn']） */
  readonly providers: readonly string[]
}

/** H1-12、H1-13 商户按任务类别选择的主模型与备用模型 */
export interface TaskModelChoice {
  readonly primaryEndpointKey: string
  readonly fallbackEndpointKey?: string | null
  /** 若是检查类任务（H1-13），要求的最低评估分门槛 */
  readonly minEvalScore?: number
}

/** H1-23 第二道防线：每个租户两把虚拟网关密钥的白名单映射 */
export interface TenantGatewayKeys {
  readonly cnKeyId: string
  readonly cnAllowedEndpoints: ReadonlySet<string>
  readonly offshoreKeyId: string
  readonly offshoreAllowedEndpoints: ReadonlySet<string>
}

/** H1-15、R-079 保护性花费上限（查不到即失败关闭） */
export interface SpendProtectionSnapshot {
  readonly tenantDailyCapMicrosUsd: number
  readonly tenantSpentTodayMicrosUsd: number
  readonly tenantThrottleThresholdMicrosUsd?: number
  readonly platformDailyCapMicrosUsd: number
  readonly platformSpentTodayMicrosUsd: number
  readonly taskDailyCapMicrosUsd?: number
  readonly taskSpentTodayMicrosUsd?: number
}

export interface RouteDecisionInput {
  readonly today: string
  readonly request: Pick<ModelRequest, 'taskKey' | 'dataLevel' | 'modality' | 'initiator' | 'outputSchema'>
  readonly choice: TaskModelChoice
  readonly endpoints: ReadonlyMap<string, ModelEndpointDef>
  readonly providerPolicies: ReadonlyMap<string, ProviderPolicyDef>
  readonly eligibilities: ReadonlyMap<string, TenantProviderEligibility>
  readonly cnConsent: CnProcessingConsentSnapshot | null
  readonly gatewayKeys?: TenantGatewayKeys
  readonly spendProtection: SpendProtectionSnapshot | null
}

export interface RouteDecision {
  readonly selectedEndpoint: ModelEndpointDef
  readonly backupEndpoint: ModelEndpointDef | null
  readonly usedFallbackInRouting: boolean
  readonly fallbackReason?: 'initiator_unsupported_country'
  readonly requiresRedaction: boolean
  readonly virtualKeyId: string | null
}

// ---------------------------------------------------------------- H1-14 双向 PII 脱敏

export interface RedactionMap {
  readonly placeholderToOriginal: ReadonlyMap<string, string>
  readonly count: number
  readonly detectedKinds: readonly ('email' | 'phone' | 'wechat' | 'person_name')[]
}

export interface RedactedTextResult {
  readonly text: string
  readonly map: RedactionMap
}

export interface RedactedPayloadResult<T = unknown> {
  readonly sanitized: T
  readonly map: RedactionMap
}

// ---------------------------------------------------------------- 网关传输层与调用计量记录

export interface TransportCompletionRequest {
  readonly endpoint: ModelEndpointDef
  readonly virtualKeyId: string | null
  readonly taskKey: string
  readonly promptVersion: string
  readonly variables: Record<string, unknown>
  readonly outputSchema?: Record<string, unknown>
  readonly maxOutputTokens?: number
  readonly attempt: number
}

export interface TransportCompletionResult {
  readonly rawText: string
  readonly parsedJson?: unknown
  readonly usage: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cachedTokens: number
    readonly units?: number
  }
}

export interface LlmTransport {
  complete(req: TransportCompletionRequest): Promise<TransportCompletionResult>
}

/** H1-16 每次模型调用的审计/计量记录（默认不存提示词与回复正文，且绝不含明文 PII） */
export interface ModelCallRecord {
  readonly callId: string
  readonly tenantId: string
  readonly taskKey: string
  readonly dataLevel: DataLevel
  readonly modality: Modality
  readonly initiatorKind: 'MEMBER' | 'BUYER' | 'SYSTEM'
  readonly initiatorCountry: string | null
  readonly endpointKey: string
  readonly provider: string
  readonly promptVersion: string
  readonly usedFallback: boolean
  readonly attempts: number
  readonly usage: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cachedTokens: number
  }
  readonly rawCostMicrosUsd: number
  readonly chargedMicrosUsd: number
  readonly latencyMs: number
  readonly status: 'SUCCEEDED' | 'FAILED'
  readonly errorCode?: string
  readonly idempotencyKey: string
}

export interface GatewayRuntimeContext {
  readonly tenantId: string
  readonly today: string
  readonly markupBps?: number
  readonly choiceForTask: (taskKey: string) => TaskModelChoice | null
  readonly promptVersionForTask?: (taskKey: string) => string
  readonly endpoints: ReadonlyMap<string, ModelEndpointDef>
  readonly providerPolicies: ReadonlyMap<string, ProviderPolicyDef>
  readonly eligibilities: ReadonlyMap<string, TenantProviderEligibility>
  readonly cnConsent: CnProcessingConsentSnapshot | null
  readonly gatewayKeys?: TenantGatewayKeys
  readonly spendProtection: SpendProtectionSnapshot | null
  readonly walletGate: WalletGate
  readonly transport: LlmTransport
  readonly onCallRecorded?: (record: ModelCallRecord) => void | Promise<void>
}

export type { ModelGateway, ModelRequest, ModelResponse }
