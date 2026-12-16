// AI 数据处理同意书 v1.3 纯领域模型（服务端与客户端共用 RSC-safe，无 'use client'，零硬编码色值）。

export const AI_CONSENT_CURRENT_VERSION = 'v1.3'
export const AI_CONSENT_PREVIOUS_VERSION = 'v1.2'

export type AiConsentStatus = 'UNSIGNED' | 'UPGRADE_REQUIRED' | 'SIGNED' | 'REVOKED'
export type MemberRoleKind = 'OWNER' | 'ADMIN' | 'MEMBER'
export type MemberConfirmationState = 'CONFIRMED_V13' | 'OUTDATED_V12' | 'PENDING'
export type DiffClauseId = 'zeroRetentionScope' | 'routingBoundary' | 'subprocessorRegistry'
export type DiffChangeKind = 'EXPANDED' | 'TIGHTENED' | 'ADDED'
export type AiFeatureImpactId = 'domesticEndpoints' | 'aiDraftGeneration' | 'smartReplySuggestions' | 'manualStorefront' | 'manualInquiryOps'

export interface AiConsentMemberEntry {
  readonly code: string
  readonly displayName: string
  readonly role: MemberRoleKind
  readonly confirmationState: MemberConfirmationState
  readonly confirmedVersion: string | null
  readonly confirmedAt: string | null
}

export interface AiConsentReceipt {
  readonly receiptCode: string
  readonly version: string
  readonly signedAt: string
  readonly formattedSignedAt: string
  readonly tenantTimeZone: string
  readonly signerDisplayName: string
}

export interface AiConsentDiffClause {
  readonly id: DiffClauseId
  readonly changeKind: DiffChangeKind
}

export interface AiFeatureImpactEntry {
  readonly id: AiFeatureImpactId
  readonly outcome: 'PAUSED_ON_WITHDRAW' | 'UNAFFECTED'
}

export interface AiConsentSnapshot {
  readonly currentVersion: string
  readonly previousVersion: string
  readonly status: AiConsentStatus
  readonly legalTemplateFinalized: boolean
  readonly isOwner: boolean
  readonly tenantTimeZone: string
  readonly signerDisplayName: string
  readonly receipt: AiConsentReceipt | null
  readonly withdrawnAt: string | null
  readonly formattedWithdrawnAt: string | null
  readonly members: readonly AiConsentMemberEntry[]
  readonly diffClauses: readonly AiConsentDiffClause[]
  readonly impactEntries: readonly AiFeatureImpactEntry[]
}

export interface ScrollViewportMetrics {
  readonly scrollTop: number
  readonly clientHeight: number
  readonly scrollHeight: number
}

export interface SignConsentGateInput {
  readonly legalTemplateFinalized: boolean
  readonly scrolledToBottom: boolean
  readonly acknowledged: boolean
  readonly isOwner: boolean
  readonly status: AiConsentStatus
  readonly submitting?: boolean
}

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const DEFAULT_DIFF_CLAUSES: readonly AiConsentDiffClause[] = [
  { id: 'zeroRetentionScope', changeKind: 'EXPANDED' },
  { id: 'routingBoundary', changeKind: 'TIGHTENED' },
  { id: 'subprocessorRegistry', changeKind: 'ADDED' },
]

const DEFAULT_IMPACT_ENTRIES: readonly AiFeatureImpactEntry[] = [
  { id: 'domesticEndpoints', outcome: 'PAUSED_ON_WITHDRAW' },
  { id: 'aiDraftGeneration', outcome: 'PAUSED_ON_WITHDRAW' },
  { id: 'smartReplySuggestions', outcome: 'PAUSED_ON_WITHDRAW' },
  { id: 'manualStorefront', outcome: 'UNAFFECTED' },
  { id: 'manualInquiryOps', outcome: 'UNAFFECTED' },
]

const DEFAULT_MEMBERS: readonly AiConsentMemberEntry[] = [
  {
    code: 'MBR-01',
    displayName: 'Workspace Owner',
    role: 'OWNER',
    confirmationState: 'CONFIRMED_V13',
    confirmedVersion: AI_CONSENT_CURRENT_VERSION,
    confirmedAt: '2026-12-15T08:30:00.000Z',
  },
  {
    code: 'MBR-02',
    displayName: 'Export Sales Lead',
    role: 'ADMIN',
    confirmationState: 'OUTDATED_V12',
    confirmedVersion: AI_CONSENT_PREVIOUS_VERSION,
    confirmedAt: '2026-10-12T09:15:00.000Z',
  },
  {
    code: 'MBR-03',
    displayName: 'Catalog Specialist',
    role: 'MEMBER',
    confirmationState: 'PENDING',
    confirmedVersion: null,
    confirmedAt: null,
  },
]

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return (hash % 1679616).toString(36).toUpperCase().padStart(4, '0')
}

/** 将任意包含原始 36 位 UUID 的标识符或展示文本脱敏为短业务编号，确保 DOM 零原始 UUID 泄漏。 */
export function redactRawUuid(value: string, fallbackPrefix = 'REF'): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) return `${fallbackPrefix}-0000`
  const replaced = trimmed.replace(UUID_GLOBAL_RE, (matched) => `${fallbackPrefix}-${shortDeterministicHash(matched)}`)
  return replaced || `${fallbackPrefix}-0000`
}

/** 判定阅读滚动容器是否真正滚动到底部（未测量 0/0/0 或负数一律返回 false）。 */
export function isScrolledToConsentBottom(metrics: ScrollViewportMetrics, tolerancePx = 24): boolean {
  const { scrollTop, clientHeight, scrollHeight } = metrics
  if (!Number.isFinite(scrollTop) || !Number.isFinite(clientHeight) || !Number.isFinite(scrollHeight)) return false
  if (scrollHeight <= 0 || clientHeight <= 0) return false
  const safeTolerance = Number.isFinite(tolerancePx) && tolerancePx >= 0 ? tolerancePx : 24
  return scrollTop + clientHeight >= scrollHeight - safeTolerance
}

/** 计算同意书正文阅读百分比（0..100）。 */
export function computeConsentScrollPercent(metrics: ScrollViewportMetrics): number {
  const { scrollTop, clientHeight, scrollHeight } = metrics
  if (!Number.isFinite(scrollTop) || !Number.isFinite(clientHeight) || !Number.isFinite(scrollHeight)) return 0
  if (scrollHeight <= 0 || clientHeight <= 0) return 0
  const viewed = Math.max(0, Math.min(scrollHeight, Math.max(0, scrollTop) + clientHeight))
  return Math.max(0, Math.min(100, Math.round((viewed / scrollHeight) * 100)))
}

/**
 * 签署同意书严格门禁：
 * - B-010 未定稿（legalTemplateFinalized === false）时严禁提交；
 * - 未滚动至阅读框底部（scrolledToBottom === false）时严禁提交；
 * - 未显式勾选确认框（acknowledged === false）或非工作区所有者或已处于 SIGNED 态时严禁提交。
 */
export function canSignAiConsent(input: SignConsentGateInput): boolean {
  if (!input.legalTemplateFinalized) return false
  if (!input.scrolledToBottom) return false
  if (!input.acknowledged) return false
  if (!input.isOwner) return false
  if (input.status === 'SIGNED') return false
  if (input.submitting) return false
  return true
}

export function summarizeMemberConfirmations(members: readonly AiConsentMemberEntry[]): {
  readonly confirmedCount: number
  readonly totalCount: number
  readonly percent: number
  readonly isComplete: boolean
} {
  const totalCount = members.length
  if (totalCount === 0) {
    return { confirmedCount: 0, totalCount: 0, percent: 0, isComplete: false }
  }
  const confirmedCount = members.filter((m) => m.confirmationState === 'CONFIRMED_V13').length
  const percent = Math.round((confirmedCount / totalCount) * 100)
  return {
    confirmedCount,
    totalCount,
    percent,
    isComplete: confirmedCount === totalCount,
  }
}

export function formatTimestampInTimeZone(iso: string, timeZone: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return '2026-12-15 17:00'
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      timeZone: timeZone || 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(parsed)
  } catch {
    return parsed.toISOString().slice(0, 16).replace('T', ' ')
  }
}

function sanitizeMemberEntry(raw: Partial<AiConsentMemberEntry>, index: number): AiConsentMemberEntry {
  const role: MemberRoleKind = raw.role === 'OWNER' || raw.role === 'ADMIN' || raw.role === 'MEMBER' ? raw.role : 'MEMBER'
  const confirmationState: MemberConfirmationState =
    raw.confirmationState === 'CONFIRMED_V13' || raw.confirmationState === 'OUTDATED_V12' || raw.confirmationState === 'PENDING'
      ? raw.confirmationState
      : 'PENDING'
  const fallbackCode = `MBR-${String(index + 1).padStart(2, '0')}`
  const code = redactRawUuid(typeof raw.code === 'string' && raw.code.trim() ? raw.code : fallbackCode, 'MBR')
  const displayName = redactRawUuid(typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName : `Member ${index + 1}`, 'MBR')
  return {
    code,
    displayName,
    role,
    confirmationState,
    confirmedVersion: typeof raw.confirmedVersion === 'string' ? redactRawUuid(raw.confirmedVersion, 'VER') : null,
    confirmedAt: typeof raw.confirmedAt === 'string' ? raw.confirmedAt : null,
  }
}

function sanitizeReceipt(raw: unknown, fallbackTimeZone: string, fallbackSigner: string): AiConsentReceipt | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const signedAt = typeof r.signedAt === 'string' && r.signedAt.trim() ? r.signedAt : '2026-12-15T09:00:00.000Z'
  const tenantTimeZone = typeof r.tenantTimeZone === 'string' && r.tenantTimeZone.trim() ? r.tenantTimeZone : fallbackTimeZone
  const signerDisplayName = redactRawUuid(typeof r.signerDisplayName === 'string' && r.signerDisplayName.trim() ? r.signerDisplayName : fallbackSigner, 'USR')
  const receiptCode = redactRawUuid(typeof r.receiptCode === 'string' && r.receiptCode.trim() ? r.receiptCode : 'RCP-20261215-V13', 'RCP')
  const version = typeof r.version === 'string' && r.version.trim() ? redactRawUuid(r.version, 'VER') : AI_CONSENT_CURRENT_VERSION
  const formattedSignedAt =
    typeof r.formattedSignedAt === 'string' && r.formattedSignedAt.trim()
      ? redactRawUuid(r.formattedSignedAt, 'TS')
      : formatTimestampInTimeZone(signedAt, tenantTimeZone, 'en')
  return {
    receiptCode,
    version,
    signedAt,
    formattedSignedAt,
    tenantTimeZone,
    signerDisplayName,
  }
}

export interface DefaultConsentSnapshotOverrides extends Partial<AiConsentSnapshot> {
  readonly rawTenantId?: string
  readonly rawUserId?: string
}

/**
 * 构建默认 AI 数据处理同意书状态快照。
 * 默认严格保持 `legalTemplateFinalized: false`（诚实表达 B-010 法务文本待定稿门禁）。
 */
export function buildDefaultAiConsentSnapshot(overrides: DefaultConsentSnapshotOverrides = {}): AiConsentSnapshot {
  const tenantTimeZone = typeof overrides.tenantTimeZone === 'string' && overrides.tenantTimeZone.trim() ? overrides.tenantTimeZone : 'Asia/Shanghai'
  const signerDisplayName = redactRawUuid(
    typeof overrides.signerDisplayName === 'string' && overrides.signerDisplayName.trim() ? overrides.signerDisplayName : 'Workspace Owner',
    'USR',
  )
  const status: AiConsentStatus =
    overrides.status === 'UNSIGNED' || overrides.status === 'UPGRADE_REQUIRED' || overrides.status === 'SIGNED' || overrides.status === 'REVOKED'
      ? overrides.status
      : 'UPGRADE_REQUIRED'
  const legalTemplateFinalized = Boolean(overrides.legalTemplateFinalized)
  const isOwner = overrides.isOwner !== undefined ? Boolean(overrides.isOwner) : true
  const members = Array.isArray(overrides.members) ? overrides.members.map((m, idx) => sanitizeMemberEntry(m, idx)) : DEFAULT_MEMBERS
  const receipt = overrides.receipt ? sanitizeReceipt(overrides.receipt, tenantTimeZone, signerDisplayName) : null
  const withdrawnAt = typeof overrides.withdrawnAt === 'string' ? overrides.withdrawnAt : null
  const formattedWithdrawnAt =
    typeof overrides.formattedWithdrawnAt === 'string'
      ? redactRawUuid(overrides.formattedWithdrawnAt, 'TS')
      : withdrawnAt
        ? formatTimestampInTimeZone(withdrawnAt, tenantTimeZone, 'en')
        : null

  return {
    currentVersion: AI_CONSENT_CURRENT_VERSION,
    previousVersion: AI_CONSENT_PREVIOUS_VERSION,
    status,
    legalTemplateFinalized,
    isOwner,
    tenantTimeZone,
    signerDisplayName,
    receipt,
    withdrawnAt,
    formattedWithdrawnAt,
    members,
    diffClauses: overrides.diffClauses ?? DEFAULT_DIFF_CLAUSES,
    impactEntries: overrides.impactEntries ?? DEFAULT_IMPACT_ENTRIES,
  }
}

/** 归一化服务端返回的同意书载荷并彻底剥离任何原始 UUID。 */
export function normalizeRemoteAiConsentSnapshot(raw: unknown, fallback?: AiConsentSnapshot): AiConsentSnapshot {
  const base = fallback ?? buildDefaultAiConsentSnapshot()
  if (!raw || typeof raw !== 'object') return base
  const data = raw as Record<string, unknown>

  const tenantTimeZone = typeof data.tenantTimeZone === 'string' && data.tenantTimeZone.trim() ? data.tenantTimeZone : base.tenantTimeZone
  const signerDisplayName = redactRawUuid(
    typeof data.signerDisplayName === 'string' && data.signerDisplayName.trim() ? data.signerDisplayName : base.signerDisplayName,
    'USR',
  )
  const status: AiConsentStatus =
    data.status === 'UNSIGNED' || data.status === 'UPGRADE_REQUIRED' || data.status === 'SIGNED' || data.status === 'REVOKED' ? data.status : base.status
  const legalTemplateFinalized = typeof data.legalTemplateFinalized === 'boolean' ? data.legalTemplateFinalized : base.legalTemplateFinalized
  const isOwner = typeof data.isOwner === 'boolean' ? data.isOwner : base.isOwner
  const members = Array.isArray(data.members)
    ? data.members.map((item, idx) => sanitizeMemberEntry((item ?? {}) as Partial<AiConsentMemberEntry>, idx))
    : base.members
  const receipt = data.receipt !== undefined ? sanitizeReceipt(data.receipt, tenantTimeZone, signerDisplayName) : base.receipt
  const withdrawnAt = typeof data.withdrawnAt === 'string' ? data.withdrawnAt : base.withdrawnAt

  return buildDefaultAiConsentSnapshot({
    ...base,
    status,
    legalTemplateFinalized,
    isOwner,
    tenantTimeZone,
    signerDisplayName,
    members,
    receipt,
    withdrawnAt,
  })
}

export function createSignedConsentSnapshot(
  prev: AiConsentSnapshot,
  input: {
    readonly signedAtIso: string
    readonly locale: 'zh-CN' | 'en'
    readonly remotePayload?: unknown
  },
): AiConsentSnapshot {
  const remoteObj = input.remotePayload && typeof input.remotePayload === 'object' ? (input.remotePayload as Record<string, unknown>) : null
  const rawReceipt = remoteObj?.receipt && typeof remoteObj.receipt === 'object' ? (remoteObj.receipt as Record<string, unknown>) : remoteObj

  const signedAt = typeof rawReceipt?.signedAt === 'string' && rawReceipt.signedAt.trim() ? rawReceipt.signedAt : input.signedAtIso
  const tenantTimeZone = typeof rawReceipt?.tenantTimeZone === 'string' && rawReceipt.tenantTimeZone.trim() ? rawReceipt.tenantTimeZone : prev.tenantTimeZone
  const signerDisplayName = redactRawUuid(
    typeof rawReceipt?.signerDisplayName === 'string' && rawReceipt.signerDisplayName.trim() ? rawReceipt.signerDisplayName : prev.signerDisplayName,
    'USR',
  )
  const receiptCode = redactRawUuid(
    typeof rawReceipt?.receiptCode === 'string' && rawReceipt.receiptCode.trim() ? rawReceipt.receiptCode : `RCP-${shortDeterministicHash(signedAt)}-V13`,
    'RCP',
  )
  const formattedSignedAt = formatTimestampInTimeZone(signedAt, tenantTimeZone, input.locale)

  const updatedMembers = prev.members.map((m) =>
    m.role === 'OWNER'
      ? {
          ...m,
          confirmationState: 'CONFIRMED_V13' as const,
          confirmedVersion: AI_CONSENT_CURRENT_VERSION,
          confirmedAt: signedAt,
        }
      : m,
  )

  return {
    ...prev,
    status: 'SIGNED',
    withdrawnAt: null,
    formattedWithdrawnAt: null,
    members: updatedMembers,
    receipt: {
      receiptCode,
      version: AI_CONSENT_CURRENT_VERSION,
      signedAt,
      formattedSignedAt,
      tenantTimeZone,
      signerDisplayName,
    },
  }
}

export function createWithdrawnConsentSnapshot(
  prev: AiConsentSnapshot,
  input: {
    readonly withdrawnAtIso: string
    readonly locale: 'zh-CN' | 'en'
    readonly remotePayload?: unknown
  },
): AiConsentSnapshot {
  const remoteObj = input.remotePayload && typeof input.remotePayload === 'object' ? (input.remotePayload as Record<string, unknown>) : null
  const withdrawnAt = typeof remoteObj?.withdrawnAt === 'string' && remoteObj.withdrawnAt.trim() ? remoteObj.withdrawnAt : input.withdrawnAtIso
  return {
    ...prev,
    status: 'REVOKED',
    receipt: null,
    withdrawnAt,
    formattedWithdrawnAt: formatTimestampInTimeZone(withdrawnAt, prev.tenantTimeZone, input.locale),
  }
}

export function confirmMemberVersionSnapshot(prev: AiConsentSnapshot, memberCode: string, confirmedAtIso: string): AiConsentSnapshot {
  return {
    ...prev,
    members: prev.members.map((m) =>
      m.code === memberCode
        ? {
            ...m,
            confirmationState: 'CONFIRMED_V13' as const,
            confirmedVersion: AI_CONSENT_CURRENT_VERSION,
            confirmedAt: confirmedAtIso,
          }
        : m,
    ),
  }
}
