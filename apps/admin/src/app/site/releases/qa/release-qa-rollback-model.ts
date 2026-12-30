// 版本质检四维差距检视与安全回滚预检纯函数领域模型（RSC 安全：无 'use client' 指令，零硬编码色值）。
// 严格对齐真实路由契约：
// - GET /api/releases -> listSiteReleasesSnapshot
// - GET /api/releases/[releaseId]/qa-report -> readReleaseQaReport
// - POST /api/releases/[releaseId]/rollback -> rollbackSiteRelease

export const QA_DIMENSIONS = ['facts', 'seo', 'compliance', 'performance'] as const

export type QaDimensionKey = (typeof QA_DIMENSIONS)[number]
export type QaFindingSeverity = 'BLOCKER' | 'WARNING'
export type QaSeverityFilter = 'ALL' | QaFindingSeverity
export type QaDimensionFilter = 'ALL' | QaDimensionKey
export type QaDimensionState = 'PASS' | 'WARNING' | 'BLOCKER' | 'PENDING' | 'NOT_CHECKED'
export type QaRemediationKey = 'facts' | 'seo' | 'compliance' | 'editor'
export type QaRemediationHref = '/facts' | '/seo' | '/site/pages' | '/editor'

const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export interface SiteReleaseQaRow {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly qaStatus: string | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly rollbackOfId: string | null
  readonly rollbackOfVersion: number | null
  readonly publishedAt: string | null
  readonly createdAt: string
  /** false: published before versions kept their menu and languages */
  readonly recordsSite?: boolean
}

export interface SiteReleasesQaSnapshot {
  readonly site: {
    readonly id: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly currentReleaseId: string | null
    readonly draftPageCount: number
  } | null
  readonly releases: readonly SiteReleaseQaRow[]
}

export interface RawReleaseQaFinding {
  readonly id: string
  readonly severity: QaFindingSeverity
  readonly code: string
  readonly locale: string | null
  readonly pointer: string | null
  readonly message: string
}

export interface NormalizedQaReportBody {
  readonly id: string
  readonly source: 'BOUND' | 'LATEST'
  readonly status: 'RUNNING' | 'PASSED' | 'FAILED'
  readonly blockingCount: number
  readonly warningCount: number
  readonly findings: readonly RawReleaseQaFinding[]
  readonly hasMore: boolean
}

export interface NormalizedQaReportPayload {
  readonly releaseId: string
  readonly report: NormalizedQaReportBody | null
}

export interface EnrichedQaFinding {
  readonly slotKey: string
  readonly severity: QaFindingSeverity
  readonly code: string
  readonly locale: string | null
  readonly scrubbedPointer: string | null
  readonly scrubbedMessage: string
  readonly dimension: QaDimensionKey
  readonly remediationKey: QaRemediationKey
  readonly remediationHref: QaRemediationHref
}

export interface QaDimensionSummary {
  readonly dimension: QaDimensionKey
  readonly state: QaDimensionState
  readonly blockerCount: number
  readonly warningCount: number
  readonly findings: readonly EnrichedQaFinding[]
}

export interface FourDimensionQaMatrix {
  readonly status: 'UNRECORDED' | 'RUNNING' | 'PASSED' | 'FAILED'
  readonly source: 'BOUND' | 'LATEST' | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly hasMore: boolean
  readonly dimensions: Record<QaDimensionKey, QaDimensionSummary>
  readonly allFindings: readonly EnrichedQaFinding[]
}

export interface RollbackPreflightEvaluation {
  readonly eligible: boolean
  readonly reason?: 'no_selection' | 'already_live' | 'not_previously_published'
  readonly targetVersion: number | null
  readonly currentLiveVersion: number | null
  readonly confirmToken: string | null
  readonly hasTargetWarnings: boolean
  readonly targetWarningCount: number
}

export type RollbackReasonError = 'required' | 'too_short' | 'too_long'
export type RollbackTokenError = 'required' | 'mismatch'

export type RollbackConfirmationValidation =
  | {
      readonly ok: true
      readonly reason: string
      readonly confirmToken: string
    }
  | {
      readonly ok: false
      readonly reasonError: RollbackReasonError | null
      readonly tokenError: RollbackTokenError | null
    }

export interface ScrubbedRollbackBlockedFinding {
  readonly slotKey: string
  readonly severity: QaFindingSeverity
  readonly code: string
  readonly scrubbedMessage: string
  readonly fixHref:
    | QaRemediationHref
    | `/editor?pageId=${string}`
    | `/facts?product=${string}`
    | `/products/new-sku?tab=copy&product=${string}`
    | '/products/catalog'
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 将任何内嵌的 36 位原始 UUID 替换为无连字符脱敏短引用号，彻底杜绝 DOM 可见文案与属性泄露原始 UUID。 */
export function scrubUuidTokens(input: string | null | undefined): string {
  if (!input) return ''
  return input.replace(RAW_UUID_GLOBAL_RE, (matched) => `REF_${matched.slice(0, 4).toUpperCase()}`)
}

export function containsRawUuid(input: string): boolean {
  return RAW_UUID_TEST_RE.test(input)
}

/** 固定以 UTC 输出 YYYY-MM-DD HH:mm UTC，避免服务端与客户端水合时区漂移。 */
export function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—'
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return '—'
  const yyyy = parsed.getUTCFullYear()
  const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(parsed.getUTCDate()).padStart(2, '0')
  const hh = String(parsed.getUTCHours()).padStart(2, '0')
  const min = String(parsed.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}

export function normalizeReleaseStatusKey(
  status: string | null | undefined,
): 'LIVE' | 'SUPERSEDED' | 'FAILED' | 'READY' | 'BUILDING' | 'SMOKE_FAILED' | 'UNKNOWN' {
  switch (status) {
    case 'LIVE':
    case 'SUPERSEDED':
    case 'FAILED':
    case 'READY':
    case 'BUILDING':
    case 'SMOKE_FAILED':
      return status
    default:
      return 'UNKNOWN'
  }
}

export function normalizeQaStatusKey(status: string | null | undefined): 'PASSED' | 'FAILED' | 'RUNNING' | 'UNRECORDED' {
  switch (status) {
    case 'PASSED':
    case 'FAILED':
    case 'RUNNING':
      return status
    default:
      return 'UNRECORDED'
  }
}

export function parseReleasesSnapshotPayload(raw: unknown): SiteReleasesQaSnapshot | null {
  if (!isPlainRecord(raw)) return null
  if (!Array.isArray(raw.releases)) return null

  let site: SiteReleasesQaSnapshot['site'] = null
  if (raw.site !== null && raw.site !== undefined) {
    if (!isPlainRecord(raw.site) || typeof raw.site.id !== 'string') return null
    site = {
      id: raw.site.id,
      defaultLocale: typeof raw.site.defaultLocale === 'string' ? raw.site.defaultLocale : 'en',
      locales: Array.isArray(raw.site.locales) ? raw.site.locales.filter((item): item is string => typeof item === 'string') : [],
      currentReleaseId: typeof raw.site.currentReleaseId === 'string' ? raw.site.currentReleaseId : null,
      draftPageCount:
        typeof raw.site.draftPageCount === 'number' && Number.isFinite(raw.site.draftPageCount) ? Math.max(0, Math.trunc(raw.site.draftPageCount)) : 0,
    }
  }

  const releases: SiteReleaseQaRow[] = []
  for (const entry of raw.releases) {
    if (!isPlainRecord(entry) || typeof entry.id !== 'string') continue
    const version = typeof entry.version === 'number' && Number.isFinite(entry.version) ? Math.max(1, Math.trunc(entry.version)) : 1
    releases.push({
      id: entry.id,
      version,
      status: typeof entry.status === 'string' ? entry.status : 'UNKNOWN',
      qaStatus: typeof entry.qaStatus === 'string' ? entry.qaStatus : null,
      blockingCount: typeof entry.blockingCount === 'number' && Number.isFinite(entry.blockingCount) ? Math.max(0, Math.trunc(entry.blockingCount)) : 0,
      warningCount: typeof entry.warningCount === 'number' && Number.isFinite(entry.warningCount) ? Math.max(0, Math.trunc(entry.warningCount)) : 0,
      rollbackOfId: typeof entry.rollbackOfId === 'string' ? entry.rollbackOfId : null,
      rollbackOfVersion:
        typeof entry.rollbackOfVersion === 'number' && Number.isFinite(entry.rollbackOfVersion) ? Math.max(1, Math.trunc(entry.rollbackOfVersion)) : null,
      publishedAt: typeof entry.publishedAt === 'string' ? entry.publishedAt : null,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : '',
      ...(entry.recordsSite === false ? { recordsSite: false } : {}),
    })
  }

  return { site, releases }
}

export function parseReleaseQaReportPayload(raw: unknown): NormalizedQaReportPayload | null {
  if (!isPlainRecord(raw) || typeof raw.releaseId !== 'string') return null
  if (raw.report === null || raw.report === undefined) {
    return { releaseId: raw.releaseId, report: null }
  }
  if (!isPlainRecord(raw.report) || typeof raw.report.id !== 'string') return null

  const source = raw.report.source === 'LATEST' ? 'LATEST' : 'BOUND'
  const status = raw.report.status === 'PASSED' || raw.report.status === 'FAILED' || raw.report.status === 'RUNNING' ? raw.report.status : 'FAILED'
  const blockingCount =
    typeof raw.report.blockingCount === 'number' && Number.isFinite(raw.report.blockingCount) ? Math.max(0, Math.trunc(raw.report.blockingCount)) : 0
  const warningCount =
    typeof raw.report.warningCount === 'number' && Number.isFinite(raw.report.warningCount) ? Math.max(0, Math.trunc(raw.report.warningCount)) : 0

  const findings: RawReleaseQaFinding[] = []
  if (Array.isArray(raw.report.findings)) {
    for (const item of raw.report.findings) {
      if (!isPlainRecord(item) || typeof item.code !== 'string' || typeof item.message !== 'string') continue
      findings.push({
        id: typeof item.id === 'string' ? item.id : `idx-${findings.length}`,
        severity: item.severity === 'BLOCKER' ? 'BLOCKER' : 'WARNING',
        code: item.code.trim() || 'qa_finding',
        locale: typeof item.locale === 'string' && item.locale.trim() ? item.locale.trim() : null,
        pointer: typeof item.pointer === 'string' && item.pointer.trim() ? item.pointer.trim() : null,
        message: item.message,
      })
    }
  }

  return {
    releaseId: raw.releaseId,
    report: {
      id: raw.report.id,
      source,
      status,
      blockingCount,
      warningCount,
      findings,
      hasMore: Boolean(raw.report.hasMore),
    },
  }
}

/** 将 readReleaseQaReport 返回的质检条目确定性归入四大维度（facts / seo / compliance / performance）并绑定修复路径。 */
export function classifyFindingDimension(finding: { readonly code: string; readonly pointer: string | null; readonly message: string }): {
  readonly dimension: QaDimensionKey
  readonly remediationKey: QaRemediationKey
  readonly remediationHref: QaRemediationHref
} {
  const code = finding.code.toLowerCase()
  const pointer = (finding.pointer ?? '').toLowerCase()

  if (
    code.includes('privacy') ||
    code.includes('cookie') ||
    code.includes('compliance') ||
    code.includes('gdpr') ||
    code.includes('dsar') ||
    code.includes('terms') ||
    code.includes('imprint') ||
    code.includes('report_entry') ||
    code.includes('abuse') ||
    pointer.includes('/privacy') ||
    pointer.includes('/compliance') ||
    pointer.includes('/cookie')
  ) {
    return { dimension: 'compliance', remediationKey: 'compliance', remediationHref: '/site/pages' }
  }

  if (
    code.includes('budget') ||
    code.includes('script') ||
    code.includes('bundle') ||
    code.includes('perf') ||
    code.includes('speed') ||
    code.includes('lcp') ||
    code.includes('cls') ||
    code.includes('tracker') ||
    code.includes('third_party') ||
    code.includes('asset_weight') ||
    pointer.endsWith('.js') ||
    pointer.includes('/assets/')
  ) {
    return { dimension: 'performance', remediationKey: 'editor', remediationHref: '/editor' }
  }

  if (code.includes('broken_link') || code.includes('dead_link')) {
    return { dimension: 'seo', remediationKey: 'editor', remediationHref: '/editor' }
  }

  if (
    code.includes('seo') ||
    code.includes('translation') ||
    code.includes('canonical') ||
    code.includes('sitemap') ||
    code.includes('robots') ||
    code.includes('hreflang') ||
    code.includes('meta') ||
    code.includes('redirect') ||
    code.includes('locale') ||
    pointer.includes('meta') ||
    pointer.includes('/seo')
  ) {
    return { dimension: 'seo', remediationKey: 'seo', remediationHref: '/seo' }
  }

  return { dimension: 'facts', remediationKey: 'facts', remediationHref: '/facts' }
}

function createPendingDimensionSummary(dimension: QaDimensionKey): QaDimensionSummary {
  return {
    dimension,
    state: 'PENDING',
    blockerCount: 0,
    warningCount: 0,
    findings: [],
  }
}

function summarizeDimensionBucket(
  dimension: QaDimensionKey,
  items: readonly EnrichedQaFinding[],
  reportStatus: 'RUNNING' | 'PASSED' | 'FAILED',
  checked: boolean,
): QaDimensionSummary {
  const blockerCount = items.filter((f) => f.severity === 'BLOCKER').length
  const warningCount = items.filter((f) => f.severity === 'WARNING').length
  const clean: QaDimensionState = !checked ? 'NOT_CHECKED' : reportStatus === 'RUNNING' ? 'PENDING' : 'PASS'
  const state: QaDimensionState = blockerCount > 0 ? 'BLOCKER' : warningCount > 0 ? 'WARNING' : clean
  return {
    dimension,
    state,
    blockerCount,
    warningCount,
    findings: items,
  }
}

export function buildFourDimensionQaMatrix(report: NormalizedQaReportBody | null, checked: readonly QaDimensionKey[] = QA_DIMENSIONS): FourDimensionQaMatrix {
  const pending = (dimension: QaDimensionKey): QaDimensionSummary =>
    checked.includes(dimension) ? createPendingDimensionSummary(dimension) : { ...createPendingDimensionSummary(dimension), state: 'NOT_CHECKED' }
  if (!report) {
    return {
      status: 'UNRECORDED',
      source: null,
      blockingCount: 0,
      warningCount: 0,
      hasMore: false,
      dimensions: {
        facts: pending('facts'),
        seo: pending('seo'),
        compliance: pending('compliance'),
        performance: pending('performance'),
      },
      allFindings: [],
    }
  }

  const buckets: Record<QaDimensionKey, EnrichedQaFinding[]> = {
    facts: [],
    seo: [],
    compliance: [],
    performance: [],
  }

  const allFindings: EnrichedQaFinding[] = report.findings.map((finding, index) => {
    const classified = classifyFindingDimension(finding)
    const cleanPointer = finding.pointer ? scrubUuidTokens(finding.pointer) : null
    const cleanMessage = scrubUuidTokens(finding.message)
    const enriched: EnrichedQaFinding = {
      slotKey: `qa-item-${index + 1}`,
      severity: finding.severity,
      code: scrubUuidTokens(finding.code),
      locale: finding.locale,
      scrubbedPointer: cleanPointer,
      scrubbedMessage: cleanMessage,
      dimension: classified.dimension,
      remediationKey: classified.remediationKey,
      remediationHref: classified.remediationHref,
    }
    buckets[classified.dimension].push(enriched)
    return enriched
  })

  return {
    status: report.status,
    source: report.source,
    blockingCount: report.blockingCount,
    warningCount: report.warningCount,
    hasMore: report.hasMore,
    dimensions: {
      facts: summarizeDimensionBucket('facts', buckets.facts, report.status, checked.includes('facts')),
      seo: summarizeDimensionBucket('seo', buckets.seo, report.status, checked.includes('seo')),
      compliance: summarizeDimensionBucket('compliance', buckets.compliance, report.status, checked.includes('compliance')),
      performance: summarizeDimensionBucket('performance', buckets.performance, report.status, checked.includes('performance')),
    },
    allFindings,
  }
}

export function filterEnrichedFindings<T extends { readonly severity: QaFindingSeverity; readonly dimension: QaDimensionKey }>(
  findings: readonly T[],
  severityFilter: QaSeverityFilter,
  dimensionFilter: QaDimensionFilter,
): readonly T[] {
  return findings.filter((item) => {
    if (severityFilter !== 'ALL' && item.severity !== severityFilter) return false
    if (dimensionFilter !== 'ALL' && item.dimension !== dimensionFilter) return false
    return true
  })
}

export function resolveCurrentLiveRelease(snapshot: SiteReleasesQaSnapshot | null): SiteReleaseQaRow | null {
  if (!snapshot) return null
  const currentId = snapshot.site?.currentReleaseId ?? null
  if (currentId) {
    const matched = snapshot.releases.find((row) => row.id === currentId)
    if (matched) return matched
  }
  return snapshot.releases.find((row) => row.status === 'LIVE') ?? null
}

/** 对齐服务端 rollbackSiteRelease 资格规则：仅历史曾上线（SUPERSEDED 或非当前 LIVE）版本允许回滚。 */
export function evaluateRollbackPreflight(snapshot: SiteReleasesQaSnapshot | null, targetRelease: SiteReleaseQaRow | null): RollbackPreflightEvaluation {
  const currentLive = resolveCurrentLiveRelease(snapshot)
  const currentLiveVersion = currentLive?.version ?? null

  if (!targetRelease) {
    return {
      eligible: false,
      reason: 'no_selection',
      targetVersion: null,
      currentLiveVersion,
      confirmToken: null,
      hasTargetWarnings: false,
      targetWarningCount: 0,
    }
  }

  const isCurrentLive = (currentLive !== null && currentLive.id === targetRelease.id) || (currentLive === null && targetRelease.status === 'LIVE')
  if (isCurrentLive) {
    return {
      eligible: false,
      reason: 'already_live',
      targetVersion: targetRelease.version,
      currentLiveVersion: currentLiveVersion ?? targetRelease.version,
      confirmToken: null,
      hasTargetWarnings: targetRelease.warningCount > 0,
      targetWarningCount: targetRelease.warningCount,
    }
  }

  if (targetRelease.status !== 'LIVE' && targetRelease.status !== 'SUPERSEDED') {
    return {
      eligible: false,
      reason: 'not_previously_published',
      targetVersion: targetRelease.version,
      currentLiveVersion,
      confirmToken: null,
      hasTargetWarnings: targetRelease.warningCount > 0,
      targetWarningCount: targetRelease.warningCount,
    }
  }

  const versionConfirmCode = `v${targetRelease.version}`
  return {
    eligible: true,
    targetVersion: targetRelease.version,
    currentLiveVersion,
    confirmToken: versionConfirmCode,
    hasTargetWarnings: targetRelease.warningCount > 0,
    targetWarningCount: targetRelease.warningCount,
  }
}

export function validateRollbackConfirmationInput(input: {
  readonly reason: string
  readonly typedToken: string
  readonly expectedToken: string
}): RollbackConfirmationValidation {
  const trimmedReason = input.reason.trim()
  const trimmedToken = input.typedToken.trim()

  let reasonError: RollbackReasonError | null = null
  if (trimmedReason.length === 0) {
    reasonError = 'required'
  } else if (trimmedReason.length < 4) {
    reasonError = 'too_short'
  } else if (trimmedReason.length > 280) {
    reasonError = 'too_long'
  }

  let tokenError: RollbackTokenError | null = null
  if (trimmedToken.length === 0) {
    tokenError = 'required'
  } else if (trimmedToken !== input.expectedToken) {
    tokenError = 'mismatch'
  }

  if (reasonError || tokenError) {
    return {
      ok: false,
      reasonError,
      tokenError,
    }
  }

  return {
    ok: true,
    reason: trimmedReason,
    confirmToken: trimmedToken,
  }
}

export function parseRollbackBlockedFindings(rawPayload: unknown): readonly ScrubbedRollbackBlockedFinding[] {
  if (!isPlainRecord(rawPayload) || !Array.isArray(rawPayload.findings)) return []
  const items: ScrubbedRollbackBlockedFinding[] = []
  for (const entry of rawPayload.findings) {
    if (!isPlainRecord(entry) || typeof entry.message !== 'string') continue
    const code = typeof entry.code === 'string' ? entry.code : 'validation_failed'
    const rawFix = typeof entry.fixUrl === 'string' ? entry.fixUrl : '/facts'
    // the screens a finding may lead to, the same as on the release list
    const fixHref =
      /^\/(seo|site\/pages|editor|facts|products\/catalog|editor\?pageId=[\w=&-]+|facts\?product=[\w-]+|products\/new-sku\?tab=copy&product=[\w-]+)$/.test(
        rawFix,
      )
        ? (rawFix as ScrubbedRollbackBlockedFinding['fixHref'])
        : '/facts'
    items.push({
      slotKey: `blocked-${items.length + 1}`,
      severity: entry.severity === 'WARNING' ? 'WARNING' : 'BLOCKER',
      code: scrubUuidTokens(code),
      scrubbedMessage: scrubUuidTokens(entry.message),
      fixHref,
    })
  }
  return items
}
