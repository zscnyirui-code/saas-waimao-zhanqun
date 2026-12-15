// B2 事实账本 + B3 企业档案 + B4 产品 PIM + B5 素材库 + B7 术语库与翻译记忆领域契约。
// 严格遵循原则一：模型能读，绝不能把事实写成 CONFIRMED；同一主体同一属性仅允许一条活跃 CONFIRMED 事实。

import type { Actor, AuditSink, DataLevel, FactReader, FactRecord, FactRiskLevel, FactSubjectType, FactUsageRecorder, FactValue } from '@platform/core'

export type FactSourceKind = 'MERCHANT_INPUT' | 'FILE_EXTRACTED' | 'LEGACY_SITE_IMPORTED' | 'DERIVED_CONVERSION'

export interface FactEvidenceBinding {
  readonly evidenceFileId: string
  readonly certNumberMatched?: boolean
  readonly holderMatched?: boolean
  readonly modelMatched?: boolean
  readonly expiryMatched?: boolean
  /** B2-09 持证人非本公司时是否提供了工厂关系声明或品牌授权书 */
  readonly thirdPartyHolderAuthorized?: boolean
}

export interface LedgerFactEntry extends FactRecord {
  readonly tenantId: string
  readonly sourceKind: FactSourceKind
  readonly sourceFileId: string | null
  readonly sourceRowOrRegion: string | null
  readonly confirmedByUserId: string | null
  readonly confirmedAtIso: string | null
  readonly supersededByFactId: string | null
  readonly evidence: FactEvidenceBinding | null
}

export interface FactConflictGroup {
  readonly subjectType: FactSubjectType
  readonly subjectId: string | null
  readonly attributeKey: string
  readonly candidates: readonly LedgerFactEntry[]
}

export interface CertificateRecord {
  readonly id: string
  readonly tenantId: string
  readonly factId: string
  readonly certNumber: string
  readonly standard: string
  readonly issuer: string
  readonly applicableModels: readonly string[]
  readonly holderName: string
  readonly isOwnCompanyHolder: boolean
  readonly hasAuthorizationDoc: boolean
  readonly allowedStatementMode: 'DIRECT_CERTIFIED' | 'PRODUCED_BY_CERTIFIED_FACTORY'
  readonly validUntilDate: string
  readonly status: 'ACTIVE' | 'EXPIRED'
}

export interface ExpirySweepResult {
  readonly reminder30DaysCertIds: readonly string[]
  readonly reminder7DaysCertIds: readonly string[]
  readonly expiredFactIds: readonly string[]
  readonly affectedPageIdsToRepublish: readonly string[]
  readonly cancelledSocialPostIds: readonly string[]
}

export interface ProductVariantInput {
  readonly sku: string
  readonly attributes: Readonly<Record<string, FactValue>>
}

export interface ProductCatalogItem {
  readonly id: string
  readonly tenantId: string
  readonly modelCode: string
  readonly categoryCode: string
  readonly status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED'
  readonly variants: readonly ProductVariantInput[]
  readonly primaryAssetId: string | null
}

export interface MediaAssetRecord {
  readonly id: string
  readonly tenantId: string
  readonly sha256: string
  readonly width: number
  readonly height: number
  readonly origin: 'MERCHANT' | 'LICENSED_STOCK' | 'AI'
  readonly hasThirdPartyWatermark: boolean
  readonly dataLevel: DataLevel
  readonly qualityScore: number
  readonly publishable: boolean
}

export interface GlossaryEntry {
  readonly termKey: string
  readonly tenantId: string
  readonly lockedDoNotTranslate: boolean
  readonly translations: Readonly<Record<string, string>>
  readonly sourceFactId: string | null
}

export interface GlossaryCheckResult {
  readonly text: string
  readonly status: 'ok' | 'needs_review'
  readonly rewritten: boolean
  readonly missingTerms: readonly string[]
}

export interface CatalogFactsService {
  readerForTenant(tenantId: string): FactReader
  usageRecorderForTenant(tenantId: string): FactUsageRecorder

  // B2 事实创建、人类确认铁律、高风险/原产地核验、冲突检测、使用追踪与 CSV 导出
  createCandidateFact(input: {
    tenantId: string
    actor: Actor
    subjectType: FactSubjectType
    subjectId: string | null
    attributeKey: string
    value: FactValue
    riskLevel?: FactRiskLevel
    sourceKind: FactSourceKind
    sourceFileId?: string | null
    sourceRowOrRegion?: string | null
    validUntil?: string | null
    evidence?: FactEvidenceBinding | null
  }): Promise<LedgerFactEntry>
  confirmFact(input: {
    tenantId: string
    actor: Actor
    factId: string
    confirmedAtIso: string
    evidence?: FactEvidenceBinding | null
  }): Promise<{ confirmed: LedgerFactEntry; supersededFactId: string | null; affectedConsumers: readonly { type: string; id: string }[] }>
  rejectFact(input: { tenantId: string; actor: Actor; factId: string; reason: string }): Promise<LedgerFactEntry>
  listConflicts(tenantId: string): readonly FactConflictGroup[]
  exportFactsCsv(tenantId: string): string

  // B2-09 / B2-10 证书登记与到期撤下联动
  registerCertificate(input: {
    tenantId: string
    actor: Actor
    certNumber: string
    standard: string
    issuer: string
    applicableModels: readonly string[]
    holderName: string
    tenantLegalName: string
    hasAuthorizationDoc: boolean
    validUntilDate: string
    evidenceFileId: string
  }): Promise<{ certificate: CertificateRecord; fact: LedgerFactEntry }>
  runCertificateExpirySweep(tenantId: string, today: string): Promise<ExpirySweepResult>

  // B4 产品 PIM 与 B5 素材库
  upsertProduct(input: {
    tenantId: string
    productId?: string
    modelCode: string
    categoryCode: string
    variants: readonly ProductVariantInput[]
    primaryAssetId?: string | null
  }): ProductCatalogItem
  registerAsset(input: {
    tenantId: string
    sha256: string
    width: number
    height: number
    origin: 'MERCHANT' | 'LICENSED_STOCK' | 'AI'
    hasThirdPartyWatermark: boolean
    dataLevel?: DataLevel
  }): MediaAssetRecord

  // B7 术语库与翻译记忆
  upsertGlossaryTerm(entry: GlossaryEntry): void
  applyGlossaryLocks(
    tenantId: string,
    targetLocale: string,
    text: string,
  ): {
    readonly protectedText: string
    readonly restore: (translatedText: string) => string
    /** B7-03：恢复占位符并检查原文命中的标准译法；漏用时通过调用方提供的适配器重写一次。 */
    readonly restoreWithOneRewrite: (
      draft: string,
      rewrite: (draft: string, missingTerms: readonly string[]) => Promise<string>,
    ) => Promise<GlossaryCheckResult>
  }
  lookupTranslationMemory(tenantId: string, sourceLocale: string, targetLocale: string, sourceText: string): string | null
  saveTranslationMemory(tenantId: string, sourceLocale: string, targetLocale: string, sourceText: string, translatedText: string): void
}

export interface CatalogFactsDeps {
  readonly audit: AuditSink
}
