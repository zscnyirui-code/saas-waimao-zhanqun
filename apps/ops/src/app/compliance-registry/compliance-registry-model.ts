// 平台运营台五维合规数据地图、子处理方三十天公告门禁、财务税务核定与条款同意登记册纯领域模型（纯服务端兼容模块，禁止声明客户端指令）：
// 1. 五维合规数据地图（处理用途、合法性依据、数据存放辖区与位置、接收方类别、法定保留期）校验、筛选与登记；
// 2. 子处理方变更提前 30 个日历日硬门禁（不足 30 天拒绝报 subprocessor_notice_window_short 并保留待公告草稿，满 30 天生成公开状态页回执）；
// 3. 税务开票主体配置财务核定硬门禁（未经 FINANCE_OPS 核定前严禁启用报 finance_approval_required，仅 FINANCE_OPS 可执行核定签批）；
// 4. 条款与同意版本对照表（未定稿法务文本诚实标注草案待审定，零伪造生效时间）与三类公开合规联系方式（DPO / 安全响应 / 法务合规）强制独立区分校验；
// 5. 统一审计动作留痕（必填变更原因 >=4 字、actionType: 'COMPLIANCE_CONFIG_CHANGE'、幂等防重、马来西亚时区 Asia/Kuala_Lumpur UTC+8、36 位 UUID 全量脱敏）。

import type zhMessages from './messages.zh-CN.json'

export type ComplianceRegistryMessages = typeof zhMessages

export const COMPLIANCE_REGISTRY_ENDPOINT = '/api/ops/compliance-registry'
export const COMPLIANCE_AUDIT_ACTION_TYPE = 'COMPLIANCE_CONFIG_CHANGE' as const
export const SUBPROCESSOR_MIN_NOTICE_DAYS = 30
export const MIN_CHANGE_REASON_LENGTH = 4
export const MAX_CHANGE_REASON_LENGTH = 2000
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000
export const KUALA_LUMPUR_TIMEZONE = 'Asia/Kuala_Lumpur'
const DAY_MS = 24 * 60 * 60 * 1000

export const JURISDICTION_CODES = ['MY', 'SG', 'EU', 'US', 'GLOBAL'] as const
export type JurisdictionCode = (typeof JURISDICTION_CODES)[number]

export const LAWFUL_BASIS_CODES = ['CONTRACT_PERFORMANCE', 'LEGAL_OBLIGATION', 'LEGITIMATE_INTEREST', 'EXPLICIT_CONSENT'] as const
export type LawfulBasisCode = (typeof LAWFUL_BASIS_CODES)[number]

export const RECIPIENT_CATEGORY_CODES = ['INTERNAL_CORE', 'CLOUD_INFRA_PROCESSOR', 'PAYMENT_SETTLEMENT_PARTNER', 'REGULATORY_BODY'] as const
export type RecipientCategoryCode = (typeof RECIPIENT_CATEGORY_CODES)[number]

export const POLICY_DOCUMENT_TYPES = ['TERMS_OF_SERVICE', 'PRIVACY_POLICY', 'DPA_ADDENDUM', 'CONSENT_PREFERENCES'] as const
export type PolicyDocumentType = (typeof POLICY_DOCUMENT_TYPES)[number]

export const COMPLIANCE_CONTACT_ROLES = ['DPO', 'SECURITY_RESPONSE', 'LEGAL_COMPLIANCE'] as const
export type ComplianceContactRole = (typeof COMPLIANCE_CONTACT_ROLES)[number]

export type ComplianceAuditDomain = 'DATA_MAP' | 'SUBPROCESSOR' | 'TAX_INVOICING' | 'POLICY_VERSION' | 'COMPLIANCE_CONTACT'
export type OpsViewModeState = 'loading' | 'empty' | 'error' | 'forbidden'
export type ComplianceEntityPrefix = 'MAP' | 'SUB' | 'TAX' | 'POL' | 'CNT' | 'AUD' | 'PUB' | 'STF' | 'REF'

export type ComplianceRegistryErrorCode =
  | 'subprocessor_notice_window_short'
  | 'finance_approval_required'
  | 'finance_role_required'
  | 'forbidden_readonly_role'
  | 'reason_too_short'
  | 'reason_too_long'
  | 'missing_required_field'
  | 'invalid_effective_date'
  | 'invalid_contact_email'
  | 'contact_role_email_not_distinct'
  | 'missing_response_note'
  | 'policy_draft_not_finalized'
  | 'duplicate_idempotency_submission'

export interface DataMapActivityItem {
  readonly safeKey: string
  readonly shortRef: string
  readonly activityName: string
  readonly processingPurpose: string
  readonly lawfulBasis: LawfulBasisCode
  readonly storageJurisdiction: JurisdictionCode
  readonly storageLocation: string
  readonly recipientCategory: RecipientCategoryCode
  readonly retentionPeriod: string
  readonly updatedAtUtc8: string
}

export type SubprocessorStatus = 'ACTIVE' | 'NOTICE_HOLD' | 'NOTICE_PUBLISHED'

export interface SubprocessorItem {
  readonly safeKey: string
  readonly shortRef: string
  readonly vendorName: string
  readonly serviceScope: string
  readonly jurisdiction: JurisdictionCode
  readonly plannedEffectiveDate: string
  readonly leadCalendarDays: number
  readonly status: SubprocessorStatus
  readonly publicStatusReceiptRef: string | null
  readonly noticePublishedAtUtc8: string | null
  readonly updatedAtUtc8: string
}

export type TaxConfigStatus = 'DRAFT_PENDING_FINANCE' | 'FINANCE_APPROVED_READY' | 'ACTIVE'

export interface TaxInvoicingItem {
  readonly safeKey: string
  readonly shortRef: string
  readonly jurisdiction: JurisdictionCode
  readonly legalEntityName: string
  readonly taxSchemeLabel: string
  readonly registrationNumber: string
  readonly invoicePrefix: string
  readonly financeApproved: boolean
  readonly financeApprovedByLabel: string | null
  readonly financeApprovedAtUtc8: string | null
  readonly enabled: boolean
  readonly status: TaxConfigStatus
  readonly updatedAtUtc8: string
}

export type PolicyVersionStatus = 'EFFECTIVE' | 'DRAFT_PENDING_LEGAL'

export interface PolicyConsentVersionItem {
  readonly safeKey: string
  readonly shortRef: string
  readonly documentType: PolicyDocumentType
  readonly documentTitle: string
  readonly versionTag: string
  readonly consentScopeSummary: string
  readonly legalFinalized: boolean
  readonly status: PolicyVersionStatus
  readonly effectiveAtUtc8: string | null
  readonly legalDigestRef: string | null
  readonly updatedAtUtc8: string
}

export interface ComplianceContactItem {
  readonly role: ComplianceContactRole
  readonly shortRef: string
  readonly email: string
  readonly responseNote: string
  readonly updatedAtUtc8: string
}

export interface ComplianceAuditEntry {
  readonly auditRef: string
  readonly actionType: typeof COMPLIANCE_AUDIT_ACTION_TYPE
  readonly targetDomain: ComplianceAuditDomain
  readonly targetShortRef: string
  readonly operatorLabel: string
  readonly reason: string
  readonly summary: string
  readonly idempotencyKey: string
  readonly createdAtUtc8: string
}

export interface ComplianceRegistryFilterParams {
  readonly jurisdiction: 'ALL' | JurisdictionCode
  readonly keyword: string
}

export interface ComplianceRegistrySnapshot {
  readonly canWrite: boolean
  readonly dataMapActivities: readonly DataMapActivityItem[]
  readonly subprocessors: readonly SubprocessorItem[]
  readonly taxConfigs: readonly TaxInvoicingItem[]
  readonly policyVersions: readonly PolicyConsentVersionItem[]
  readonly complianceContacts: readonly ComplianceContactItem[]
  readonly auditLog: readonly ComplianceAuditEntry[]
  readonly committedIdempotencyKeys: readonly string[]
}

const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const PREFORMATTED_UTC8_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})? UTC\+8$/
const CONTACT_EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

const JURISDICTION_SET = new Set<string>(JURISDICTION_CODES)
const LAWFUL_BASIS_SET = new Set<string>(LAWFUL_BASIS_CODES)
const RECIPIENT_CATEGORY_SET = new Set<string>(RECIPIENT_CATEGORY_CODES)
const POLICY_DOC_TYPE_SET = new Set<string>(POLICY_DOCUMENT_TYPES)
const CONTACT_ROLE_SET = new Set<string>(COMPLIANCE_CONTACT_ROLES)

const WRITABLE_ROLES = new Set<string>(['PLATFORM_ADMIN', 'OPS_SUPER_ADMIN', 'OPERATIONS', 'OPS_RISK', 'FINANCE_OPS'])

function deterministicHashHex(raw: string): string {
  let h1 = 0x811c9dc5
  for (let i = 0; i < raw.length; i += 1) {
    h1 ^= raw.charCodeAt(i)
    h1 = Math.imul(h1, 0x01000193)
  }
  return ((h1 >>> 0) % 0xfffff).toString(36).toUpperCase().padStart(4, '0').slice(0, 6)
}

export function toShortEntityRef(rawId: string, prefix: ComplianceEntityPrefix): string {
  const cleaned = String(rawId || '0').trim()
  if (/^[A-Z]{3}-[A-Z0-9]{4,8}$/.test(cleaned) && !RAW_UUID_GLOBAL_RE.test(cleaned)) {
    RAW_UUID_GLOBAL_RE.lastIndex = 0
    return cleaned
  }
  RAW_UUID_GLOBAL_RE.lastIndex = 0
  return `${prefix}-${deterministicHashHex(cleaned)}`
}

export function maskRawUuidsInText(input: string, prefix: ComplianceEntityPrefix = 'REF'): string {
  if (!input) return ''
  return input.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, prefix))
}

function toSafeKey(rawId: string, prefix: ComplianceEntityPrefix): string {
  const shortRef = toShortEntityRef(rawId, prefix)
  return shortRef.toLowerCase()
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 统一按马来西亚吉隆坡时区（Asia/Kuala_Lumpur，固定 UTC+8）格式化日期时间 */
export function formatMalaysiaDateTime(isoOrMs: string | number | null | undefined): string {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return '—'
  if (typeof isoOrMs === 'string' && PREFORMATTED_UTC8_RE.test(isoOrMs.trim())) {
    return isoOrMs.trim()
  }
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: KUALA_LUMPUR_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    const parts = formatter.formatToParts(new Date(ms))
    const lookup = Object.fromEntries(parts.map((p) => [p.type, p.value]))
    if (lookup.year && lookup.month && lookup.day && lookup.hour && lookup.minute) {
      const normalizedHour = lookup.hour === '24' ? '00' : lookup.hour
      return `${lookup.year}-${lookup.month}-${lookup.day} ${normalizedHour}:${lookup.minute} UTC+8`
    }
  } catch {
    // 兜底使用固定 +08:00 偏移（马来西亚自 1982 年起恒定 UTC+8 无夏令时）
  }
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())} ${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())} UTC+8`
}

export function parseExplicitComplianceViewState(raw?: string | string[]): OpsViewModeState | null {
  const val = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase()
  if (val === 'loading' || val === 'empty' || val === 'error' || val === 'forbidden') {
    return val
  }
  return null
}

export function classifyHttpFailureStatus(status: number): OpsViewModeState {
  if (status === 401 || status === 403) return 'forbidden'
  return 'error'
}

export function canRoleMutateComplianceRegistry(role: string): boolean {
  const normalized = String(role || '')
    .trim()
    .toUpperCase()
  return WRITABLE_ROLES.has(normalized)
}

export function canRoleApproveFinanceTax(role: string): boolean {
  const normalized = String(role || '')
    .trim()
    .toUpperCase()
  return normalized === 'FINANCE_OPS'
}

export function computeSubprocessorNoticeLeadDays(anchorIsoOrMs: string | number, plannedEffectiveDate: string): number | null {
  const anchorMs = typeof anchorIsoOrMs === 'number' ? anchorIsoOrMs : Date.parse(anchorIsoOrMs)
  if (!Number.isFinite(anchorMs)) return null
  const trimmed = String(plannedEffectiveDate || '').trim()
  const match = ISO_DATE_ONLY_RE.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const effectiveUtcDayMs = Date.UTC(year, month - 1, day)
  const checkDate = new Date(effectiveUtcDayMs)
  if (checkDate.getUTCFullYear() !== year || checkDate.getUTCMonth() !== month - 1 || checkDate.getUTCDate() !== day) {
    return null
  }
  const shiftedAnchor = new Date(anchorMs + KUALA_LUMPUR_OFFSET_MS)
  const anchorUtcDayMs = Date.UTC(shiftedAnchor.getUTCFullYear(), shiftedAnchor.getUTCMonth(), shiftedAnchor.getUTCDate())
  return Math.round((effectiveUtcDayMs - anchorUtcDayMs) / DAY_MS)
}

export function validateChangeReason(
  reason: string,
): { readonly ok: true; readonly sanitizedReason: string } | { readonly ok: false; readonly errorCode: 'reason_too_short' | 'reason_too_long' } {
  const trimmed = maskRawUuidsInText(String(reason || '').trim())
  if (trimmed.length < MIN_CHANGE_REASON_LENGTH) {
    return { ok: false, errorCode: 'reason_too_short' }
  }
  if (trimmed.length > MAX_CHANGE_REASON_LENGTH) {
    return { ok: false, errorCode: 'reason_too_long' }
  }
  return { ok: true, sanitizedReason: trimmed }
}

export function isValidComplianceEmail(email: string): boolean {
  const trimmed = String(email || '').trim()
  return trimmed.length <= 254 && CONTACT_EMAIL_RE.test(trimmed)
}

export function buildComplianceSnapshotUrl(filters: ComplianceRegistryFilterParams): string {
  const params = new URLSearchParams()
  if (filters.jurisdiction && filters.jurisdiction !== 'ALL') {
    params.set('jurisdiction', filters.jurisdiction)
  }
  const trimmedKeyword = filters.keyword.trim()
  if (trimmedKeyword.length > 0) {
    params.set('q', trimmedKeyword)
  }
  const qs = params.toString()
  return qs.length > 0 ? `${COMPLIANCE_REGISTRY_ENDPOINT}?${qs}` : COMPLIANCE_REGISTRY_ENDPOINT
}

export function isComplianceSnapshotEmpty(snapshot: ComplianceRegistrySnapshot): boolean {
  return (
    snapshot.dataMapActivities.length === 0 &&
    snapshot.subprocessors.length === 0 &&
    snapshot.taxConfigs.length === 0 &&
    snapshot.policyVersions.length === 0 &&
    snapshot.complianceContacts.length === 0
  )
}

export function filterComplianceItemsByJurisdictionAndKeyword(
  snapshot: ComplianceRegistrySnapshot,
  filters: ComplianceRegistryFilterParams,
): {
  readonly dataMapActivities: readonly DataMapActivityItem[]
  readonly subprocessors: readonly SubprocessorItem[]
  readonly taxConfigs: readonly TaxInvoicingItem[]
  readonly policyVersions: readonly PolicyConsentVersionItem[]
} {
  const jur = filters.jurisdiction
  const kw = filters.keyword.trim().toLowerCase()
  const matchesKw = (...parts: ReadonlyArray<string | null | undefined>) =>
    kw.length === 0 ||
    parts.some((p) =>
      String(p ?? '')
        .toLowerCase()
        .includes(kw),
    )

  return {
    dataMapActivities: snapshot.dataMapActivities.filter(
      (item) =>
        (jur === 'ALL' || item.storageJurisdiction === jur) &&
        matchesKw(item.shortRef, item.activityName, item.processingPurpose, item.storageLocation, item.retentionPeriod),
    ),
    subprocessors: snapshot.subprocessors.filter(
      (item) => (jur === 'ALL' || item.jurisdiction === jur) && matchesKw(item.shortRef, item.vendorName, item.serviceScope, item.plannedEffectiveDate),
    ),
    taxConfigs: snapshot.taxConfigs.filter(
      (item) =>
        (jur === 'ALL' || item.jurisdiction === jur) &&
        matchesKw(item.shortRef, item.legalEntityName, item.taxSchemeLabel, item.registrationNumber, item.invoicePrefix),
    ),
    policyVersions: snapshot.policyVersions.filter((item) => matchesKw(item.shortRef, item.documentTitle, item.versionTag, item.consentScopeSummary)),
  }
}

function formatIsoDateFromUtc8Ms(ms: number): string {
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
}

export function createDefaultComplianceRegistrySnapshot(options?: { readonly currentRole?: string; readonly nowMs?: number }): ComplianceRegistrySnapshot {
  const nowMs = options?.nowMs ?? Date.parse('2026-12-17T06:30:00.000Z')
  const role = options?.currentRole ?? 'PLATFORM_ADMIN'
  const baseStamp = formatMalaysiaDateTime(nowMs)
  const earlierStamp = formatMalaysiaDateTime(nowMs - 3 * DAY_MS)
  const shortHoldEffectiveDate = formatIsoDateFromUtc8Ms(nowMs + 14 * DAY_MS)
  const activeEffectiveDate = formatIsoDateFromUtc8Ms(nowMs - 60 * DAY_MS)

  return {
    canWrite: canRoleMutateComplianceRegistry(role),
    dataMapActivities: [
      {
        safeKey: 'map-merchant-kyb',
        shortRef: 'MAP-101A',
        activityName: '跨境商户准入与主体资质核验',
        processingPurpose: '核实外贸商户企业注册资质、受益所有人合规性并履行平台准入审查',
        lawfulBasis: 'CONTRACT_PERFORMANCE',
        storageJurisdiction: 'MY',
        storageLocation: 'Malaysia Kuala Lumpur Primary Vault',
        recipientCategory: 'INTERNAL_CORE',
        retentionPeriod: '商户合同终止后 7 年法定留存',
        updatedAtUtc8: baseStamp,
      },
      {
        safeKey: 'map-buyer-inquiry',
        shortRef: 'MAP-204B',
        activityName: '海外买家站点询盘与会话投递',
        processingPurpose: '向对应外贸商户转发海外买家采购询盘并执行反垃圾安全识别',
        lawfulBasis: 'LEGITIMATE_INTEREST',
        storageJurisdiction: 'SG',
        storageLocation: 'Singapore Regional Encrypted Cluster',
        recipientCategory: 'CLOUD_INFRA_PROCESSOR',
        retentionPeriod: '最后一次往来活动起 24 个月到期清理',
        updatedAtUtc8: earlierStamp,
      },
      {
        safeKey: 'map-eu-consent-log',
        shortRef: 'MAP-309C',
        activityName: '欧洲访客隐私偏好与同意凭证归档',
        processingPurpose: '记录站点访客明示同意与撤回凭证以供数据保护监管核查',
        lawfulBasis: 'EXPLICIT_CONSENT',
        storageJurisdiction: 'EU',
        storageLocation: 'Frankfurt Sovereign Compliance Store',
        recipientCategory: 'REGULATORY_BODY',
        retentionPeriod: '同意撤回或会话失效后 36 个月归档备查',
        updatedAtUtc8: earlierStamp,
      },
    ],
    subprocessors: [
      {
        safeKey: 'sub-cloudflare-edge',
        shortRef: 'SUB-410A',
        vendorName: 'Cloudflare Regional Edge Sdn Bhd',
        serviceScope: '全球外贸站点边缘缓存与抗攻击流量清洗',
        jurisdiction: 'MY',
        plannedEffectiveDate: activeEffectiveDate,
        leadCalendarDays: 45,
        status: 'ACTIVE',
        publicStatusReceiptRef: 'PUB-882A',
        noticePublishedAtUtc8: earlierStamp,
        updatedAtUtc8: earlierStamp,
      },
      {
        safeKey: 'sub-mail-hold',
        shortRef: 'SUB-512B',
        vendorName: 'Straits Transactional Relay Pte Ltd',
        serviceScope: '商户账单与安全验证码事务邮件投递',
        jurisdiction: 'SG',
        plannedEffectiveDate: shortHoldEffectiveDate,
        leadCalendarDays: 14,
        status: 'NOTICE_HOLD',
        publicStatusReceiptRef: null,
        noticePublishedAtUtc8: null,
        updatedAtUtc8: baseStamp,
      },
    ],
    taxConfigs: [
      {
        safeKey: 'tax-my-sst',
        shortRef: 'TAX-601M',
        jurisdiction: 'MY',
        legalEntityName: 'Waimao Cloud Malaysia Sdn Bhd',
        taxSchemeLabel: 'Malaysia SST 8%',
        registrationNumber: 'SST-W10-2408-320018',
        invoicePrefix: 'INV-MY-',
        financeApproved: false,
        financeApprovedByLabel: null,
        financeApprovedAtUtc8: null,
        enabled: false,
        status: 'DRAFT_PENDING_FINANCE',
        updatedAtUtc8: baseStamp,
      },
      {
        safeKey: 'tax-sg-gst',
        shortRef: 'TAX-602S',
        jurisdiction: 'SG',
        legalEntityName: 'Waimao Cloud Singapore Pte Ltd',
        taxSchemeLabel: 'Singapore GST 9%',
        registrationNumber: 'GST-202411892K',
        invoicePrefix: 'INV-SG-',
        financeApproved: true,
        financeApprovedByLabel: 'STF-9F10 · FINANCE_OPS',
        financeApprovedAtUtc8: earlierStamp,
        enabled: true,
        status: 'ACTIVE',
        updatedAtUtc8: earlierStamp,
      },
    ],
    policyVersions: [
      {
        safeKey: 'pol-tos-v24',
        shortRef: 'POL-701T',
        documentType: 'TERMS_OF_SERVICE',
        documentTitle: '平台主服务协议与商户行为准则',
        versionTag: 'v2.4',
        consentScopeSummary: '商户开户注册与续费结算必选主合同条款',
        legalFinalized: true,
        status: 'EFFECTIVE',
        effectiveAtUtc8: earlierStamp,
        legalDigestRef: 'DIGEST-TOS-2409',
        updatedAtUtc8: earlierStamp,
      },
      {
        safeKey: 'pol-privacy-v25-draft',
        shortRef: 'POL-702P',
        documentType: 'PRIVACY_POLICY',
        documentTitle: '全球隐私声明与跨境传输保护附录',
        versionTag: 'v2.5-draft',
        consentScopeSummary: '补充东南亚与欧盟标准合同条款受托方披露清单',
        legalFinalized: false,
        status: 'DRAFT_PENDING_LEGAL',
        effectiveAtUtc8: null,
        legalDigestRef: null,
        updatedAtUtc8: baseStamp,
      },
      {
        safeKey: 'pol-dpa-v13-draft',
        shortRef: 'POL-703D',
        documentType: 'DPA_ADDENDUM',
        documentTitle: '商户受托数据处理协议修订稿',
        versionTag: 'v1.3-draft',
        consentScopeSummary: '细化子处理方三十天公告异议权与退订导出衔接流程',
        legalFinalized: false,
        status: 'DRAFT_PENDING_LEGAL',
        effectiveAtUtc8: null,
        legalDigestRef: null,
        updatedAtUtc8: baseStamp,
      },
    ],
    complianceContacts: [
      {
        role: 'DPO',
        shortRef: 'CNT-DPO1',
        email: 'dpo@platform-compliance.example.com',
        responseNote: '受理数据主体查阅、更正、删除与跨境传输问询，工作日 24 小时内签收回执',
        updatedAtUtc8: earlierStamp,
      },
      {
        role: 'SECURITY_RESPONSE',
        shortRef: 'CNT-SEC2',
        email: 'security-cert@platform-compliance.example.com',
        responseNote: '7x24 小时安全事件与漏洞应急响应通道，高危通报 4 小时内人工响应',
        updatedAtUtc8: earlierStamp,
      },
      {
        role: 'LEGAL_COMPLIANCE',
        shortRef: 'CNT-LEG3',
        email: 'legal-notices@platform-compliance.example.com',
        responseNote: '受理司法协查、监管来函与知识产权合规通知，工作日 48 小时内正式核复',
        updatedAtUtc8: earlierStamp,
      },
    ],
    auditLog: [
      {
        auditRef: 'AUD-9001',
        actionType: COMPLIANCE_AUDIT_ACTION_TYPE,
        targetDomain: 'DATA_MAP',
        targetShortRef: 'MAP-101A',
        operatorLabel: 'STF-7A12 · PLATFORM_ADMIN',
        reason: '完成季度五维数据处理活动与保留期例行盘点登记',
        summary: '核定跨境商户准入五维数据地图登记（MY）',
        idempotencyKey: 'seed-audit-init-001',
        createdAtUtc8: earlierStamp,
      },
    ],
    committedIdempotencyKeys: ['seed-audit-init-001'],
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

export function parseComplianceRegistrySnapshotPayload(
  payload: unknown,
  options?: { readonly currentRole?: string; readonly nowMs?: number },
): { readonly ok: true; readonly snapshot: ComplianceRegistrySnapshot } | { readonly ok: false } {
  const root = asRecord(payload)
  if (!root) return { ok: false }

  const nowMs = options?.nowMs ?? Date.now()
  const role = options?.currentRole ?? 'PLATFORM_ADMIN'
  const roleWritable = canRoleMutateComplianceRegistry(role)
  const rawCanWrite = typeof root.canWrite === 'boolean' ? root.canWrite : true

  if (!Array.isArray(root.dataMapActivities) && !Array.isArray(root.subprocessors) && !Array.isArray(root.taxConfigs)) {
    return { ok: false }
  }

  const dataMapActivities: DataMapActivityItem[] = (Array.isArray(root.dataMapActivities) ? root.dataMapActivities : [])
    .map((entry, index): DataMapActivityItem | null => {
      const rec = asRecord(entry)
      if (!rec) return null
      const rawId = String(rec.safeKey ?? rec.id ?? `map-${index}`)
      const shortRef = toShortEntityRef(String(rec.shortRef ?? rec.id ?? rawId), 'MAP')
      const jur = String(rec.storageJurisdiction ?? 'GLOBAL').toUpperCase()
      const basis = String(rec.lawfulBasis ?? 'CONTRACT_PERFORMANCE').toUpperCase()
      const recipient = String(rec.recipientCategory ?? 'INTERNAL_CORE').toUpperCase()
      return {
        safeKey: toSafeKey(rawId, 'MAP'),
        shortRef,
        activityName: maskRawUuidsInText(String(rec.activityName ?? ''), 'MAP'),
        processingPurpose: maskRawUuidsInText(String(rec.processingPurpose ?? ''), 'MAP'),
        lawfulBasis: (LAWFUL_BASIS_SET.has(basis) ? basis : 'CONTRACT_PERFORMANCE') as LawfulBasisCode,
        storageJurisdiction: (JURISDICTION_SET.has(jur) ? jur : 'GLOBAL') as JurisdictionCode,
        storageLocation: maskRawUuidsInText(String(rec.storageLocation ?? ''), 'MAP'),
        recipientCategory: (RECIPIENT_CATEGORY_SET.has(recipient) ? recipient : 'INTERNAL_CORE') as RecipientCategoryCode,
        retentionPeriod: maskRawUuidsInText(String(rec.retentionPeriod ?? ''), 'MAP'),
        updatedAtUtc8: formatMalaysiaDateTime((rec.updatedAtUtc8 ?? rec.updatedAt ?? nowMs) as string | number),
      }
    })
    .filter((item): item is DataMapActivityItem => item !== null && item.activityName.length > 0)

  const subprocessors: SubprocessorItem[] = (Array.isArray(root.subprocessors) ? root.subprocessors : [])
    .map((entry, index): SubprocessorItem | null => {
      const rec = asRecord(entry)
      if (!rec) return null
      const rawId = String(rec.safeKey ?? rec.id ?? `sub-${index}`)
      const shortRef = toShortEntityRef(String(rec.shortRef ?? rec.id ?? rawId), 'SUB')
      const jur = String(rec.jurisdiction ?? 'GLOBAL').toUpperCase()
      const plannedDate = String(rec.plannedEffectiveDate ?? formatIsoDateFromUtc8Ms(nowMs))
      const computedLead =
        typeof rec.leadCalendarDays === 'number' && Number.isFinite(rec.leadCalendarDays)
          ? rec.leadCalendarDays
          : (computeSubprocessorNoticeLeadDays(nowMs, plannedDate) ?? 0)
      const rawStatus = String(rec.status ?? 'NOTICE_HOLD').toUpperCase()
      const status: SubprocessorStatus = rawStatus === 'ACTIVE' || rawStatus === 'NOTICE_PUBLISHED' || rawStatus === 'NOTICE_HOLD' ? rawStatus : 'NOTICE_HOLD'
      const rawReceipt = rec.publicStatusReceiptRef ?? rec.receiptId
      return {
        safeKey: toSafeKey(rawId, 'SUB'),
        shortRef,
        vendorName: maskRawUuidsInText(String(rec.vendorName ?? '').trim(), 'SUB'),
        serviceScope: maskRawUuidsInText(String(rec.serviceScope ?? '').trim(), 'SUB'),
        jurisdiction: (JURISDICTION_SET.has(jur) ? jur : 'GLOBAL') as JurisdictionCode,
        plannedEffectiveDate: plannedDate,
        leadCalendarDays: computedLead,
        status,
        publicStatusReceiptRef: rawReceipt ? toShortEntityRef(String(rawReceipt), 'PUB') : null,
        noticePublishedAtUtc8:
          rec.noticePublishedAtUtc8 || rec.noticePublishedAt
            ? formatMalaysiaDateTime((rec.noticePublishedAtUtc8 ?? rec.noticePublishedAt) as string | number)
            : null,
        updatedAtUtc8: formatMalaysiaDateTime((rec.updatedAtUtc8 ?? rec.updatedAt ?? nowMs) as string | number),
      }
    })
    .filter((item): item is SubprocessorItem => item !== null && item.vendorName.length > 0)

  const taxConfigs: TaxInvoicingItem[] = (Array.isArray(root.taxConfigs) ? root.taxConfigs : [])
    .map((entry, index): TaxInvoicingItem | null => {
      const rec = asRecord(entry)
      if (!rec) return null
      const rawId = String(rec.safeKey ?? rec.id ?? `tax-${index}`)
      const shortRef = toShortEntityRef(String(rec.shortRef ?? rec.id ?? rawId), 'TAX')
      const jur = String(rec.jurisdiction ?? 'MY').toUpperCase()
      const financeApproved = Boolean(rec.financeApproved)
      const enabled = financeApproved ? Boolean(rec.enabled) : false
      const status: TaxConfigStatus = enabled ? 'ACTIVE' : financeApproved ? 'FINANCE_APPROVED_READY' : 'DRAFT_PENDING_FINANCE'
      const rawApprover = rec.financeApprovedByLabel ?? rec.financeApprovedBy
      let approverLabel: string | null = null
      if (financeApproved && rawApprover) {
        const str = String(rawApprover)
        approverLabel = str.includes('·') ? maskRawUuidsInText(str, 'STF') : `${toShortEntityRef(str, 'STF')} · FINANCE_OPS`
      }
      return {
        safeKey: toSafeKey(rawId, 'TAX'),
        shortRef,
        jurisdiction: (JURISDICTION_SET.has(jur) ? jur : 'MY') as JurisdictionCode,
        legalEntityName: maskRawUuidsInText(String(rec.legalEntityName ?? '').trim(), 'TAX'),
        taxSchemeLabel: maskRawUuidsInText(String(rec.taxSchemeLabel ?? '').trim(), 'TAX'),
        registrationNumber: maskRawUuidsInText(String(rec.registrationNumber ?? '').trim(), 'TAX'),
        invoicePrefix: maskRawUuidsInText(String(rec.invoicePrefix ?? '').trim(), 'TAX'),
        financeApproved,
        financeApprovedByLabel: approverLabel,
        financeApprovedAtUtc8:
          financeApproved && (rec.financeApprovedAtUtc8 ?? rec.financeApprovedAt)
            ? formatMalaysiaDateTime((rec.financeApprovedAtUtc8 ?? rec.financeApprovedAt) as string | number)
            : null,
        enabled,
        status,
        updatedAtUtc8: formatMalaysiaDateTime((rec.updatedAtUtc8 ?? rec.updatedAt ?? nowMs) as string | number),
      }
    })
    .filter((item): item is TaxInvoicingItem => item !== null && item.legalEntityName.length > 0)

  const policyVersions: PolicyConsentVersionItem[] = (Array.isArray(root.policyVersions) ? root.policyVersions : [])
    .map((entry, index): PolicyConsentVersionItem | null => {
      const rec = asRecord(entry)
      if (!rec) return null
      const rawId = String(rec.safeKey ?? rec.id ?? `pol-${index}`)
      const shortRef = toShortEntityRef(String(rec.shortRef ?? rec.id ?? rawId), 'POL')
      const docType = String(rec.documentType ?? 'PRIVACY_POLICY').toUpperCase()
      const finalized = Boolean(rec.legalFinalized) && Boolean(String(rec.legalDigestRef ?? 'DIGEST').trim())
      return {
        safeKey: toSafeKey(rawId, 'POL'),
        shortRef,
        documentType: (POLICY_DOC_TYPE_SET.has(docType) ? docType : 'PRIVACY_POLICY') as PolicyDocumentType,
        documentTitle: maskRawUuidsInText(String(rec.documentTitle ?? '').trim(), 'POL'),
        versionTag: maskRawUuidsInText(String(rec.versionTag ?? '').trim(), 'POL'),
        consentScopeSummary: maskRawUuidsInText(String(rec.consentScopeSummary ?? '').trim(), 'POL'),
        legalFinalized: finalized,
        status: finalized ? 'EFFECTIVE' : 'DRAFT_PENDING_LEGAL',
        effectiveAtUtc8: finalized ? formatMalaysiaDateTime((rec.effectiveAtUtc8 ?? rec.effectiveAt ?? nowMs) as string | number) : null,
        legalDigestRef: finalized ? maskRawUuidsInText(String(rec.legalDigestRef ?? shortRef), 'POL') : null,
        updatedAtUtc8: formatMalaysiaDateTime((rec.updatedAtUtc8 ?? rec.updatedAt ?? nowMs) as string | number),
      }
    })
    .filter((item): item is PolicyConsentVersionItem => item !== null && item.documentTitle.length > 0)

  const complianceContacts: ComplianceContactItem[] = (Array.isArray(root.complianceContacts) ? root.complianceContacts : [])
    .map((entry): ComplianceContactItem | null => {
      const rec = asRecord(entry)
      if (!rec) return null
      const rawRole = String(rec.role ?? '').toUpperCase()
      if (!CONTACT_ROLE_SET.has(rawRole)) return null
      const roleKey = rawRole as ComplianceContactRole
      return {
        role: roleKey,
        shortRef: toShortEntityRef(String(rec.shortRef ?? `contact-${roleKey}`), 'CNT'),
        email: String(rec.email ?? '').trim(),
        responseNote: maskRawUuidsInText(String(rec.responseNote ?? '').trim(), 'CNT'),
        updatedAtUtc8: formatMalaysiaDateTime((rec.updatedAtUtc8 ?? rec.updatedAt ?? nowMs) as string | number),
      }
    })
    .filter((item): item is ComplianceContactItem => item !== null)

  const auditLog: ComplianceAuditEntry[] = (Array.isArray(root.auditLog) ? root.auditLog : [])
    .map((entry, index): ComplianceAuditEntry | null => {
      const rec = asRecord(entry)
      if (!rec) return null
      const rawId = String(rec.auditRef ?? rec.id ?? `aud-${index}`)
      const auditRef = toShortEntityRef(rawId, 'AUD')
      const rawDomain = String(rec.targetDomain ?? 'DATA_MAP').toUpperCase()
      const domain: ComplianceAuditDomain =
        rawDomain === 'DATA_MAP' ||
        rawDomain === 'SUBPROCESSOR' ||
        rawDomain === 'TAX_INVOICING' ||
        rawDomain === 'POLICY_VERSION' ||
        rawDomain === 'COMPLIANCE_CONTACT'
          ? rawDomain
          : 'DATA_MAP'
      const domainPrefix: ComplianceEntityPrefix =
        domain === 'DATA_MAP' ? 'MAP' : domain === 'SUBPROCESSOR' ? 'SUB' : domain === 'TAX_INVOICING' ? 'TAX' : domain === 'POLICY_VERSION' ? 'POL' : 'CNT'
      const targetShortRef = toShortEntityRef(String(rec.targetShortRef ?? rec.targetId ?? domain), domainPrefix)
      const operatorLabel = rec.operatorLabel
        ? maskRawUuidsInText(String(rec.operatorLabel), 'STF')
        : `${toShortEntityRef(String(rec.operatorId ?? 'staff'), 'STF')} · ${String(rec.operatorRole ?? 'OPERATIONS')}`
      return {
        auditRef,
        actionType: COMPLIANCE_AUDIT_ACTION_TYPE,
        targetDomain: domain,
        targetShortRef,
        operatorLabel,
        reason: maskRawUuidsInText(String(rec.reason ?? ''), domainPrefix),
        summary: maskRawUuidsInText(String(rec.summary ?? ''), domainPrefix),
        idempotencyKey: String(rec.idempotencyKey ?? `parsed-idem-${index}`),
        createdAtUtc8: formatMalaysiaDateTime((rec.createdAtUtc8 ?? rec.createdAt ?? nowMs) as string | number),
      }
    })
    .filter((item): item is ComplianceAuditEntry => item !== null)

  return {
    ok: true,
    snapshot: {
      canWrite: roleWritable && rawCanWrite,
      dataMapActivities,
      subprocessors,
      taxConfigs,
      policyVersions,
      complianceContacts,
      auditLog,
      committedIdempotencyKeys: auditLog.map((a) => a.idempotencyKey),
    },
  }
}

function buildAuditEntry(params: {
  readonly targetDomain: ComplianceAuditDomain
  readonly targetShortRef: string
  readonly operatorStaffId: string
  readonly operatorRole: string
  readonly sanitizedReason: string
  readonly summary: string
  readonly idempotencyKey: string
  readonly nowMs: number
  readonly existingCount: number
}): ComplianceAuditEntry {
  const auditRef = toShortEntityRef(`${params.idempotencyKey}-${params.existingCount + 1}`, 'AUD')
  const operatorLabel = `${toShortEntityRef(params.operatorStaffId, 'STF')} · ${params.operatorRole.trim().toUpperCase()}`
  return {
    auditRef,
    actionType: COMPLIANCE_AUDIT_ACTION_TYPE,
    targetDomain: params.targetDomain,
    targetShortRef: params.targetShortRef,
    operatorLabel,
    reason: params.sanitizedReason,
    summary: maskRawUuidsInText(params.summary),
    idempotencyKey: params.idempotencyKey,
    createdAtUtc8: formatMalaysiaDateTime(params.nowMs),
  }
}

function checkCommonMutationPreconditions(
  snapshot: ComplianceRegistrySnapshot,
  operatorRole: string,
  reason: string,
  idempotencyKey: string,
): { readonly ok: true; readonly sanitizedReason: string } | { readonly ok: false; readonly errorCode: ComplianceRegistryErrorCode } {
  if (!snapshot.canWrite || !canRoleMutateComplianceRegistry(operatorRole)) {
    return { ok: false, errorCode: 'forbidden_readonly_role' }
  }
  const key = idempotencyKey.trim()
  if (key.length > 0 && snapshot.committedIdempotencyKeys.includes(key)) {
    return { ok: false, errorCode: 'duplicate_idempotency_submission' }
  }
  const reasonCheck = validateChangeReason(reason)
  if (!reasonCheck.ok) {
    return reasonCheck
  }
  return { ok: true, sanitizedReason: reasonCheck.sanitizedReason }
}

export function upsertDataMapActivity(
  snapshot: ComplianceRegistrySnapshot,
  input: {
    readonly targetSafeKey?: string
    readonly activityName: string
    readonly processingPurpose: string
    readonly lawfulBasis: LawfulBasisCode
    readonly storageJurisdiction: JurisdictionCode
    readonly storageLocation: string
    readonly recipientCategory: RecipientCategoryCode
    readonly retentionPeriod: string
    readonly reason: string
    readonly operatorStaffId: string
    readonly operatorRole: string
    readonly idempotencyKey: string
    readonly nowMs: number
  },
):
  | { readonly ok: true; readonly snapshot: ComplianceRegistrySnapshot; readonly auditEntry: ComplianceAuditEntry }
  | { readonly ok: false; readonly errorCode: ComplianceRegistryErrorCode } {
  const pre = checkCommonMutationPreconditions(snapshot, input.operatorRole, input.reason, input.idempotencyKey)
  if (!pre.ok) return pre

  const activityName = maskRawUuidsInText(input.activityName.trim(), 'MAP')
  const processingPurpose = maskRawUuidsInText(input.processingPurpose.trim(), 'MAP')
  const storageLocation = maskRawUuidsInText(input.storageLocation.trim(), 'MAP')
  const retentionPeriod = maskRawUuidsInText(input.retentionPeriod.trim(), 'MAP')

  if (!activityName || !processingPurpose || !storageLocation || !retentionPeriod) {
    return { ok: false, errorCode: 'missing_required_field' }
  }

  const stamp = formatMalaysiaDateTime(input.nowMs)
  const existing = input.targetSafeKey ? snapshot.dataMapActivities.find((a) => a.safeKey === input.targetSafeKey) : undefined
  const shortRef = existing?.shortRef ?? toShortEntityRef(`map-${activityName}-${snapshot.dataMapActivities.length + 1}`, 'MAP')
  const safeKey = existing?.safeKey ?? toSafeKey(shortRef, 'MAP')

  const nextItem: DataMapActivityItem = {
    safeKey,
    shortRef,
    activityName,
    processingPurpose,
    lawfulBasis: input.lawfulBasis,
    storageJurisdiction: input.storageJurisdiction,
    storageLocation,
    recipientCategory: input.recipientCategory,
    retentionPeriod,
    updatedAtUtc8: stamp,
  }

  const nextActivities = existing
    ? snapshot.dataMapActivities.map((item) => (item.safeKey === existing.safeKey ? nextItem : item))
    : [...snapshot.dataMapActivities, nextItem]

  const auditEntry = buildAuditEntry({
    targetDomain: 'DATA_MAP',
    targetShortRef: shortRef,
    operatorStaffId: input.operatorStaffId,
    operatorRole: input.operatorRole,
    sanitizedReason: pre.sanitizedReason,
    summary: `${existing ? '修订' : '新增'}五维数据地图：${activityName} (${input.storageJurisdiction})`,
    idempotencyKey: input.idempotencyKey,
    nowMs: input.nowMs,
    existingCount: snapshot.auditLog.length,
  })

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      dataMapActivities: nextActivities,
      auditLog: [auditEntry, ...snapshot.auditLog],
      committedIdempotencyKeys: [...snapshot.committedIdempotencyKeys, input.idempotencyKey],
    },
  }
}

export function retainSubprocessorHoldDraft(
  snapshot: ComplianceRegistrySnapshot,
  input: {
    readonly targetSafeKey?: string
    readonly vendorName: string
    readonly serviceScope: string
    readonly jurisdiction: JurisdictionCode
    readonly plannedEffectiveDate: string
    readonly leadCalendarDays: number
    readonly nowMs: number
  },
): ComplianceRegistrySnapshot {
  const vendorName = maskRawUuidsInText(input.vendorName.trim(), 'SUB')
  const serviceScope = maskRawUuidsInText(input.serviceScope.trim(), 'SUB')
  if (!vendorName || !serviceScope) return snapshot

  const existing =
    (input.targetSafeKey ? snapshot.subprocessors.find((s) => s.safeKey === input.targetSafeKey) : undefined) ??
    snapshot.subprocessors.find((s) => s.vendorName.toLowerCase() === vendorName.toLowerCase() && s.status === 'NOTICE_HOLD')
  const shortRef = existing?.shortRef ?? toShortEntityRef(`sub-hold-${vendorName}-${snapshot.subprocessors.length + 1}`, 'SUB')
  const safeKey = existing?.safeKey ?? toSafeKey(shortRef, 'SUB')

  const draftItem: SubprocessorItem = {
    safeKey,
    shortRef,
    vendorName,
    serviceScope,
    jurisdiction: input.jurisdiction,
    plannedEffectiveDate: input.plannedEffectiveDate.trim(),
    leadCalendarDays: input.leadCalendarDays,
    status: 'NOTICE_HOLD',
    publicStatusReceiptRef: null,
    noticePublishedAtUtc8: null,
    updatedAtUtc8: formatMalaysiaDateTime(input.nowMs),
  }

  const nextSubprocessors = existing
    ? snapshot.subprocessors.map((item) => (item.safeKey === existing.safeKey ? draftItem : item))
    : [draftItem, ...snapshot.subprocessors]

  return {
    ...snapshot,
    subprocessors: nextSubprocessors,
  }
}

export function submitSubprocessorNoticeOrDraft(
  snapshot: ComplianceRegistrySnapshot,
  input: {
    readonly targetSafeKey?: string
    readonly vendorName: string
    readonly serviceScope: string
    readonly jurisdiction: JurisdictionCode
    readonly plannedEffectiveDate: string
    readonly intent: 'SAVE_DRAFT' | 'PUBLISH_NOTICE'
    readonly reason: string
    readonly operatorStaffId: string
    readonly operatorRole: string
    readonly idempotencyKey: string
    readonly nowMs: number
  },
):
  | { readonly ok: true; readonly snapshot: ComplianceRegistrySnapshot; readonly auditEntry: ComplianceAuditEntry; readonly item: SubprocessorItem }
  | {
      readonly ok: false
      readonly errorCode: ComplianceRegistryErrorCode
      readonly leadCalendarDays?: number
      readonly preservedDraftSnapshot: ComplianceRegistrySnapshot
    } {
  if (!snapshot.canWrite || !canRoleMutateComplianceRegistry(input.operatorRole)) {
    return { ok: false, errorCode: 'forbidden_readonly_role', preservedDraftSnapshot: snapshot }
  }

  const vendorName = maskRawUuidsInText(input.vendorName.trim(), 'SUB')
  const serviceScope = maskRawUuidsInText(input.serviceScope.trim(), 'SUB')
  if (!vendorName || !serviceScope) {
    return { ok: false, errorCode: 'missing_required_field', preservedDraftSnapshot: snapshot }
  }

  const leadDays = computeSubprocessorNoticeLeadDays(input.nowMs, input.plannedEffectiveDate)
  if (leadDays === null) {
    return { ok: false, errorCode: 'invalid_effective_date', preservedDraftSnapshot: snapshot }
  }

  if (input.intent === 'PUBLISH_NOTICE' && leadDays < SUBPROCESSOR_MIN_NOTICE_DAYS) {
    const preserved = retainSubprocessorHoldDraft(snapshot, {
      targetSafeKey: input.targetSafeKey,
      vendorName,
      serviceScope,
      jurisdiction: input.jurisdiction,
      plannedEffectiveDate: input.plannedEffectiveDate,
      leadCalendarDays: leadDays,
      nowMs: input.nowMs,
    })
    return {
      ok: false,
      errorCode: 'subprocessor_notice_window_short',
      leadCalendarDays: leadDays,
      preservedDraftSnapshot: preserved,
    }
  }

  const pre = checkCommonMutationPreconditions(snapshot, input.operatorRole, input.reason, input.idempotencyKey)
  if (!pre.ok) {
    return { ok: false, errorCode: pre.errorCode, preservedDraftSnapshot: snapshot }
  }

  const stamp = formatMalaysiaDateTime(input.nowMs)
  const existing =
    (input.targetSafeKey ? snapshot.subprocessors.find((s) => s.safeKey === input.targetSafeKey) : undefined) ??
    snapshot.subprocessors.find((s) => s.vendorName.toLowerCase() === vendorName.toLowerCase() && s.status === 'NOTICE_HOLD')
  const shortRef = existing?.shortRef ?? toShortEntityRef(`sub-${vendorName}-${snapshot.subprocessors.length + 1}`, 'SUB')
  const safeKey = existing?.safeKey ?? toSafeKey(shortRef, 'SUB')

  const isPublishing = input.intent === 'PUBLISH_NOTICE'
  const receiptRef = isPublishing ? toShortEntityRef(`pub-${shortRef}-${input.plannedEffectiveDate}`, 'PUB') : null

  const nextItem: SubprocessorItem = {
    safeKey,
    shortRef,
    vendorName,
    serviceScope,
    jurisdiction: input.jurisdiction,
    plannedEffectiveDate: input.plannedEffectiveDate.trim(),
    leadCalendarDays: leadDays,
    status: isPublishing ? 'NOTICE_PUBLISHED' : 'NOTICE_HOLD',
    publicStatusReceiptRef: receiptRef,
    noticePublishedAtUtc8: isPublishing ? stamp : null,
    updatedAtUtc8: stamp,
  }

  const nextSubprocessors = existing
    ? snapshot.subprocessors.map((item) => (item.safeKey === existing.safeKey ? nextItem : item))
    : [nextItem, ...snapshot.subprocessors]

  const auditEntry = buildAuditEntry({
    targetDomain: 'SUBPROCESSOR',
    targetShortRef: shortRef,
    operatorStaffId: input.operatorStaffId,
    operatorRole: input.operatorRole,
    sanitizedReason: pre.sanitizedReason,
    summary: isPublishing ? `发布子处理方三十天公告并同步公开状态页：${vendorName} (${receiptRef})` : `保存子处理方变更草稿：${vendorName}`,
    idempotencyKey: input.idempotencyKey,
    nowMs: input.nowMs,
    existingCount: snapshot.auditLog.length,
  })

  return {
    ok: true,
    item: nextItem,
    auditEntry,
    snapshot: {
      ...snapshot,
      subprocessors: nextSubprocessors,
      auditLog: [auditEntry, ...snapshot.auditLog],
      committedIdempotencyKeys: [...snapshot.committedIdempotencyKeys, input.idempotencyKey],
    },
  }
}

export function upsertTaxInvoicingDraft(
  snapshot: ComplianceRegistrySnapshot,
  input: {
    readonly targetSafeKey?: string
    readonly jurisdiction: JurisdictionCode
    readonly legalEntityName: string
    readonly taxSchemeLabel: string
    readonly registrationNumber: string
    readonly invoicePrefix: string
    readonly reason: string
    readonly operatorStaffId: string
    readonly operatorRole: string
    readonly idempotencyKey: string
    readonly nowMs: number
  },
):
  | { readonly ok: true; readonly snapshot: ComplianceRegistrySnapshot; readonly auditEntry: ComplianceAuditEntry; readonly item: TaxInvoicingItem }
  | { readonly ok: false; readonly errorCode: ComplianceRegistryErrorCode } {
  const pre = checkCommonMutationPreconditions(snapshot, input.operatorRole, input.reason, input.idempotencyKey)
  if (!pre.ok) return pre

  const legalEntityName = maskRawUuidsInText(input.legalEntityName.trim(), 'TAX')
  const taxSchemeLabel = maskRawUuidsInText(input.taxSchemeLabel.trim(), 'TAX')
  const registrationNumber = maskRawUuidsInText(input.registrationNumber.trim(), 'TAX')
  const invoicePrefix = maskRawUuidsInText(input.invoicePrefix.trim(), 'TAX')

  if (!legalEntityName || !taxSchemeLabel || !registrationNumber || !invoicePrefix) {
    return { ok: false, errorCode: 'missing_required_field' }
  }

  const stamp = formatMalaysiaDateTime(input.nowMs)
  const existing = input.targetSafeKey ? snapshot.taxConfigs.find((t) => t.safeKey === input.targetSafeKey) : undefined
  const shortRef = existing?.shortRef ?? toShortEntityRef(`tax-${input.jurisdiction}-${legalEntityName}`, 'TAX')
  const safeKey = existing?.safeKey ?? toSafeKey(shortRef, 'TAX')

  const nextItem: TaxInvoicingItem = {
    safeKey,
    shortRef,
    jurisdiction: input.jurisdiction,
    legalEntityName,
    taxSchemeLabel,
    registrationNumber,
    invoicePrefix,
    financeApproved: false,
    financeApprovedByLabel: null,
    financeApprovedAtUtc8: null,
    enabled: false,
    status: 'DRAFT_PENDING_FINANCE',
    updatedAtUtc8: stamp,
  }

  const nextTaxConfigs = existing
    ? snapshot.taxConfigs.map((item) => (item.safeKey === existing.safeKey ? nextItem : item))
    : [...snapshot.taxConfigs, nextItem]

  const auditEntry = buildAuditEntry({
    targetDomain: 'TAX_INVOICING',
    targetShortRef: shortRef,
    operatorStaffId: input.operatorStaffId,
    operatorRole: input.operatorRole,
    sanitizedReason: pre.sanitizedReason,
    summary: `登记税务开票主体草稿（待财务核定）：${legalEntityName} (${input.jurisdiction})`,
    idempotencyKey: input.idempotencyKey,
    nowMs: input.nowMs,
    existingCount: snapshot.auditLog.length,
  })

  return {
    ok: true,
    item: nextItem,
    auditEntry,
    snapshot: {
      ...snapshot,
      taxConfigs: nextTaxConfigs,
      auditLog: [auditEntry, ...snapshot.auditLog],
      committedIdempotencyKeys: [...snapshot.committedIdempotencyKeys, input.idempotencyKey],
    },
  }
}

export function approveTaxConfigByFinance(
  snapshot: ComplianceRegistrySnapshot,
  input: {
    readonly targetSafeKey: string
    readonly reason: string
    readonly operatorStaffId: string
    readonly operatorRole: string
    readonly idempotencyKey: string
    readonly nowMs: number
  },
):
  | { readonly ok: true; readonly snapshot: ComplianceRegistrySnapshot; readonly auditEntry: ComplianceAuditEntry }
  | { readonly ok: false; readonly errorCode: ComplianceRegistryErrorCode } {
  if (!canRoleApproveFinanceTax(input.operatorRole)) {
    return { ok: false, errorCode: 'finance_role_required' }
  }
  const pre = checkCommonMutationPreconditions(snapshot, input.operatorRole, input.reason, input.idempotencyKey)
  if (!pre.ok) return pre

  const target = snapshot.taxConfigs.find((t) => t.safeKey === input.targetSafeKey)
  if (!target) return { ok: false, errorCode: 'missing_required_field' }

  const stamp = formatMalaysiaDateTime(input.nowMs)
  const approverLabel = `${toShortEntityRef(input.operatorStaffId, 'STF')} · FINANCE_OPS`
  const updatedItem: TaxInvoicingItem = {
    ...target,
    financeApproved: true,
    financeApprovedByLabel: approverLabel,
    financeApprovedAtUtc8: stamp,
    status: target.enabled ? 'ACTIVE' : 'FINANCE_APPROVED_READY',
    updatedAtUtc8: stamp,
  }

  const auditEntry = buildAuditEntry({
    targetDomain: 'TAX_INVOICING',
    targetShortRef: target.shortRef,
    operatorStaffId: input.operatorStaffId,
    operatorRole: input.operatorRole,
    sanitizedReason: pre.sanitizedReason,
    summary: `财务运营核定通过税务配置：${target.legalEntityName} (${target.jurisdiction})`,
    idempotencyKey: input.idempotencyKey,
    nowMs: input.nowMs,
    existingCount: snapshot.auditLog.length,
  })

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      taxConfigs: snapshot.taxConfigs.map((t) => (t.safeKey === target.safeKey ? updatedItem : t)),
      auditLog: [auditEntry, ...snapshot.auditLog],
      committedIdempotencyKeys: [...snapshot.committedIdempotencyKeys, input.idempotencyKey],
    },
  }
}

export function enableTaxInvoicingConfig(
  snapshot: ComplianceRegistrySnapshot,
  input: {
    readonly targetSafeKey: string
    readonly reason: string
    readonly operatorStaffId: string
    readonly operatorRole: string
    readonly idempotencyKey: string
    readonly nowMs: number
  },
):
  | { readonly ok: true; readonly snapshot: ComplianceRegistrySnapshot; readonly auditEntry: ComplianceAuditEntry }
  | { readonly ok: false; readonly errorCode: ComplianceRegistryErrorCode } {
  if (!snapshot.canWrite || !canRoleMutateComplianceRegistry(input.operatorRole)) {
    return { ok: false, errorCode: 'forbidden_readonly_role' }
  }
  const target = snapshot.taxConfigs.find((t) => t.safeKey === input.targetSafeKey)
  if (!target) return { ok: false, errorCode: 'missing_required_field' }

  // 硬性验收门禁：未经 FINANCE_OPS 核定（financeApproved: true）前，严禁启用税务配置
  if (!target.financeApproved) {
    return { ok: false, errorCode: 'finance_approval_required' }
  }

  const pre = checkCommonMutationPreconditions(snapshot, input.operatorRole, input.reason, input.idempotencyKey)
  if (!pre.ok) return pre

  const stamp = formatMalaysiaDateTime(input.nowMs)
  const nextEnabled = !target.enabled
  const updatedItem: TaxInvoicingItem = {
    ...target,
    enabled: nextEnabled,
    status: nextEnabled ? 'ACTIVE' : 'FINANCE_APPROVED_READY',
    updatedAtUtc8: stamp,
  }

  const auditEntry = buildAuditEntry({
    targetDomain: 'TAX_INVOICING',
    targetShortRef: target.shortRef,
    operatorStaffId: input.operatorStaffId,
    operatorRole: input.operatorRole,
    sanitizedReason: pre.sanitizedReason,
    summary: `${nextEnabled ? '启用' : '停用'}已核定税务配置：${target.legalEntityName} (${target.jurisdiction})`,
    idempotencyKey: input.idempotencyKey,
    nowMs: input.nowMs,
    existingCount: snapshot.auditLog.length,
  })

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      taxConfigs: snapshot.taxConfigs.map((t) => (t.safeKey === target.safeKey ? updatedItem : t)),
      auditLog: [auditEntry, ...snapshot.auditLog],
      committedIdempotencyKeys: [...snapshot.committedIdempotencyKeys, input.idempotencyKey],
    },
  }
}

export function upsertPolicyConsentVersion(
  snapshot: ComplianceRegistrySnapshot,
  input: {
    readonly targetSafeKey?: string
    readonly documentType: PolicyDocumentType
    readonly documentTitle: string
    readonly versionTag: string
    readonly consentScopeSummary: string
    readonly legalFinalized: boolean
    readonly legalDigestRef?: string
    readonly reason: string
    readonly operatorStaffId: string
    readonly operatorRole: string
    readonly idempotencyKey: string
    readonly nowMs: number
  },
):
  | { readonly ok: true; readonly snapshot: ComplianceRegistrySnapshot; readonly auditEntry: ComplianceAuditEntry }
  | { readonly ok: false; readonly errorCode: ComplianceRegistryErrorCode } {
  const pre = checkCommonMutationPreconditions(snapshot, input.operatorRole, input.reason, input.idempotencyKey)
  if (!pre.ok) return pre

  const documentTitle = maskRawUuidsInText(input.documentTitle.trim(), 'POL')
  const versionTag = maskRawUuidsInText(input.versionTag.trim(), 'POL')
  const consentScopeSummary = maskRawUuidsInText(input.consentScopeSummary.trim(), 'POL')

  if (!documentTitle || !versionTag || !consentScopeSummary) {
    return { ok: false, errorCode: 'missing_required_field' }
  }

  const digestTrimmed = maskRawUuidsInText(String(input.legalDigestRef ?? '').trim(), 'POL')
  if (input.legalFinalized && digestTrimmed.length === 0) {
    return { ok: false, errorCode: 'policy_draft_not_finalized' }
  }

  const stamp = formatMalaysiaDateTime(input.nowMs)
  const existing = input.targetSafeKey ? snapshot.policyVersions.find((p) => p.safeKey === input.targetSafeKey) : undefined
  const shortRef = existing?.shortRef ?? toShortEntityRef(`pol-${input.documentType}-${versionTag}`, 'POL')
  const safeKey = existing?.safeKey ?? toSafeKey(shortRef, 'POL')

  const nextItem: PolicyConsentVersionItem = {
    safeKey,
    shortRef,
    documentType: input.documentType,
    documentTitle,
    versionTag,
    consentScopeSummary,
    legalFinalized: input.legalFinalized,
    status: input.legalFinalized ? 'EFFECTIVE' : 'DRAFT_PENDING_LEGAL',
    effectiveAtUtc8: input.legalFinalized ? stamp : null,
    legalDigestRef: input.legalFinalized ? digestTrimmed : null,
    updatedAtUtc8: stamp,
  }

  const nextPolicies = existing ? snapshot.policyVersions.map((p) => (p.safeKey === existing.safeKey ? nextItem : p)) : [...snapshot.policyVersions, nextItem]

  const auditEntry = buildAuditEntry({
    targetDomain: 'POLICY_VERSION',
    targetShortRef: shortRef,
    operatorStaffId: input.operatorStaffId,
    operatorRole: input.operatorRole,
    sanitizedReason: pre.sanitizedReason,
    summary: `登记条款与同意版本（${input.legalFinalized ? '正式生效' : '草案待审定'}）：${documentTitle} ${versionTag}`,
    idempotencyKey: input.idempotencyKey,
    nowMs: input.nowMs,
    existingCount: snapshot.auditLog.length,
  })

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      policyVersions: nextPolicies,
      auditLog: [auditEntry, ...snapshot.auditLog],
      committedIdempotencyKeys: [...snapshot.committedIdempotencyKeys, input.idempotencyKey],
    },
  }
}

export function validateComplianceContactDraft(
  contacts: readonly ComplianceContactItem[],
  role: ComplianceContactRole,
  email: string,
  responseNote: string,
): { readonly ok: true } | { readonly ok: false; readonly errorCode: ComplianceRegistryErrorCode; readonly field: 'email' | 'responseNote' } {
  const normalizedEmail = email.trim().toLowerCase()
  if (!isValidComplianceEmail(normalizedEmail)) {
    return { ok: false, errorCode: 'invalid_contact_email', field: 'email' }
  }
  const conflictOtherRole = contacts.find((c) => c.role !== role && c.email.trim().toLowerCase() === normalizedEmail)
  if (conflictOtherRole) {
    return { ok: false, errorCode: 'contact_role_email_not_distinct', field: 'email' }
  }
  if (responseNote.trim().length < 4) {
    return { ok: false, errorCode: 'missing_response_note', field: 'responseNote' }
  }
  return { ok: true }
}

export function updateComplianceContactByRole(
  snapshot: ComplianceRegistrySnapshot,
  input: {
    readonly role: ComplianceContactRole
    readonly email: string
    readonly responseNote: string
    readonly reason: string
    readonly operatorStaffId: string
    readonly operatorRole: string
    readonly idempotencyKey: string
    readonly nowMs: number
  },
):
  | { readonly ok: true; readonly snapshot: ComplianceRegistrySnapshot; readonly auditEntry: ComplianceAuditEntry }
  | { readonly ok: false; readonly errorCode: ComplianceRegistryErrorCode } {
  const pre = checkCommonMutationPreconditions(snapshot, input.operatorRole, input.reason, input.idempotencyKey)
  if (!pre.ok) return pre

  const check = validateComplianceContactDraft(snapshot.complianceContacts, input.role, input.email, input.responseNote)
  if (!check.ok) return { ok: false, errorCode: check.errorCode }

  const stamp = formatMalaysiaDateTime(input.nowMs)
  const existing = snapshot.complianceContacts.find((c) => c.role === input.role)
  const shortRef = existing?.shortRef ?? toShortEntityRef(`cnt-${input.role}`, 'CNT')
  const updatedContact: ComplianceContactItem = {
    role: input.role,
    shortRef,
    email: input.email.trim(),
    responseNote: maskRawUuidsInText(input.responseNote.trim(), 'CNT'),
    updatedAtUtc8: stamp,
  }

  const nextContacts = existing
    ? snapshot.complianceContacts.map((c) => (c.role === input.role ? updatedContact : c))
    : [...snapshot.complianceContacts, updatedContact]

  const auditEntry = buildAuditEntry({
    targetDomain: 'COMPLIANCE_CONTACT',
    targetShortRef: shortRef,
    operatorStaffId: input.operatorStaffId,
    operatorRole: input.operatorRole,
    sanitizedReason: pre.sanitizedReason,
    summary: `更新公开合规联系方式（${input.role}）：${updatedContact.email}`,
    idempotencyKey: input.idempotencyKey,
    nowMs: input.nowMs,
    existingCount: snapshot.auditLog.length,
  })

  return {
    ok: true,
    auditEntry,
    snapshot: {
      ...snapshot,
      complianceContacts: nextContacts,
      auditLog: [auditEntry, ...snapshot.auditLog],
      committedIdempotencyKeys: [...snapshot.committedIdempotencyKeys, input.idempotencyKey],
    },
  }
}
