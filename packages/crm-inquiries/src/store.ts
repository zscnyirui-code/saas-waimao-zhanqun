// A6/D1/D2/D3/D4/D5 领域内部状态存储与通用工具（不对外暴露可变引用）

import { createHash } from 'node:crypto'
import type { AuditEntry, TenantContext } from '@platform/core'
import { AppError } from '@platform/core'
import type {
  AssignmentPolicy,
  ContactRecord,
  CrmInquiriesDeps,
  InquiryFormQuantityContext,
  InquiryIntentTier,
  InquiryRecord,
  InquiryStatus,
  MerchantNotificationReceipt,
} from './types.ts'

export interface MutableInquiry {
  id: string
  tenantId: string
  contactId: string
  status: InquiryStatus
  intentTier: InquiryIntentTier
  intentReasons: string[]
  spamScore: number
  quarantinedAsSpam: boolean
  syntheticProbe: boolean
  assignedToUserId: string | null
  buyerName: string
  buyerEmail: string
  buyerPhone: string | null
  companyName?: string
  shippingAddress?: string
  preferredCallTime?: string
  inferredCompanyDomain: string | null
  buyerCountry: string | null
  message: string
  mergedSubmissionCount: number
  productIds: string[]
  requestedQuantity?: number
  formQuantityContexts?: InquiryFormQuantityContext[]
  sourceSocialPostId: string | null
  utmSource?: string
  landingPath?: string
  createdAtIso: string
  firstRespondedAtIso: string | null
}

export interface MutableContact {
  id: string
  tenantId: string
  email: string
  name: string
  companyDomain: string | null
  inquiryCount: number
}

export interface StoredPolicy {
  mode: AssignmentPolicy['mode']
  salesMemberIds: string[]
  countryMap: Record<string, string>
  roundRobinCursor: number
}

export interface SubmissionSnapshot {
  readonly inquiryId: string
  readonly fallbackInquiry: InquiryRecord
  readonly merchantNotified: boolean
  readonly notificationChannel: 'NONE' | 'EMAIL_FREE' | 'PAID_PUSH'
  readonly notificationReceipt?: MerchantNotificationReceipt
}

export interface CrmInquiriesStore {
  readonly deps: CrmInquiriesDeps
  readonly inquiriesById: Map<string, MutableInquiry>
  readonly lastBuyerActivityMsById: Map<string, number>
  readonly contactsByKey: Map<string, MutableContact>
  readonly policiesByTenant: Map<string, StoredPolicy>
  readonly submissionIdem: Map<string, SubmissionSnapshot>
  readonly ipRateWindowByHash: Map<string, number[]>
  now(): Date
}

export function createCrmInquiriesStore(deps: CrmInquiriesDeps): CrmInquiriesStore {
  return {
    deps,
    inquiriesById: new Map(),
    lastBuyerActivityMsById: new Map(),
    contactsByKey: new Map(),
    policiesByTenant: new Map(),
    submissionIdem: new Map(),
    ipRateWindowByHash: new Map(),
    now: () => (deps.now ? deps.now() : new Date()),
  }
}

const crmServiceStores = new WeakMap<object, CrmInquiriesStore>()

export function registerCrmServiceStore(service: object, store: CrmInquiriesStore): void {
  crmServiceStores.set(service, store)
}

export function getRegisteredCrmServiceStore(service: object): CrmInquiriesStore | undefined {
  return crmServiceStores.get(service)
}

export function cloneInquiry(rec: MutableInquiry | InquiryRecord): InquiryRecord {
  const { formQuantityContexts, ...rest } = rec
  return {
    ...rest,
    intentReasons: [...rec.intentReasons],
    productIds: [...rec.productIds],
    ...(formQuantityContexts && formQuantityContexts.length > 0 ? { formQuantityContexts: formQuantityContexts.map((ctx) => ({ ...ctx })) } : {}),
  }
}

export function cloneContact(rec: MutableContact): ContactRecord {
  return {
    id: rec.id,
    tenantId: rec.tenantId,
    email: rec.email,
    name: rec.name,
    companyDomain: rec.companyDomain,
    inquiryCount: rec.inquiryCount,
  }
}

export function requireNonEmptyString(value: string, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${fieldName} 不能为空`)
  }
  return value.trim()
}

/** D1-09 限流用单向哈希，内存中亦不长期保留买家明文 IP */
export function hashIpForRateLimit(tenantId: string, sourceIp: string): string {
  return createHash('sha256').update(`${tenantId}\0${sourceIp.trim()}`).digest('hex')
}

export async function recordAudit(store: CrmInquiriesStore, entry: AuditEntry): Promise<void> {
  await store.deps.audit.record(entry)
}

export function actorFromContext(ctx: TenantContext): AuditEntry['actor'] {
  return { type: 'USER', id: ctx.userId }
}
