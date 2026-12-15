// @platform/catalog-facts 内部多租户状态存储、输入校验、防篡改克隆与审计辅助函数

import crypto from 'node:crypto'
import type { Actor, AuditEntry, AuditSink, FactRecord, FactSubjectType } from '@platform/core'
import { AppError, actorSchema, isoDateSchema } from '@platform/core'
import type {
  CertificateRecord,
  FactEvidenceBinding,
  GlossaryEntry,
  LedgerFactEntry,
  MediaAssetRecord,
  ProductCatalogItem,
  ProductVariantInput,
} from './types.ts'

export type UsageConsumerType = 'PAGE_VERSION' | 'SOCIAL_POST' | 'QUOTE' | 'REPLY'

export interface UsageConsumerRecord {
  readonly type: UsageConsumerType
  readonly id: string
  readonly refs: readonly { readonly factId: string; readonly pointer: string }[]
}

export interface MutableLedgerFact {
  readonly id: string
  readonly tenantId: string
  readonly subjectType: FactSubjectType
  readonly subjectId: string | null
  readonly attributeKey: string
  readonly value: LedgerFactEntry['value']
  status: LedgerFactEntry['status']
  readonly riskLevel: LedgerFactEntry['riskLevel']
  readonly validUntil: string | null
  readonly sourceKind: LedgerFactEntry['sourceKind']
  readonly sourceFileId: string | null
  readonly sourceRowOrRegion: string | null
  confirmedByUserId: string | null
  confirmedAtIso: string | null
  supersededByFactId: string | null
  evidence: FactEvidenceBinding | null
}

export interface MutableCertificate {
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
  readonly allowedStatementMode: CertificateRecord['allowedStatementMode']
  readonly validUntilDate: string
  status: CertificateRecord['status']
}

export interface TenantBucket {
  readonly factsById: Map<string, MutableLedgerFact>
  readonly usagesByConsumer: Map<string, UsageConsumerRecord>
  readonly certificatesById: Map<string, MutableCertificate>
  readonly productsById: Map<string, ProductCatalogItem>
  readonly assetsById: Map<string, MediaAssetRecord>
  readonly assetIdBySha256: Map<string, string>
  readonly glossaryByTerm: Map<string, GlossaryEntry>
  readonly translationMemory: Map<string, string>
}

export interface CatalogFactsStore {
  readonly audit: AuditSink
  readonly tenants: Map<string, TenantBucket>
}

const SERVICE_STORES = new WeakMap<object, CatalogFactsStore>()

export function registerCatalogServiceStore(service: object, store: CatalogFactsStore): void {
  SERVICE_STORES.set(service, store)
}

export function lookupCatalogServiceStore(service: object): CatalogFactsStore | undefined {
  return SERVICE_STORES.get(service)
}

export function createCatalogFactsStore(audit: AuditSink): CatalogFactsStore {
  return {
    audit,
    tenants: new Map<string, TenantBucket>(),
  }
}

export function getOrCreateTenantBucket(store: CatalogFactsStore, tenantId: string): TenantBucket {
  const normalized = requireNonEmptyString(tenantId, 'tenantId')
  let bucket = store.tenants.get(normalized)
  if (!bucket) {
    bucket = {
      factsById: new Map(),
      usagesByConsumer: new Map(),
      certificatesById: new Map(),
      productsById: new Map(),
      assetsById: new Map(),
      assetIdBySha256: new Map(),
      glossaryByTerm: new Map(),
      translationMemory: new Map(),
    }
    store.tenants.set(normalized, bucket)
  }
  return bucket
}

export function newUuid(): string {
  return crypto.randomUUID()
}

export function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${field} must be a non-empty string`)
  }
  return value.trim()
}

export function requireIsoDate(value: unknown, field: string): string {
  const parsed = isoDateSchema.safeParse(value)
  if (!parsed.success) {
    throw new AppError('invalid_input', `${field} must be a real calendar date in YYYY-MM-DD`)
  }
  return parsed.data
}

export function validateActorShape(actor: unknown): Actor {
  const parsed = actorSchema.safeParse(actor)
  if (!parsed.success) {
    throw new AppError('invalid_input', 'invalid actor shape', { issues: parsed.error.issues })
  }
  return parsed.data
}

/** B2-03 人类成员铁律校验：仅带有效用户编号的 USER 主体可执行确认、拒绝或证书登记 */
export function requireHumanUserActor(actor: unknown, action: string): { readonly actor: Actor; readonly userId: string } {
  const validActor = validateActorShape(actor)
  if (validActor.type !== 'USER' || validActor.id === null || validActor.id.trim().length === 0) {
    throw new AppError('forbidden', `${action} requires a human USER actor`)
  }
  return { actor: validActor, userId: validActor.id.trim() }
}

export function cloneEvidence(evidence: FactEvidenceBinding | null | undefined): FactEvidenceBinding | null {
  if (!evidence) return null
  return {
    evidenceFileId: evidence.evidenceFileId,
    ...(evidence.certNumberMatched !== undefined ? { certNumberMatched: evidence.certNumberMatched } : {}),
    ...(evidence.holderMatched !== undefined ? { holderMatched: evidence.holderMatched } : {}),
    ...(evidence.modelMatched !== undefined ? { modelMatched: evidence.modelMatched } : {}),
    ...(evidence.expiryMatched !== undefined ? { expiryMatched: evidence.expiryMatched } : {}),
    ...(evidence.thirdPartyHolderAuthorized !== undefined ? { thirdPartyHolderAuthorized: evidence.thirdPartyHolderAuthorized } : {}),
  }
}

export function cloneFactValue(value: LedgerFactEntry['value']): LedgerFactEntry['value'] {
  if (value.t === 'list') {
    return { t: 'list', items: [...value.items] }
  }
  return { ...value }
}

export function cloneFact(fact: MutableLedgerFact): LedgerFactEntry {
  return {
    id: fact.id,
    tenantId: fact.tenantId,
    subjectType: fact.subjectType,
    subjectId: fact.subjectId,
    attributeKey: fact.attributeKey,
    value: cloneFactValue(fact.value),
    status: fact.status,
    riskLevel: fact.riskLevel,
    validUntil: fact.validUntil,
    sourceKind: fact.sourceKind,
    sourceFileId: fact.sourceFileId,
    sourceRowOrRegion: fact.sourceRowOrRegion,
    confirmedByUserId: fact.confirmedByUserId,
    confirmedAtIso: fact.confirmedAtIso,
    supersededByFactId: fact.supersededByFactId,
    evidence: cloneEvidence(fact.evidence),
  }
}

export function toFactRecord(fact: MutableLedgerFact): FactRecord {
  return {
    id: fact.id,
    subjectType: fact.subjectType,
    subjectId: fact.subjectId,
    attributeKey: fact.attributeKey,
    value: cloneFactValue(fact.value),
    status: fact.status,
    riskLevel: fact.riskLevel,
    validUntil: fact.validUntil,
  }
}

export function cloneCertificate(cert: MutableCertificate): CertificateRecord {
  return {
    id: cert.id,
    tenantId: cert.tenantId,
    factId: cert.factId,
    certNumber: cert.certNumber,
    standard: cert.standard,
    issuer: cert.issuer,
    applicableModels: [...cert.applicableModels],
    holderName: cert.holderName,
    isOwnCompanyHolder: cert.isOwnCompanyHolder,
    hasAuthorizationDoc: cert.hasAuthorizationDoc,
    allowedStatementMode: cert.allowedStatementMode,
    validUntilDate: cert.validUntilDate,
    status: cert.status,
  }
}

export function cloneVariants(variants: readonly ProductVariantInput[]): ProductVariantInput[] {
  return variants.map((variant) => {
    const clonedAttrs: Record<string, LedgerFactEntry['value']> = {}
    for (const [k, v] of Object.entries(variant.attributes)) {
      clonedAttrs[k] = cloneFactValue(v)
    }
    return {
      sku: variant.sku,
      attributes: clonedAttrs,
    }
  })
}

export function cloneProduct(product: ProductCatalogItem): ProductCatalogItem {
  return {
    id: product.id,
    tenantId: product.tenantId,
    modelCode: product.modelCode,
    categoryCode: product.categoryCode,
    status: product.status,
    variants: cloneVariants(product.variants),
    primaryAssetId: product.primaryAssetId,
  }
}

export function cloneAsset(asset: MediaAssetRecord): MediaAssetRecord {
  return { ...asset }
}

export function cloneGlossaryEntry(entry: GlossaryEntry): GlossaryEntry {
  return {
    termKey: entry.termKey,
    tenantId: entry.tenantId,
    lockedDoNotTranslate: entry.lockedDoNotTranslate,
    translations: { ...entry.translations },
    sourceFactId: entry.sourceFactId,
  }
}

export function consumerStorageKey(type: UsageConsumerType, id: string): string {
  return `${type}\0${id}`
}

export function subjectAttributeKey(subjectType: FactSubjectType, subjectId: string | null, attributeKey: string): string {
  const subjectPart = subjectId === null ? 'null' : `id:${subjectId.length}:${subjectId}`
  return `${subjectType}|${subjectPart}|${attributeKey.length}:${attributeKey}`
}

export async function recordAudit(store: CatalogFactsStore, entry: AuditEntry): Promise<void> {
  await store.audit.record(entry)
}
