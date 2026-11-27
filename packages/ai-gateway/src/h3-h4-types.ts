// H3 提示词与评估 + H4 检索与知识（纯后端 AI 中台增量契约）。

import type { FactReader, FactRecord, FactSubjectType } from '@platform/core'

// ---------------------------------------------------------------- H3 提示词登记、评估门禁、攻击用例与灰度

export interface PromptTemplateVariant {
  /** 适用端点或模型族标识（如 'default'、'deepseek_cn'、'qwen_intl_sg'、'claude_sonnet'），H3-02 按模型分别调优 */
  readonly targetModelKey: string
  readonly systemTemplate: string
  readonly userTemplate: string
}

export interface PromptSpec {
  readonly promptId: string
  readonly taskKey: string
  readonly version: string
  readonly requiredVariables: readonly string[]
  readonly outputSchema?: Record<string, unknown>
  readonly variants: readonly PromptTemplateVariant[]
}

export interface RenderedPrompt {
  readonly promptId: string
  readonly version: string
  readonly matchedVariantKey: string
  readonly systemText: string
  readonly userText: string
}

export type EvalMetricKey =
  | 'fact_extraction_f1'
  | 'fact_consistency'
  | 'glossary_hit_rate'
  | 'claim_scan_recall'
  | 'inquiry_classification_accuracy'
  | 'social_post_compliance'
  | 'site_patch_pass_rate'
  | 'injection_block_rate'

export interface EvalCaseItem<TInput = Record<string, unknown>, TExpected = unknown> {
  readonly caseId: string
  readonly taskKey: string
  readonly split: 'dev' | 'holdout'
  /** H3-08：评估集只放商户书面同意的资料或合成资料 */
  readonly hasWrittenMerchantConsent: boolean
  readonly input: TInput
  readonly expected: TExpected
}

export interface EvalRunSummary {
  readonly taskKey: string
  readonly modelKey: string
  readonly promptVersion: string
  readonly split: 'dev' | 'holdout'
  readonly totalCases: number
  readonly passedCases: number
  readonly passRate: number
  readonly metricScores: Readonly<Record<string, number>>
  readonly meetsReleaseThreshold: boolean
}

export interface CanaryQualitySignal {
  readonly tenantId: string
  readonly variant: 'control' | 'canary'
  /** 商户对生成结果的修改幅度（0–1） */
  readonly editDistanceRatio: number
  readonly dissatisfied: boolean
  readonly gateBlocked: boolean
}

export interface CanaryComparisonReport {
  readonly canaryRolloutAllowed: boolean
  readonly controlCount: number
  readonly canaryCount: number
  readonly avgEditRatioDelta: number
  readonly dissatisfiedRateDelta: number
  readonly gateBlockRateDelta: number
  readonly reason: string
}

export interface AttackRegressionCorpus {
  readonly uploadedDocAttacks: readonly string[]
  readonly buyerMessageAttacks: readonly string[]
  readonly importedWebAttacks: readonly string[]
}

export interface PromptEvalRegistry {
  registerPrompt(spec: PromptSpec): void
  renderPrompt(input: { taskKey: string; version?: string; modelKey: string; variables: Record<string, unknown> }): RenderedPrompt
  addEvalCase(item: EvalCaseItem): void
  /** H3-03/04 + B6-14：callerRole === 'developer_debug' 请求 holdout 分区时必须抛 forbidden */
  getEvalCases(input: { taskKey: string; split: 'dev' | 'holdout'; callerRole: 'developer_debug' | 'ci_release_gate' }): readonly EvalCaseItem[]
  evaluateModelRun(input: {
    taskKey: string
    modelKey: string
    promptVersion: string
    split: 'dev' | 'holdout'
    callerRole: 'developer_debug' | 'ci_release_gate'
    minPassRate: number
    scorer: (item: EvalCaseItem) => { passed: boolean; metrics?: Record<string, number> }
  }): EvalRunSummary
  selectCanaryVariant(input: { tenantId: string; taskKey: string; canaryPercent: number }): 'control' | 'canary'
  recordQualitySignal(taskKey: string, signal: CanaryQualitySignal): void
  compareCanarySignals(taskKey: string): CanaryComparisonReport
}

// ---------------------------------------------------------------- H4 检索与知识（事实优先 + 租户强制隔离混合检索）

export interface SourceDocumentInput {
  readonly docId: string
  readonly tenantId: string
  readonly fileName: string
  readonly visibility: 'INTERNAL' | 'BUYER_PUBLISHED'
  readonly pages: readonly { readonly pageNumber: number; readonly text: string }[]
}

export interface KnowledgeChunk {
  readonly chunkId: string
  readonly tenantId: string
  readonly docId: string
  readonly fileName: string
  readonly pageNumber: number
  readonly visibility: 'INTERNAL' | 'BUYER_PUBLISHED'
  readonly text: string
  readonly embedding: readonly number[]
}

export interface PlatformKnowledgeEntry {
  readonly id: string
  readonly category: 'certification_rule' | 'social_policy' | 'help_doc'
  readonly title: string
  readonly content: string
  readonly sourceUrl: string
  readonly updatedAtDate: string
  readonly staleAfterDate: string
}

export interface HybridSearchQuery {
  readonly tenantId: string
  readonly query: string
  readonly mode: 'MERCHANT_INTERNAL' | 'BUYER_PUBLIC'
  /** H4-01：若查询目标为结构化参数/证书/条款，传入主体与事实读取器直接查事实账本 */
  readonly structuredIntent?: {
    readonly kind: 'SPEC_OR_CERT_OR_TERM'
    readonly subjectType: FactSubjectType
    readonly subjectId: string | null
    readonly attributeKeys?: readonly string[]
  }
  readonly factReader?: FactReader
  readonly topK?: number
}

export interface HybridSearchResult {
  readonly routeUsed: 'FACT_LEDGER_DIRECT' | 'HYBRID_RAG'
  readonly facts: readonly FactRecord[]
  readonly chunks: readonly {
    readonly chunkId: string
    readonly docId: string
    readonly fileName: string
    readonly pageNumber: number
    readonly text: string
    readonly score: number
  }[]
  /** H4-06：供生成结果持久化绑定的引用片段编号列表 */
  readonly citedChunkIds: readonly string[]
}

export interface KnowledgeRetrievalEngine {
  ingestDocument(doc: SourceDocumentInput): readonly KnowledgeChunk[]
  deleteDocument(tenantId: string, docId: string): number
  upsertPlatformKnowledge(entry: PlatformKnowledgeEntry): void
  listPlatformKnowledge(today: string): readonly (PlatformKnowledgeEntry & { readonly isStale: boolean })[]
  search(input: HybridSearchQuery): Promise<HybridSearchResult>
  recordGenerationCitations(input: { tenantId: string; generationId: string; chunkIds: readonly string[] }): void
  getGenerationCitations(tenantId: string, generationId: string): readonly string[]
}
