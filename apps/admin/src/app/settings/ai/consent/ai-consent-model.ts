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
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):?(\d{2}))$/i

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return (hash % 1679616).toString(36).toUpperCase().padStart(4, '0')
}

/** 校验服务端返回的签署或撤回时间是否为真实日历范围内的有效 ISO-8601 时间戳。 */
export function isValidConsentTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  const match = ISO_TIMESTAMP_RE.exec(trimmed)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])

  if (month < 1 || month > 12) return false
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day < 1 || day > maxDay) return false
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false

  if (match[7] && match[7].toUpperCase() !== 'Z') {
    const offsetHour = Number(match[9])
    const offsetMinute = Number(match[10])
    if (offsetHour < 0 || offsetHour > 23 || offsetMinute < 0 || offsetMinute > 59) return false
  }

  return Number.isFinite(Date.parse(trimmed))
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
  if (!isValidConsentTimestamp(iso)) return ''
  const parsed = new Date(iso.trim())
  if (Number.isNaN(parsed.getTime())) return ''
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

function sanitizeReceipt(
  raw: unknown,
  fallbackTimeZone: string,
  fallbackSigner: string,
  expectedVersion = AI_CONSENT_CURRENT_VERSION,
): AiConsentReceipt | null {
  if (!isPlainRecord(raw)) return null

  const rawCode = typeof raw.receiptCode === 'string' ? raw.receiptCode.trim() : ''
  const rawVersion = typeof raw.version === 'string' ? raw.version.trim() : ''
  if (!rawCode || !rawVersion || rawVersion !== expectedVersion) return null
  if (!isValidConsentTimestamp(raw.signedAt)) return null

  const signedAt = raw.signedAt.trim()
  const tenantTimeZone = typeof raw.tenantTimeZone === 'string' && raw.tenantTimeZone.trim() ? raw.tenantTimeZone.trim() : fallbackTimeZone
  const signerDisplayName = redactRawUuid(
    typeof raw.signerDisplayName === 'string' && raw.signerDisplayName.trim() ? raw.signerDisplayName : fallbackSigner,
    'USR',
  )
  const receiptCode = redactRawUuid(rawCode, 'RCP')
  const version = redactRawUuid(rawVersion, 'VER')
  const formattedSignedAt =
    typeof raw.formattedSignedAt === 'string' && raw.formattedSignedAt.trim()
      ? redactRawUuid(raw.formattedSignedAt, 'TS')
      : formatTimestampInTimeZone(signedAt, tenantTimeZone, 'en')
  if (!formattedSignedAt) return null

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
 * 默认严格保持 `legalTemplateFinalized: false`（诚实表达 B-010 法务文本待定稿门禁），且绝不伪造缺省签署回执或撤回时间。
 */
export function buildDefaultAiConsentSnapshot(overrides: DefaultConsentSnapshotOverrides = {}): AiConsentSnapshot {
  const tenantTimeZone = typeof overrides.tenantTimeZone === 'string' && overrides.tenantTimeZone.trim() ? overrides.tenantTimeZone.trim() : 'Asia/Shanghai'
  const signerDisplayName = redactRawUuid(
    typeof overrides.signerDisplayName === 'string' && overrides.signerDisplayName.trim() ? overrides.signerDisplayName : 'Workspace Owner',
    'USR',
  )
  const requestedStatus: AiConsentStatus =
    overrides.status === 'UNSIGNED' || overrides.status === 'UPGRADE_REQUIRED' || overrides.status === 'SIGNED' || overrides.status === 'REVOKED'
      ? overrides.status
      : 'UPGRADE_REQUIRED'
  const legalTemplateFinalized = Boolean(overrides.legalTemplateFinalized)
  const isOwner = overrides.isOwner !== undefined ? Boolean(overrides.isOwner) : true
  const members = Array.isArray(overrides.members) ? overrides.members.map((m, idx) => sanitizeMemberEntry(m, idx)) : DEFAULT_MEMBERS
  const receipt = overrides.receipt ? sanitizeReceipt(overrides.receipt, tenantTimeZone, signerDisplayName) : null
  const withdrawnAt = typeof overrides.withdrawnAt === 'string' && isValidConsentTimestamp(overrides.withdrawnAt) ? overrides.withdrawnAt.trim() : null
  const formattedWithdrawnAt =
    withdrawnAt !== null
      ? typeof overrides.formattedWithdrawnAt === 'string' && overrides.formattedWithdrawnAt.trim()
        ? redactRawUuid(overrides.formattedWithdrawnAt, 'TS')
        : formatTimestampInTimeZone(withdrawnAt, tenantTimeZone, 'en')
      : null

  const status: AiConsentStatus =
    requestedStatus === 'SIGNED' && receipt === null
      ? 'UPGRADE_REQUIRED'
      : requestedStatus === 'REVOKED' && withdrawnAt === null
        ? 'UPGRADE_REQUIRED'
        : requestedStatus

  return {
    currentVersion: AI_CONSENT_CURRENT_VERSION,
    previousVersion: AI_CONSENT_PREVIOUS_VERSION,
    status,
    legalTemplateFinalized,
    isOwner,
    tenantTimeZone,
    signerDisplayName,
    receipt: status === 'SIGNED' ? receipt : null,
    withdrawnAt: status === 'REVOKED' ? withdrawnAt : null,
    formattedWithdrawnAt: status === 'REVOKED' ? formattedWithdrawnAt : null,
    members,
    diffClauses: overrides.diffClauses ?? DEFAULT_DIFF_CLAUSES,
    impactEntries: overrides.impactEntries ?? DEFAULT_IMPACT_ENTRIES,
  }
}

/** 归一化服务端返回的同意书载荷并彻底剥离任何原始 UUID；确认数据缺失时保留原状态，不伪造替代回执或时间。 */
export function normalizeRemoteAiConsentSnapshot(raw: unknown, fallback?: AiConsentSnapshot): AiConsentSnapshot {
  const base = fallback ?? buildDefaultAiConsentSnapshot()
  if (!isPlainRecord(raw)) return base

  const tenantTimeZone = typeof raw.tenantTimeZone === 'string' && raw.tenantTimeZone.trim() ? raw.tenantTimeZone.trim() : base.tenantTimeZone
  const signerDisplayName = redactRawUuid(
    typeof raw.signerDisplayName === 'string' && raw.signerDisplayName.trim() ? raw.signerDisplayName : base.signerDisplayName,
    'USR',
  )
  const legalTemplateFinalized = typeof raw.legalTemplateFinalized === 'boolean' ? raw.legalTemplateFinalized : base.legalTemplateFinalized
  const isOwner = typeof raw.isOwner === 'boolean' ? raw.isOwner : base.isOwner
  const members = Array.isArray(raw.members)
    ? raw.members.map((item, idx) => sanitizeMemberEntry((item ?? {}) as Partial<AiConsentMemberEntry>, idx))
    : base.members

  const candidateReceipt = raw.receipt !== undefined ? sanitizeReceipt(raw.receipt, tenantTimeZone, signerDisplayName, base.currentVersion) : base.receipt
  const candidateWithdrawnAt = raw.withdrawnAt !== undefined ? (isValidConsentTimestamp(raw.withdrawnAt) ? raw.withdrawnAt.trim() : null) : base.withdrawnAt
  const candidateFormattedWithdrawnAt =
    typeof raw.formattedWithdrawnAt === 'string' && raw.formattedWithdrawnAt.trim() ? redactRawUuid(raw.formattedWithdrawnAt, 'TS') : undefined

  let status: AiConsentStatus = base.status
  let receipt: AiConsentReceipt | null = base.receipt
  let withdrawnAt: string | null = base.withdrawnAt

  if (raw.status === 'SIGNED') {
    if (candidateReceipt !== null) {
      status = 'SIGNED'
      receipt = candidateReceipt
      withdrawnAt = null
    }
  } else if (raw.status === 'REVOKED') {
    if (candidateWithdrawnAt !== null) {
      status = 'REVOKED'
      receipt = null
      withdrawnAt = candidateWithdrawnAt
    }
  } else if (raw.status === 'UNSIGNED' || raw.status === 'UPGRADE_REQUIRED') {
    status = raw.status
    receipt = null
    withdrawnAt = null
  }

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
    formattedWithdrawnAt: status === 'REVOKED' ? (candidateFormattedWithdrawnAt ?? base.formattedWithdrawnAt ?? undefined) : null,
  })
}

/**
 * 仅当签署端点返回符合契约的权威确认载荷（当前版本、非空服务端回执编号与有效签署时间）时生成新快照；
 * 任一字段缺失或非法一律返回 `null`，绝不在客户端伪造回执编号或时间戳。
 */
export function applyAuthoritativeSignedConsent(
  prev: AiConsentSnapshot,
  input: {
    readonly locale: 'zh-CN' | 'en'
    readonly remotePayload: unknown
  },
): AiConsentSnapshot | null {
  if (!isPlainRecord(input.remotePayload)) return null
  const remoteObj = input.remotePayload

  if ('status' in remoteObj && remoteObj.status !== undefined && remoteObj.status !== 'SIGNED') {
    return null
  }
  if (
    'version' in remoteObj &&
    remoteObj.version !== undefined &&
    (typeof remoteObj.version !== 'string' || remoteObj.version.trim() !== prev.currentVersion)
  ) {
    return null
  }

  const rawReceipt = 'receipt' in remoteObj ? remoteObj.receipt : remoteObj
  const validatedReceipt = sanitizeReceipt(rawReceipt, prev.tenantTimeZone, prev.signerDisplayName, prev.currentVersion)
  if (!validatedReceipt) return null

  const formattedSignedAt = formatTimestampInTimeZone(validatedReceipt.signedAt, validatedReceipt.tenantTimeZone, input.locale)
  if (!formattedSignedAt) return null

  const updatedMembers = prev.members.map((m) =>
    m.role === 'OWNER'
      ? {
          ...m,
          confirmationState: 'CONFIRMED_V13' as const,
          confirmedVersion: prev.currentVersion,
          confirmedAt: validatedReceipt.signedAt,
        }
      : m,
  )

  return {
    ...prev,
    status: 'SIGNED',
    tenantTimeZone: validatedReceipt.tenantTimeZone,
    withdrawnAt: null,
    formattedWithdrawnAt: null,
    members: updatedMembers,
    receipt: {
      ...validatedReceipt,
      formattedSignedAt,
    },
  }
}

/**
 * 仅当撤回端点返回显式 `status === 'REVOKED'` 与有效撤回时间时切换为 `REVOKED`；
 * 确认数据缺失或非法时一律返回 `null`，绝不伪造客户端撤回时间或误标为已撤回。
 */
export function applyAuthoritativeWithdrawnConsent(
  prev: AiConsentSnapshot,
  input: {
    readonly locale: 'zh-CN' | 'en'
    readonly remotePayload: unknown
  },
): AiConsentSnapshot | null {
  if (!isPlainRecord(input.remotePayload)) return null
  const remoteObj = input.remotePayload

  if (remoteObj.status !== 'REVOKED' || !isValidConsentTimestamp(remoteObj.withdrawnAt)) {
    return null
  }

  const withdrawnAt = remoteObj.withdrawnAt.trim()
  const tenantTimeZone = typeof remoteObj.tenantTimeZone === 'string' && remoteObj.tenantTimeZone.trim() ? remoteObj.tenantTimeZone.trim() : prev.tenantTimeZone
  const formattedWithdrawnAt = formatTimestampInTimeZone(withdrawnAt, tenantTimeZone, input.locale)
  if (!formattedWithdrawnAt) return null

  return {
    ...prev,
    status: 'REVOKED',
    tenantTimeZone,
    receipt: null,
    withdrawnAt,
    formattedWithdrawnAt,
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
