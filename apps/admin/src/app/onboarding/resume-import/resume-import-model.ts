// RSC-safe 纯领域模型（服务端与客户端共享、无客户端指令、零硬编码色值）：
// 承载 /onboarding/resume-import（UI-AU-14）的会话断点解析与路由跳转映射（Access/resume）、
// 四类导入源 URL/文件规范化与客户端幂等去重（w3 / L04）、RM33–RM41 与 SOURCEFAIL 异常恢复元数据、
// 解析任务重试回执映射（/api/parse-jobs/[id]/retry）以及行业示例内外站点语种分级（Access/langchoice）。
import { OPEN_SITE_LOCALES, RTL_LOCALES, SITE_LOCALES, type SiteLocale } from '@platform/core'
import { z } from 'zod'

export const MAX_IMPORT_FILE_BYTES = 7 * 1024 * 1024

export const ONBOARDING_CHECKPOINTS = [
  'INDUSTRY',
  'MARKETS',
  'MATERIALS',
  'LAYOUT_PARSE',
  'ESTIMATE_TOPUP',
  'FACTS',
  'STYLE',
  'PREVIEW',
  'NOTIFICATIONS',
  'PUBLISH',
  'FOLLOW_UP',
] as const

export type OnboardingCheckpoint = (typeof ONBOARDING_CHECKPOINTS)[number]

export type ResumePanelPhase = 'loading' | 'ready' | 'error'
export type ResumeErrorReason = 'login' | 'forbidden' | 'failed'

export const IMPORT_SOURCE_KINDS = ['file', 'website_url', 'marketplace_link', 'social_export'] as const
export type ImportSourceKind = (typeof IMPORT_SOURCE_KINDS)[number]

export const IMPORT_SOURCE_STATUSES = ['queued', 'parsing', 'succeeded', 'partial', 'failed'] as const
export type ImportSourceStatus = (typeof IMPORT_SOURCE_STATUSES)[number]

export const RM_IMPORT_SCOPE_CODE = 'RM33' as const

export const SOURCE_ANOMALY_CODES = ['RM34', 'RM35', 'RM36', 'RM37', 'RM38', 'RM39', 'RM40', 'RM41', 'SOURCEFAIL'] as const
export type SourceAnomalyCode = (typeof SOURCE_ANOMALY_CODES)[number]

export type SourcePersistenceMode = 'server_persisted' | 'backend_unwired'

export type MarketplacePlatform = 'alibaba' | 'amazon' | 'other'

export type SiteLocaleTier = 'industry_example_builtin' | 'extended_manual_glossary'

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const TRACKING_QUERY_PARAM_RE = /^(?:utm_[a-z0-9_]+|spm|fbclid|gclid|mc_cid|mc_eid|ref_)$/i

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_EXACT_RE.test(value)
}

export function redactUuidText(input: string | null | undefined): string {
  if (!input) return ''
  return input.replace(UUID_GLOBAL_RE, 'REF-REDACTED').trim()
}

export function formatOrdinalRef(prefix: 'SRC' | 'JOB', indexOneBased: number): string {
  const safe = Math.max(1, Math.trunc(indexOneBased))
  return `${prefix}-${String(safe).padStart(2, '0')}`
}

export function resolveCheckpointResumeTarget(step: OnboardingCheckpoint | string): string {
  switch (step) {
    case 'INDUSTRY':
    case 'MARKETS':
      return '/onboarding'
    case 'MATERIALS':
      return '/onboarding/resume-import'
    case 'LAYOUT_PARSE':
    case 'FACTS':
      return '/onboarding/fact-review'
    case 'ESTIMATE_TOPUP':
      return '/onboarding/plan-estimate'
    case 'STYLE':
    case 'PREVIEW':
      return '/onboarding/style-preview'
    case 'NOTIFICATIONS':
    case 'PUBLISH':
    case 'FOLLOW_UP':
      return '/onboarding/preflight'
    default:
      return '/onboarding'
  }
}

export function formatUtcTimestamp(rawIso: string | null | undefined): string | null {
  if (!rawIso || typeof rawIso !== 'string') return null
  const trimmed = rawIso.trim()
  if (!trimmed) return null
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return null
  const dt = new Date(ms)
  const year = dt.getUTCFullYear()
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const day = String(dt.getUTCDate()).padStart(2, '0')
  const hour = String(dt.getUTCHours()).padStart(2, '0')
  const minute = String(dt.getUTCMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hour}:${minute} UTC`
}

const onboardingCheckpointSchema = z.enum(ONBOARDING_CHECKPOINTS)

const rawOnboardingSessionPayloadSchema = z.object({
  session: z.object({
    id: z.string().refine(isValidUuid),
    status: z.enum(['IN_PROGRESS', 'COMPLETED']),
    currentStep: onboardingCheckpointSchema,
    completedSteps: z.array(onboardingCheckpointSchema),
    updatedAt: z.string().nullable().optional(),
    updatedAtIso: z.string().nullable().optional(),
    lastUpdatedAt: z.string().nullable().optional(),
  }),
})

export interface OnboardingResumeSessionView {
  readonly sessionId: string
  readonly status: 'IN_PROGRESS' | 'COMPLETED'
  readonly currentStep: OnboardingCheckpoint
  readonly stepIndexOneBased: number
  readonly totalSteps: number
  readonly completedSteps: readonly OnboardingCheckpoint[]
  readonly updatedAtFormatted: string | null
  readonly resumeTargetHref: string
  readonly isCurrentRouteTarget: boolean
}

export function parseOnboardingSessionResponse(payload: unknown): OnboardingResumeSessionView | null {
  const parsed = rawOnboardingSessionPayloadSchema.safeParse(payload)
  if (!parsed.success) return null
  const { session } = parsed.data
  const idx = ONBOARDING_CHECKPOINTS.indexOf(session.currentStep)
  const resumeTargetHref = resolveCheckpointResumeTarget(session.currentStep)
  const rawTs = session.updatedAt ?? session.updatedAtIso ?? session.lastUpdatedAt ?? null
  return {
    sessionId: session.id,
    status: session.status,
    currentStep: session.currentStep,
    stepIndexOneBased: idx >= 0 ? idx + 1 : 1,
    totalSteps: ONBOARDING_CHECKPOINTS.length,
    completedSteps: session.completedSteps,
    updatedAtFormatted: formatUtcTimestamp(rawTs),
    resumeTargetHref,
    isCurrentRouteTarget: resumeTargetHref === '/onboarding/resume-import',
  }
}

export function normalizeImportSourceUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (!parsed.hostname?.includes('.')) return null

  parsed.hash = ''
  if ((parsed.protocol === 'https:' && parsed.port === '443') || (parsed.protocol === 'http:' && parsed.port === '80')) {
    parsed.port = ''
  }

  const cleanEntries: Array<readonly [string, string]> = []
  for (const [k, v] of parsed.searchParams.entries()) {
    if (!TRACKING_QUERY_PARAM_RE.test(k)) {
      cleanEntries.push([k, v] as const)
    }
  }
  cleanEntries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))

  const nextParams = new URLSearchParams()
  for (const [k, v] of cleanEntries) {
    nextParams.append(k, v)
  }

  const normalizedPath = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') || '/' : ''
  const queryPart = nextParams.toString()
  return `${parsed.origin}${normalizedPath === '/' ? '' : normalizedPath}${queryPart ? `?${queryPart}` : ''}`
}

export function classifyMarketplacePlatform(normalizedUrl: string): MarketplacePlatform {
  let host = ''
  try {
    host = new URL(normalizedUrl).hostname.toLowerCase()
  } catch {
    return 'other'
  }
  if (
    host === 'alibaba.com' ||
    host.endsWith('.alibaba.com') ||
    host === '1688.com' ||
    host.endsWith('.1688.com') ||
    host === 'aliexpress.com' ||
    host.endsWith('.aliexpress.com')
  ) {
    return 'alibaba'
  }
  if (host === 'amazon.com' || host.endsWith('.amazon.com') || /(?:^|\.)amazon\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(host)) {
    return 'amazon'
  }
  return 'other'
}

export function buildFileDedupeKey(fileName: string, fileSizeBytes: number): string {
  const normalizedName = fileName.trim().normalize('NFC').toLowerCase()
  const safeBytes = Math.max(0, Math.trunc(fileSizeBytes))
  return `file:${normalizedName}:${safeBytes}`
}

export function buildUrlDedupeKey(normalizedUrl: string): string {
  return `url:${normalizedUrl}`
}

export type AnomalyRecoveryKind =
  | { readonly type: 'public_only_continue' }
  | { readonly type: 'fact_review_link'; readonly href: '/onboarding/fact-review' }
  | { readonly type: 'edit_marketplace_url'; readonly secondaryHref: '/settings' }
  | { readonly type: 'switch_source_tab'; readonly targetKind: ImportSourceKind }
  | { readonly type: 'retry_or_reupload' }

export interface SourceAnomalyMeta {
  readonly code: SourceAnomalyCode
  readonly severity: 'blocked' | 'recovered'
  readonly recovery: AnomalyRecoveryKind
}

const ANOMALY_META_MAP: Readonly<Record<SourceAnomalyCode, SourceAnomalyMeta>> = {
  RM34: { code: 'RM34', severity: 'blocked', recovery: { type: 'public_only_continue' } },
  RM35: { code: 'RM35', severity: 'recovered', recovery: { type: 'fact_review_link', href: '/onboarding/fact-review' } },
  RM36: { code: 'RM36', severity: 'blocked', recovery: { type: 'edit_marketplace_url', secondaryHref: '/settings' } },
  RM37: { code: 'RM37', severity: 'recovered', recovery: { type: 'fact_review_link', href: '/onboarding/fact-review' } },
  RM38: { code: 'RM38', severity: 'blocked', recovery: { type: 'switch_source_tab', targetKind: 'file' } },
  RM39: { code: 'RM39', severity: 'recovered', recovery: { type: 'fact_review_link', href: '/onboarding/fact-review' } },
  RM40: { code: 'RM40', severity: 'blocked', recovery: { type: 'switch_source_tab', targetKind: 'social_export' } },
  RM41: { code: 'RM41', severity: 'recovered', recovery: { type: 'fact_review_link', href: '/onboarding/fact-review' } },
  SOURCEFAIL: { code: 'SOURCEFAIL', severity: 'blocked', recovery: { type: 'retry_or_reupload' } },
}

export function getSourceAnomalyMeta(code: SourceAnomalyCode): SourceAnomalyMeta {
  return ANOMALY_META_MAP[code]
}

export function isSourceAnomalyCode(value: unknown): value is SourceAnomalyCode {
  return typeof value === 'string' && (SOURCE_ANOMALY_CODES as readonly string[]).includes(value)
}

export function mapBackendParseJobStatus(rawStatus: string): ImportSourceStatus {
  const upper = rawStatus.trim().toUpperCase()
  if (upper === 'PENDING' || upper === 'QUEUED') return 'queued'
  if (upper === 'PROCESSING' || upper === 'PARSING' || upper === 'RUNNING') return 'parsing'
  if (upper === 'DONE' || upper === 'SUCCEEDED' || upper === 'COMPLETED') return 'succeeded'
  if (upper === 'PARTIAL') return 'partial'
  return 'failed'
}

export interface ImportSourceQueueItem {
  readonly displayRef: string
  /** server record id, used to recognise the same record again; never rendered */
  readonly sourceId?: string
  readonly dedupeKey: string
  readonly kind: ImportSourceKind
  readonly displayLabel: string
  readonly fileSizeBytes: number | null
  readonly status: ImportSourceStatus
  readonly parseJobId: string | null
  readonly attempt: number
  readonly anomalyCode: SourceAnomalyCode | null
  readonly persistenceMode: SourcePersistenceMode
  readonly readCode?: ReadCode | null
  readonly factsProposed?: number
  readonly rowsLeftOut?: number
  readonly virusScanned?: boolean
  readonly scanRefused?: boolean
}

const READ_CODES = [
  'UNREADABLE',
  'NO_TEXT',
  'MACRO',
  'WRONG_FORMAT',
  'NO_MODEL_COLUMN',
  'NOTHING_RECOGNISED',
  'TOO_MANY_FACTS',
  'ROWS_LEFT_OUT',
  'NOT_UTF8',
] as const
export type ReadCode = (typeof READ_CODES)[number]

const rawServerSourceItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(IMPORT_SOURCE_KINDS),
  label: z.string().nullable().optional(),
  fileName: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  fileSizeBytes: z.number().int().nonnegative().nullable().optional(),
  status: z.string().min(1),
  parseJobId: z.string().nullable().optional(),
  attempt: z.number().int().positive().optional(),
  anomalyCode: z.string().nullable().optional(),
  readCode: z.string().nullable().optional(),
  factsProposed: z.number().int().nonnegative().optional(),
  rowsLeftOut: z.number().int().positive().optional(),
  virusScanned: z.boolean().optional(),
  scanRefused: z.boolean().optional(),
})

function normalizeSourceStatus(rawStatus: string): ImportSourceStatus {
  const lower = rawStatus.trim().toLowerCase()
  if (lower === 'queued' || lower === 'parsing' || lower === 'succeeded' || lower === 'failed') {
    return lower
  }
  return mapBackendParseJobStatus(rawStatus)
}

function toQueueItemFromRaw(raw: z.infer<typeof rawServerSourceItemSchema>, ordinalOneBased: number): ImportSourceQueueItem {
  const normalizedUrl = raw.url ? normalizeImportSourceUrl(raw.url) : null
  const rawLabel = normalizedUrl ?? raw.fileName ?? raw.label ?? raw.url ?? 'Untitled source'
  const safeLabel = redactUuidText(rawLabel) || 'Source item'
  const safeBytes = typeof raw.fileSizeBytes === 'number' ? raw.fileSizeBytes : null
  const dedupeKey = normalizedUrl ? buildUrlDedupeKey(normalizedUrl) : buildFileDedupeKey(raw.fileName ?? safeLabel, safeBytes ?? 0)
  const validParseJobId = isValidUuid(raw.parseJobId) ? raw.parseJobId : null
  const normalizedStatus = normalizeSourceStatus(raw.status)
  const anomalyCode = isSourceAnomalyCode(raw.anomalyCode) ? raw.anomalyCode : normalizedStatus === 'failed' ? 'SOURCEFAIL' : null

  return {
    displayRef: formatOrdinalRef('SRC', ordinalOneBased),
    sourceId: raw.id,
    dedupeKey,
    kind: raw.kind,
    displayLabel: safeLabel,
    fileSizeBytes: safeBytes,
    status: normalizedStatus,
    parseJobId: validParseJobId,
    attempt: raw.attempt ?? 1,
    // a read failure has its own reason; retrying the same bytes cannot help
    anomalyCode: raw.readCode ? null : anomalyCode,
    persistenceMode: 'server_persisted',
    ...(READ_CODES.includes(raw.readCode as ReadCode) ? { readCode: raw.readCode as ReadCode } : {}),
    ...(raw.factsProposed ? { factsProposed: raw.factsProposed } : {}),
    ...(raw.rowsLeftOut ? { rowsLeftOut: raw.rowsLeftOut } : {}),
    ...(raw.virusScanned ? { virusScanned: true } : {}),
    ...(raw.scanRefused ? { scanRefused: true } : {}),
  }
}

const rawSourcesListPayloadSchema = z.object({
  sources: z.array(rawServerSourceItemSchema),
})

export function parseImportSourcesListResponse(payload: unknown): readonly ImportSourceQueueItem[] | null {
  const parsed = rawSourcesListPayloadSchema.safeParse(payload)
  if (!parsed.success) return null
  return parsed.data.sources.map((raw, index) => toQueueItemFromRaw(raw, index + 1))
}

const rawCreateSourcePayloadSchema = z.object({
  source: rawServerSourceItemSchema,
})

export function parseCreateImportSourceResponse(payload: unknown, nextOrdinalOneBased: number): ImportSourceQueueItem | null {
  const parsed = rawCreateSourcePayloadSchema.safeParse(payload)
  if (!parsed.success) return null
  return toQueueItemFromRaw(parsed.data.source, nextOrdinalOneBased)
}

const rawParseJobRetryPayloadSchema = z.object({
  job: z.object({
    id: z.string().refine(isValidUuid),
    attempt: z.number().int().positive(),
    status: z.enum(['PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'FAILED']),
  }),
})

export interface ParseJobRetryOutcome {
  readonly jobId: string
  readonly attempt: number
  readonly mappedStatus: ImportSourceStatus
}

export function parseParseJobRetryResponse(payload: unknown): ParseJobRetryOutcome | null {
  const parsed = rawParseJobRetryPayloadSchema.safeParse(payload)
  if (!parsed.success) return null
  return {
    jobId: parsed.data.job.id,
    attempt: parsed.data.job.attempt,
    mappedStatus: mapBackendParseJobStatus(parsed.data.job.status),
  }
}

export const BUILTIN_EXAMPLE_LOCALES: readonly SiteLocale[] = OPEN_SITE_LOCALES
export const EXTENDED_NON_EXAMPLE_LOCALES: readonly SiteLocale[] = SITE_LOCALES.filter((code) => !(OPEN_SITE_LOCALES as readonly string[]).includes(code))

export function classifySiteLocaleTier(code: string): SiteLocaleTier {
  return (OPEN_SITE_LOCALES as readonly string[]).includes(code) ? 'industry_example_builtin' : 'extended_manual_glossary'
}

export function isRtlSiteLocale(code: string): boolean {
  return (RTL_LOCALES as readonly string[]).includes(code)
}

export interface SelectedLocalesPolicySummary {
  readonly builtinSelected: readonly SiteLocale[]
  readonly extendedSelected: readonly SiteLocale[]
  readonly requiresManualConfirmAndGlossary: boolean
  readonly hasRtlLocale: boolean
}

export function summarizeSelectedLocalesPolicy(selectedCodes: readonly string[]): SelectedLocalesPolicySummary {
  const seen = new Set<string>()
  const builtinSelected: SiteLocale[] = []
  const extendedSelected: SiteLocale[] = []

  for (const raw of selectedCodes) {
    if (seen.has(raw)) continue
    if (!(SITE_LOCALES as readonly string[]).includes(raw)) continue
    seen.add(raw)
    const code = raw as SiteLocale
    if (classifySiteLocaleTier(code) === 'industry_example_builtin') {
      builtinSelected.push(code)
    } else {
      extendedSelected.push(code)
    }
  }

  return {
    builtinSelected,
    extendedSelected,
    requiresManualConfirmAndGlossary: extendedSelected.length > 0,
    hasRtlLocale: extendedSelected.some((code) => isRtlSiteLocale(code)),
  }
}

export function formatFileSizeShort(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null
  if (bytes < 1024) return `${Math.trunc(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
