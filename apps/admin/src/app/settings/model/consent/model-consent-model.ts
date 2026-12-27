// 纯同构境内数据处理同意书领域模型（RSC-safe：严禁声明客户端指令或引入 Node 专属模块）。
// 负责同意书状态机（未签 / 已签生效 / 版本升级待重签 / 已撤回）、语义版本升级硬门禁判定、
// 租户时区时间戳确定性格式化、七类关联智能任务受影响推导以及 36 位 UUID 全量脱敏。

import type { EnabledAdminLocale } from '@platform/i18n'

export const MODEL_CONSENT_API_ENDPOINTS = {
  consent: '/api/model-consent',
  withdraw: '/api/model-consent/withdraw',
  modelRoutingOverviewHref: '/settings/model',
  settingsHomeHref: '/settings',
} as const

export const CONSENT_TASK_KEYS = ['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check'] as const
export type ConsentTaskKey = (typeof CONSENT_TASK_KEYS)[number]

export const CONSENT_DATA_SCOPES = ['INTERNAL', 'PERSONAL'] as const
export type ConsentDataScope = (typeof CONSENT_DATA_SCOPES)[number]

export type ConsentActorRole = 'owner' | 'admin' | 'member' | 'viewer'
export type ModelConsentLifecycleState = 'unsigned' | 'signed' | 'upgrade_required' | 'revoked'
export type ConsentShortRefPrefix = 'CNS' | 'ORG' | 'ACT' | 'REF'

export const DEFAULT_REQUIRED_CONSENT_VERSION = '1.3'
export const DEFAULT_COVERED_DOMESTIC_PROVIDERS = ['deepseek', 'dashscope'] as const

export interface ConsentWorkspaceAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly scopeKey: string
}

export interface ConsentActorAccess {
  readonly actorRole: ConsentActorRole
  readonly isOwner: boolean
  readonly isReadOnlyMember: boolean
  readonly canSign: boolean
  readonly canWithdraw: boolean
}

export interface NormalizedAffectedTaskItem {
  readonly taskKey: ConsentTaskKey
  readonly dataScope: ConsentDataScope
  readonly domesticProvider: string
  readonly domesticEndpointCode: string
  readonly domesticOptionAvailable: boolean
}

export interface NormalizedModelConsentSnapshot {
  readonly consentShortRef: string | null
  readonly state: ModelConsentLifecycleState
  readonly requiredVersion: string
  readonly signedVersion: string | null
  readonly upgradeRequired: boolean
  readonly documentDraftPending: boolean
  readonly tenantTimeZone: string
  readonly dataScopes: readonly ConsentDataScope[]
  readonly coveredProviders: readonly string[]
  readonly signerDisplay: string | null
  readonly signedAtIso: string | null
  readonly revokedByDisplay: string | null
  readonly revokedAtIso: string | null
  readonly documentClauses: readonly string[]
  readonly versionChangeSummary: readonly string[]
  readonly affectedTasks: readonly NormalizedAffectedTaskItem[]
  readonly access: ConsentActorAccess
}

export type ModelConsentHttpResolution =
  | { readonly kind: 'ready'; readonly snapshot: NormalizedModelConsentSnapshot }
  | { readonly kind: 'unconnected'; readonly httpStatus: number }
  | { readonly kind: 'error'; readonly httpStatus: number }

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const VERSION_CLEAN_RE = /^[vV]?\d+(?:\.\d+){0,3}(?:-[A-Za-z0-9._-]+)?$/

interface CanonicalTaskMetadata {
  readonly taskKey: ConsentTaskKey
  readonly dataScope: ConsentDataScope
  readonly domesticProvider: string
  readonly domesticEndpointCode: string
}

const CANONICAL_AFFECTED_TASKS: readonly CanonicalTaskMetadata[] = [
  { taskKey: 'site', dataScope: 'INTERNAL', domesticProvider: 'deepseek', domesticEndpointCode: 'DeepSeek-V3-Enterprise (CN)' },
  { taskKey: 'assistant', dataScope: 'INTERNAL', domesticProvider: 'deepseek', domesticEndpointCode: 'DeepSeek-V3-Enterprise (CN)' },
  { taskKey: 'reply', dataScope: 'PERSONAL', domesticProvider: 'deepseek', domesticEndpointCode: 'DeepSeek-V3-Enterprise (CN)' },
  { taskKey: 'chat', dataScope: 'PERSONAL', domesticProvider: 'deepseek', domesticEndpointCode: 'DeepSeek-V3-Enterprise (CN)' },
  { taskKey: 'image', dataScope: 'INTERNAL', domesticProvider: 'dashscope', domesticEndpointCode: 'Wanx-Commercial-Visual (CN)' },
  { taskKey: 'video', dataScope: 'INTERNAL', domesticProvider: 'dashscope', domesticEndpointCode: 'Wanx-Motion-Clip (CN)' },
  { taskKey: 'check', dataScope: 'INTERNAL', domesticProvider: 'deepseek', domesticEndpointCode: 'DeepSeek-V3-Enterprise (CN)' },
]

const CANONICAL_TASK_MAP: ReadonlyMap<ConsentTaskKey, CanonicalTaskMetadata> = new Map(CANONICAL_AFFECTED_TASKS.map((item) => [item.taskKey, item]))

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHex8(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return UUID_SINGLE_RE.test(value)
}

export function toShortConsentRef(rawId: string, prefix: ConsentShortRefPrefix = 'CNS'): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return `${prefix}-00000000`
  const exactUuid = trimmed.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  if (exactUuid) {
    const head = trimmed.slice(0, 4).toUpperCase()
    const tail = trimmed.slice(-4).toUpperCase()
    return `${prefix}-${head}${tail}`
  }
  const cleaned = trimmed.replace(UUID_GLOBAL_RE, (m) => fnv1aHex8(m))
  const alphaNum = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (alphaNum.length >= 6 && alphaNum.length <= 12) {
    return `${prefix}-${alphaNum}`
  }
  return `${prefix}-${fnv1aHex8(trimmed)}`
}

export function redactRawUuids(value: string, prefix: ConsentShortRefPrefix = 'REF'): string {
  if (!value) return ''
  return value.replace(UUID_GLOBAL_RE, (matched) => toShortConsentRef(matched, prefix))
}

export function buildConsentAccountSummary(input: {
  readonly rawTenantId: string
  readonly rawUserId: string
  readonly locale?: string
}): ConsentWorkspaceAccountSummary {
  const workspaceShortRef = toShortConsentRef(input.rawTenantId, 'ORG')
  const accountShortRef = toShortConsentRef(input.rawUserId, 'ACT')
  const safeLocale = input.locale === 'en' ? 'en' : 'zh-CN'
  return {
    workspaceShortRef,
    accountShortRef,
    scopeKey: `${workspaceShortRef}:${accountShortRef}:${safeLocale}`,
  }
}

export function normalizeVersionTag(raw: unknown, fallback = DEFAULT_REQUIRED_CONSENT_VERSION): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed || !VERSION_CLEAN_RE.test(trimmed)) return fallback
  return trimmed
}

function parseVersionSegments(version: string): readonly number[] {
  const stripped = version.trim().replace(/^[vV]/, '')
  const corePart = stripped.split('-')[0] ?? ''
  return corePart.split('.').map((seg) => {
    const num = Number.parseInt(seg, 10)
    return Number.isFinite(num) && num >= 0 ? num : 0
  })
}

/**
 * 比较两个同意书版本号（忽略前导 `v`/`V`，按点分数字段逐位比较，如 `1.3` > `1.2` 返回 `1`，`v1.3` === `1.3` 返回 `0`）。
 */
export function compareConsentVersions(a: string, b: string): -1 | 0 | 1 {
  const segA = parseVersionSegments(a)
  const segB = parseVersionSegments(b)
  const maxLen = Math.max(segA.length, segB.length)
  for (let i = 0; i < maxLen; i++) {
    const numA = segA[i] ?? 0
    const numB = segB[i] ?? 0
    if (numA > numB) return 1
    if (numA < numB) return -1
  }
  const suffixA = (a.trim().replace(/^[vV]/, '').split('-')[1] ?? '').toLowerCase()
  const suffixB = (b.trim().replace(/^[vV]/, '').split('-')[1] ?? '').toLowerCase()
  if (suffixA === suffixB) return 0
  return suffixA > suffixB ? 1 : -1
}

export function resolveValidTimeZone(rawTimeZone: unknown): string {
  if (typeof rawTimeZone !== 'string' || !rawTimeZone.trim()) return 'UTC'
  const candidate = rawTimeZone.trim()
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0))
    return candidate
  } catch {
    return 'UTC'
  }
}

function sanitizeIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const parsed = Date.parse(raw.trim())
  if (!Number.isFinite(parsed)) return null
  return new Date(parsed).toISOString()
}

/**
 * 将 ISO UTC 时间戳按工作区租户时区精确格式化为 `YYYY-MM-DD HH:mm:ss (<IANA TimeZone>)`，
 * 使用 `formatToParts` + `hourCycle: 'h23'` 确保跨运行时的时间数值一致性。
 */
export function formatTimestampInTenantTimeZone(isoTimestamp: string | null | undefined, tenantTimeZone: string, locale: EnabledAdminLocale): string | null {
  const cleanIso = sanitizeIsoTimestamp(isoTimestamp)
  if (!cleanIso) return null
  const validTz = resolveValidTimeZone(tenantTimeZone)
  const date = new Date(cleanIso)
  const formatter = new Intl.DateTimeFormat(locale === 'en' ? 'en-CA' : 'zh-CN', {
    timeZone: validTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = formatter.formatToParts(date)
  const lookup = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '00'
  const yyyy = lookup('year')
  const mm = lookup('month').padStart(2, '0')
  const dd = lookup('day').padStart(2, '0')
  const hh = lookup('hour').padStart(2, '0')
  const min = lookup('minute').padStart(2, '0')
  const ss = lookup('second').padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss} (${validTz})`
}

function resolveActorRole(record: Record<string, unknown>): ConsentActorRole {
  const rawRole =
    typeof record.actorRole === 'string' ? record.actorRole.trim().toLowerCase() : typeof record.role === 'string' ? record.role.trim().toLowerCase() : ''
  if (rawRole === 'owner') return 'owner'
  if (rawRole === 'admin') return 'admin'
  if (rawRole === 'member') return 'member'
  if (rawRole === 'viewer') return 'viewer'
  if (record.isOwner === true) return 'owner'
  return 'member'
}

function sanitizeDisplayPerson(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return redactRawUuids(trimmed, 'ACT').slice(0, 120)
}

function sanitizeTextArray(raw: unknown, maxItems = 12): readonly string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push(redactRawUuids(item.trim(), 'REF').slice(0, 320))
      if (out.length >= maxItems) break
    }
  }
  return out
}

function normalizeDataScopes(raw: unknown): readonly ConsentDataScope[] {
  if (!Array.isArray(raw)) return CONSENT_DATA_SCOPES
  const scopes: ConsentDataScope[] = []
  for (const item of raw) {
    const upper = typeof item === 'string' ? item.trim().toUpperCase() : ''
    if ((upper === 'INTERNAL' || upper === 'PERSONAL') && !scopes.includes(upper)) {
      scopes.push(upper)
    }
  }
  return scopes.length > 0 ? scopes : CONSENT_DATA_SCOPES
}

function normalizeCoveredProviders(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_COVERED_DOMESTIC_PROVIDERS]
  const providers: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      const clean = item.trim().toLowerCase()
      if (/^[a-z0-9][a-z0-9._-]{0,62}$/.test(clean) && !providers.includes(clean)) {
        providers.push(clean)
      }
    }
  }
  return providers.length > 0 ? providers : [...DEFAULT_COVERED_DOMESTIC_PROVIDERS]
}

function isConsentTaskKey(val: string): val is ConsentTaskKey {
  return (CONSENT_TASK_KEYS as readonly string[]).includes(val)
}

/** When the server lists the registered models, only those are named; an empty code means there is none */
function namedByServer(tasks: readonly NormalizedAffectedTaskItem[], rawModels: unknown): readonly NormalizedAffectedTaskItem[] {
  if (!isRecord(rawModels)) return tasks
  return tasks.map((task) => ({ ...task, domesticEndpointCode: sanitizeTextArray(rawModels[task.taskKey]).join(', ') }))
}

function normalizeAffectedTasks(rawTasks: unknown, domesticOptionAvailable: boolean): readonly NormalizedAffectedTaskItem[] {
  if (Array.isArray(rawTasks) && rawTasks.length > 0) {
    const parsed: NormalizedAffectedTaskItem[] = []
    const seen = new Set<ConsentTaskKey>()
    for (const entry of rawTasks) {
      const keyCandidate =
        typeof entry === 'string' ? entry.trim().toLowerCase() : isRecord(entry) && typeof entry.taskKey === 'string' ? entry.taskKey.trim().toLowerCase() : ''
      if (isConsentTaskKey(keyCandidate) && !seen.has(keyCandidate)) {
        seen.add(keyCandidate)
        const base = CANONICAL_TASK_MAP.get(keyCandidate)
        if (base) {
          parsed.push({
            ...base,
            domesticOptionAvailable,
          })
        }
      }
    }
    if (parsed.length > 0) return parsed
  }

  return CANONICAL_AFFECTED_TASKS.map((base) => ({
    ...base,
    domesticOptionAvailable,
  }))
}

export function normalizeModelConsentSnapshot(payload: unknown): NormalizedModelConsentSnapshot {
  const record = isRecord(payload) ? payload : {}
  const actorRole = resolveActorRole(record)
  const isOwner = actorRole === 'owner'
  const documentDraftPending = record.documentDraftPending === true || record.draftPending === true || record.legalTemplateReady === false

  const requiredVersion = normalizeVersionTag(record.requiredVersion ?? record.latestVersion, DEFAULT_REQUIRED_CONSENT_VERSION)
  const rawSignedVersion = record.signedVersion ?? record.docVersion ?? null
  const signedVersion =
    typeof rawSignedVersion === 'string' && rawSignedVersion.trim() && VERSION_CLEAN_RE.test(rawSignedVersion.trim()) ? rawSignedVersion.trim() : null

  const signedAtIso = sanitizeIsoTimestamp(record.signedAt ?? record.signedAtIso)
  const revokedAtIso = sanitizeIsoTimestamp(record.revokedAt ?? record.revokedAtIso)
  const rawStatus =
    typeof record.status === 'string' ? record.status.trim().toLowerCase() : typeof record.state === 'string' ? record.state.trim().toLowerCase() : ''

  let state: ModelConsentLifecycleState = 'unsigned'
  let upgradeRequired = false

  if (revokedAtIso !== null || rawStatus === 'revoked') {
    state = 'revoked'
  } else if (signedVersion !== null) {
    const cmp = compareConsentVersions(requiredVersion, signedVersion)
    if (cmp > 0 || cmp !== 0 || rawStatus === 'upgrade_required' || rawStatus === 'outdated_version') {
      state = 'upgrade_required'
      upgradeRequired = true
    } else {
      state = 'signed'
    }
  } else if (rawStatus === 'upgrade_required' || rawStatus === 'outdated_version') {
    state = 'upgrade_required'
    upgradeRequired = true
  } else if (rawStatus === 'signed' || rawStatus === 'signed_current') {
    state = 'signed'
  } else {
    state = 'unsigned'
  }

  const effectiveSignedVersion = signedVersion ?? (state === 'signed' ? requiredVersion : null)
  const domesticOptionAvailable = state === 'signed' && !documentDraftPending

  const rawConsentId = typeof record.id === 'string' ? record.id : typeof record.consentId === 'string' ? record.consentId : ''
  const consentShortRef = rawConsentId.trim() ? toShortConsentRef(rawConsentId, 'CNS') : null

  return {
    consentShortRef,
    state,
    requiredVersion,
    signedVersion: effectiveSignedVersion,
    upgradeRequired,
    documentDraftPending,
    tenantTimeZone: resolveValidTimeZone(record.tenantTimeZone ?? record.timezone),
    dataScopes: normalizeDataScopes(record.dataLevels ?? record.dataScopes),
    coveredProviders: normalizeCoveredProviders(record.providers ?? record.coveredProviders),
    signerDisplay: sanitizeDisplayPerson(record.signedByName ?? record.signerName ?? record.signedBy),
    signedAtIso,
    revokedByDisplay: sanitizeDisplayPerson(record.revokedByName ?? record.revokedBy),
    revokedAtIso,
    documentClauses: sanitizeTextArray(record.clauses ?? record.documentClauses),
    versionChangeSummary: sanitizeTextArray(record.versionChangeSummary ?? record.changeSummary),
    affectedTasks: namedByServer(normalizeAffectedTasks(record.affectedTasks, domesticOptionAvailable), record.domesticModels),
    access: {
      actorRole,
      isOwner,
      isReadOnlyMember: !isOwner,
      canSign: isOwner && !documentDraftPending && state !== 'signed',
      canWithdraw: isOwner && !documentDraftPending && state === 'signed',
    },
  }
}

export function resolveModelConsentFromHttp(httpStatus: number, payload: unknown): ModelConsentHttpResolution {
  if (httpStatus === 404 || httpStatus === 501) {
    return { kind: 'unconnected', httpStatus }
  }
  if (httpStatus === 403) {
    const base = isRecord(payload) ? payload : {}
    return {
      kind: 'ready',
      snapshot: normalizeModelConsentSnapshot({ ...base, actorRole: 'viewer' }),
    }
  }
  if (httpStatus < 200 || httpStatus >= 300 || !isRecord(payload)) {
    return { kind: 'error', httpStatus }
  }
  if (payload.unconnected === true || payload.status === 'unconnected') {
    return { kind: 'unconnected', httpStatus }
  }
  return {
    kind: 'ready',
    snapshot: normalizeModelConsentSnapshot(payload),
  }
}

export function buildSignConsentRequestBody(snapshot: NormalizedModelConsentSnapshot): {
  readonly version: string
  readonly dataLevels: readonly ConsentDataScope[]
  readonly providers: readonly string[]
  readonly acknowledged: true
} {
  return {
    version: snapshot.requiredVersion,
    dataLevels: snapshot.dataScopes,
    providers: snapshot.coveredProviders,
    acknowledged: true,
  }
}

export function buildWithdrawConsentRequestBody(snapshot: NormalizedModelConsentSnapshot): {
  readonly version: string
} {
  return {
    version: snapshot.signedVersion ?? snapshot.requiredVersion,
  }
}
