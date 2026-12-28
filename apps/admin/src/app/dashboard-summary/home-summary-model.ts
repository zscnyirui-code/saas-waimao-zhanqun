// 纯同构商户经营概览五类实时待办计数与近七天经营统计领域模型。
// 严禁声明客户端指令或引入 Node 专属模块，确保前后端与独立验收环境行为一致。

export type HomeSummaryLocale = 'zh-CN' | 'en'

export type TodoCategoryKey = 'unrepliedInquiries' | 'factsToConfirm' | 'postsToConfirm' | 'qaFailures' | 'expiring'

export type SevenDayStatKey = 'inquiriesTotal' | 'conversionRate' | 'quotesSent' | 'uniqueVisitors'

export type SummaryMetricKey = TodoCategoryKey | SevenDayStatKey

export type SummaryRefPrefix = 'WS' | 'USR' | 'SUM' | 'REF'

export type SummaryOverallStatus = 'ready' | 'degraded' | 'failed' | 'unauthenticated' | 'forbidden'

export interface HomeWorkspaceScope {
  readonly workspaceShortRef: string
  readonly operatorShortRef: string
  readonly scopeKey: string
}

export interface TodoCategoryDescriptor {
  readonly key: TodoCategoryKey
  readonly href: string
  readonly icon: 'inquiries' | 'facts' | 'marketing' | 'alertTriangle' | 'clock'
  readonly fallbackEndpoint: string
}

export interface SevenDayStatDescriptor {
  readonly key: SevenDayStatKey
  readonly icon: 'inquiries' | 'analytics' | 'quotes' | 'site'
  readonly format: 'integer' | 'percent'
  readonly fallbackEndpoint: string
}

export type TodoMetricCell =
  | { readonly key: TodoCategoryKey; readonly href: string; readonly status: 'ready'; readonly count: number; readonly errorRef: null }
  | { readonly key: TodoCategoryKey; readonly href: string; readonly status: 'unconnected'; readonly count: null; readonly errorRef: null }
  | { readonly key: TodoCategoryKey; readonly href: string; readonly status: 'error'; readonly count: null; readonly errorRef: string | null }

export type SevenDayStatCell =
  | { readonly key: SevenDayStatKey; readonly format: 'integer' | 'percent'; readonly status: 'ready'; readonly value: number; readonly errorRef: null }
  | { readonly key: SevenDayStatKey; readonly format: 'integer' | 'percent'; readonly status: 'unconnected'; readonly value: null; readonly errorRef: null }
  | {
      readonly key: SevenDayStatKey
      readonly format: 'integer' | 'percent'
      readonly status: 'error'
      readonly value: null
      readonly errorRef: string | null
    }

export interface HomeSummarySnapshot {
  readonly overallStatus: SummaryOverallStatus
  readonly source: 'summary' | 'fallback'
  readonly todos: Readonly<Record<TodoCategoryKey, TodoMetricCell>>
  readonly stats: Readonly<Record<SevenDayStatKey, SevenDayStatCell>>
  readonly updatedAtIso: string | null
  readonly snapshotShortRef: string | null
  readonly summaryErrorRef: string | null
}

export const HOME_SUMMARY_ENDPOINT = '/api/merchant/home/summary' as const

export const HOME_TODO_KEYS: readonly TodoCategoryKey[] = ['unrepliedInquiries', 'factsToConfirm', 'postsToConfirm', 'qaFailures', 'expiring'] as const

export const HOME_STAT_KEYS: readonly SevenDayStatKey[] = ['inquiriesTotal', 'conversionRate', 'quotesSent', 'uniqueVisitors'] as const

export interface FilteredQueueItem {
  readonly refCode: string
  readonly title: string
  readonly subtitle: string
  readonly meta: string | null
  readonly actionHref: string
}

export const HOME_TODO_WORKSPACE_DESTINATIONS: Readonly<Record<TodoCategoryKey, string>> = {
  unrepliedInquiries: '/inquiries',
  factsToConfirm: '/facts',
  postsToConfirm: '/content-hub',
  qaFailures: '/site/releases',
  expiring: '/customers',
} as const

export function normalizeTodoQueueKey(raw: unknown): TodoCategoryKey | null {
  if (typeof raw !== 'string') return null
  return (HOME_TODO_KEYS as readonly string[]).includes(raw) ? (raw as TodoCategoryKey) : null
}

export const HOME_TODO_DESCRIPTORS: readonly TodoCategoryDescriptor[] = [
  {
    key: 'unrepliedInquiries',
    href: '/inquiries?status=unreplied',
    icon: 'inquiries',
    fallbackEndpoint: '/api/merchant/inquiries?status=unreplied',
  },
  {
    key: 'factsToConfirm',
    href: '/facts?status=candidate',
    icon: 'facts',
    fallbackEndpoint: '/api/merchant/facts?status=candidate',
  },
  {
    key: 'postsToConfirm',
    href: '/marketing?status=pending',
    icon: 'marketing',
    fallbackEndpoint: '/api/merchant/social-posts?status=pending',
  },
  {
    key: 'qaFailures',
    href: '/site/releases?status=qa_failed',
    icon: 'alertTriangle',
    fallbackEndpoint: '/api/site/releases?status=qa_failed',
  },
  {
    key: 'expiring',
    href: '/settings?filter=expiring',
    icon: 'clock',
    fallbackEndpoint: '/api/crm/deals/due-followups',
  },
] as const

export const HOME_STAT_DESCRIPTORS: readonly SevenDayStatDescriptor[] = [
  {
    key: 'inquiriesTotal',
    icon: 'inquiries',
    format: 'integer',
    fallbackEndpoint: '/api/merchant/inquiries?window=7d',
  },
  {
    key: 'conversionRate',
    icon: 'analytics',
    format: 'percent',
    fallbackEndpoint: '/api/analytics/conversion-summary?window=7d&coverage=complete',
  },
  {
    key: 'quotesSent',
    icon: 'quotes',
    format: 'integer',
    fallbackEndpoint: '/api/merchant/quotes?window=7d',
  },
  {
    key: 'uniqueVisitors',
    icon: 'site',
    format: 'integer',
    fallbackEndpoint: '/api/analytics/unique-visitors?window=7d',
  },
] as const

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SAFE_SHORT_CODE_RE = /^[A-Za-z0-9_-]{4,32}$/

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
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function toShortSummaryRef(rawId: string, prefix: SummaryRefPrefix = 'REF'): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return `${prefix}-00000000`
  if (UUID_EXACT_RE.test(trimmed)) {
    const head = trimmed.slice(0, 4).toUpperCase()
    const tail = trimmed.slice(-4).toUpperCase()
    return `${prefix}-${head}${tail}`
  }
  const withoutUuid = trimmed.replace(UUID_GLOBAL_RE, (matched) => fnv1aHex8(matched))
  const alphaNum = withoutUuid.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (alphaNum.length >= 6 && alphaNum.length <= 12) {
    return `${prefix}-${alphaNum}`
  }
  return `${prefix}-${fnv1aHex8(trimmed)}`
}

export function redactRawUuids(value: string, prefix: SummaryRefPrefix = 'REF'): string {
  if (typeof value !== 'string' || !value) return ''
  return value.replace(UUID_GLOBAL_RE, (matched) => toShortSummaryRef(matched, prefix))
}

export function buildHomeWorkspaceScope(input: { readonly rawTenantId: string; readonly rawUserId: string }): HomeWorkspaceScope {
  const workspaceShortRef = toShortSummaryRef(input.rawTenantId, 'WS')
  const operatorShortRef = toShortSummaryRef(input.rawUserId, 'USR')
  return {
    workspaceShortRef,
    operatorShortRef,
    scopeKey: `${workspaceShortRef}:${operatorShortRef}`,
  }
}

function extractSafeErrorRef(source: unknown): string | null {
  if (!isRecord(source)) return null
  const candidate = source.requestId ?? source.traceId ?? source.referenceCode ?? source.digest
  if (typeof candidate !== 'string' || !candidate.trim()) return null
  const trimmed = candidate.trim()
  if (containsRawUuid(trimmed)) {
    return toShortSummaryRef(trimmed, 'REF')
  }
  return SAFE_SHORT_CODE_RE.test(trimmed) ? trimmed : toShortSummaryRef(trimmed, 'REF')
}

function isErrorEnvelope(rawVal: unknown, externalErr: unknown): boolean {
  if (externalErr !== undefined && externalErr !== null && externalErr !== false) return true
  if (!isRecord(rawVal)) return false
  if (rawVal.status === 'error' || rawVal.ok === false) return true
  if (typeof rawVal.status === 'number' && rawVal.status >= 500 && rawVal.status !== 501) return true
  if (typeof rawVal.httpStatus === 'number' && rawVal.httpStatus >= 500 && rawVal.httpStatus !== 501) return true
  if (rawVal.error !== undefined && rawVal.error !== null && rawVal.error !== false) return true
  return false
}

function extractStrictNonNegativeNumber(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return null
  return val
}

function parseTodoMetricCell(descriptor: TodoCategoryDescriptor, rawVal: unknown, externalErr?: unknown): TodoMetricCell {
  const { key, href } = descriptor
  if (isErrorEnvelope(rawVal, externalErr)) {
    return {
      key,
      href,
      status: 'error',
      count: null,
      errorRef: extractSafeErrorRef(isRecord(rawVal) ? rawVal : externalErr),
    }
  }
  // null 或 undefined 严格判定为未接入（unconnected），绝对禁止转换为 0
  if (rawVal === null || rawVal === undefined) {
    return { key, href, status: 'unconnected', count: null, errorRef: null }
  }
  if (isRecord(rawVal)) {
    if (rawVal.status === 'unconnected' || rawVal.connected === false) {
      return { key, href, status: 'unconnected', count: null, errorRef: null }
    }
    const nested = extractStrictNonNegativeNumber(rawVal.count ?? rawVal.total ?? rawVal.value)
    if (nested === null) {
      return { key, href, status: 'unconnected', count: null, errorRef: null }
    }
    return { key, href, status: 'ready', count: Math.trunc(nested), errorRef: null }
  }
  const direct = extractStrictNonNegativeNumber(rawVal)
  if (direct === null) {
    return { key, href, status: 'unconnected', count: null, errorRef: null }
  }
  return { key, href, status: 'ready', count: Math.trunc(direct), errorRef: null }
}

function parseSevenDayStatCell(descriptor: SevenDayStatDescriptor, rawVal: unknown, externalErr?: unknown): SevenDayStatCell {
  const { key, format } = descriptor
  if (isErrorEnvelope(rawVal, externalErr)) {
    return {
      key,
      format,
      status: 'error',
      value: null,
      errorRef: extractSafeErrorRef(isRecord(rawVal) ? rawVal : externalErr),
    }
  }
  if (rawVal === null || rawVal === undefined) {
    return { key, format, status: 'unconnected', value: null, errorRef: null }
  }
  if (isRecord(rawVal)) {
    if (rawVal.status === 'unconnected' || rawVal.connected === false) {
      return { key, format, status: 'unconnected', value: null, errorRef: null }
    }
    if (key === 'conversionRate' && rawVal.value === undefined && rawVal.rate === undefined) {
      const nestedBps = extractStrictNonNegativeNumber(rawVal.conversionRateBps ?? rawVal.bps)
      if (nestedBps !== null) {
        return { key, format, status: 'ready', value: nestedBps / 100, errorRef: null }
      }
    }
    const nested = extractStrictNonNegativeNumber(rawVal.value ?? rawVal.rate ?? rawVal.count ?? rawVal.total)
    if (nested === null) {
      return { key, format, status: 'unconnected', value: null, errorRef: null }
    }
    return {
      key,
      format,
      status: 'ready',
      value: format === 'integer' ? Math.trunc(nested) : nested,
      errorRef: null,
    }
  }
  const direct = extractStrictNonNegativeNumber(rawVal)
  if (direct === null) {
    return { key, format, status: 'unconnected', value: null, errorRef: null }
  }
  return {
    key,
    format,
    status: 'ready',
    value: format === 'integer' ? Math.trunc(direct) : direct,
    errorRef: null,
  }
}

export function createInitialUnconnectedSnapshot(): HomeSummarySnapshot {
  const todos = Object.fromEntries(
    HOME_TODO_DESCRIPTORS.map((desc) => [
      desc.key,
      { key: desc.key, href: desc.href, status: 'unconnected', count: null, errorRef: null } satisfies TodoMetricCell,
    ]),
  ) as unknown as Readonly<Record<TodoCategoryKey, TodoMetricCell>>

  const stats = Object.fromEntries(
    HOME_STAT_DESCRIPTORS.map((desc) => [
      desc.key,
      { key: desc.key, format: desc.format, status: 'unconnected', value: null, errorRef: null } satisfies SevenDayStatCell,
    ]),
  ) as unknown as Readonly<Record<SevenDayStatKey, SevenDayStatCell>>

  return {
    overallStatus: 'ready',
    source: 'summary',
    todos,
    stats,
    updatedAtIso: null,
    snapshotShortRef: null,
    summaryErrorRef: null,
  }
}

function normalizeIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

export function formatSummaryTimestamp(iso: string | null, locale: HomeSummaryLocale): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  const formatted = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(new Date(ms))
  return `${formatted} UTC`
}

export function formatMetricDisplay(cell: TodoMetricCell | SevenDayStatCell, locale: HomeSummaryLocale, unconnectedLabel: string): string {
  if (cell.status === 'unconnected') return unconnectedLabel
  if (cell.status === 'error') return '—'
  if ('count' in cell) {
    return new Intl.NumberFormat(locale).format(cell.count)
  }
  if (cell.format === 'percent') {
    const rounded = Math.round(cell.value * 100) / 100
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(rounded)}%`
  }
  return new Intl.NumberFormat(locale).format(cell.value)
}

function readRawStatField(statsContainer: Record<string, unknown>, root: Record<string, unknown>, key: SevenDayStatKey): unknown {
  if (key in statsContainer) return statsContainer[key]
  if (key in root) return root[key]
  switch (key) {
    case 'inquiriesTotal':
      return statsContainer.statInquiries ?? statsContainer.inquiries7d ?? root.statInquiries ?? root.inquiries7d
    case 'conversionRate': {
      const directAlias = statsContainer.statConversion ?? root.statConversion
      if (directAlias !== undefined) return directAlias
      const bps = extractStrictNonNegativeNumber(statsContainer.conversionRateBps ?? root.conversionRateBps)
      return bps !== null ? bps / 100 : undefined
    }
    case 'quotesSent':
      return statsContainer.statQuoted ?? statsContainer.quotes7d ?? root.statQuoted ?? root.quotes7d
    case 'uniqueVisitors':
      return statsContainer.statVisitors ?? statsContainer.visitors7d ?? root.statVisitors ?? root.visitors7d
  }
}

export function computeOverallStatus(
  todos: Readonly<Record<TodoCategoryKey, TodoMetricCell>>,
  stats: Readonly<Record<SevenDayStatKey, SevenDayStatCell>>,
): 'ready' | 'degraded' {
  const hasTodoError = HOME_TODO_KEYS.some((k) => todos[k].status === 'error')
  const hasStatError = HOME_STAT_KEYS.some((k) => stats[k].status === 'error')
  return hasTodoError || hasStatError ? 'degraded' : 'ready'
}

export function resolveSummaryFromHttp(httpStatus: number, payload: unknown): HomeSummarySnapshot {
  const baseline = createInitialUnconnectedSnapshot()

  if (httpStatus === 401) {
    return { ...baseline, overallStatus: 'unauthenticated' }
  }
  if (httpStatus === 403) {
    return { ...baseline, overallStatus: 'forbidden' }
  }
  if (httpStatus === 404 || httpStatus === 501) {
    return baseline
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return {
      ...baseline,
      overallStatus: 'failed',
      summaryErrorRef: extractSafeErrorRef(payload),
    }
  }

  const unwrapped = isRecord(payload) && isRecord(payload.data) ? payload.data : isRecord(payload) ? payload : {}
  const todosSource = isRecord(unwrapped.todos) ? unwrapped.todos : unwrapped
  const statsSource = isRecord(unwrapped.stats)
    ? unwrapped.stats
    : isRecord(unwrapped.sevenDayStats)
      ? unwrapped.sevenDayStats
      : isRecord(unwrapped.stats7d)
        ? unwrapped.stats7d
        : unwrapped
  const errorsMap = isRecord(unwrapped.errors) ? unwrapped.errors : {}

  const todos = Object.fromEntries(
    HOME_TODO_DESCRIPTORS.map((desc) => {
      const rawVal = desc.key in todosSource ? todosSource[desc.key] : unwrapped[desc.key]
      return [desc.key, parseTodoMetricCell(desc, rawVal, errorsMap[desc.key])]
    }),
  ) as unknown as Readonly<Record<TodoCategoryKey, TodoMetricCell>>

  const stats = Object.fromEntries(
    HOME_STAT_DESCRIPTORS.map((desc) => {
      const rawVal = readRawStatField(statsSource, unwrapped, desc.key)
      return [desc.key, parseSevenDayStatCell(desc, rawVal, errorsMap[desc.key])]
    }),
  ) as unknown as Readonly<Record<SevenDayStatKey, SevenDayStatCell>>

  const rawSnapshotId = unwrapped.snapshotId ?? unwrapped.summaryId
  const snapshotShortRef = typeof rawSnapshotId === 'string' && rawSnapshotId.trim() ? toShortSummaryRef(rawSnapshotId, 'SUM') : null
  const updatedAtIso = normalizeIsoTimestamp(unwrapped.updatedAt ?? unwrapped.generatedAt)

  return {
    overallStatus: computeOverallStatus(todos, stats),
    source: 'summary',
    todos,
    stats,
    updatedAtIso,
    snapshotShortRef,
    summaryErrorRef: null,
  }
}

function pickSafeString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim()) {
      return redactRawUuids(val.trim(), 'REF')
    }
  }
  return ''
}

function extractCandidateArrayForTodo(key: TodoCategoryKey, root: unknown): readonly unknown[] | null {
  if (Array.isArray(root)) return root
  if (!isRecord(root)) return null
  if (key === 'qaFailures' && Array.isArray(root.releases)) return root.releases
  if (key === 'expiring' && Array.isArray(root.deals)) return root.deals
  if (key === 'postsToConfirm' && Array.isArray(root.posts)) return root.posts
  if (Array.isArray(root.items)) return root.items
  return null
}

function matchesTodoFilter(key: TodoCategoryKey, entry: Record<string, unknown>): boolean {
  const rawStatus = typeof entry.status === 'string' ? entry.status.trim().toUpperCase() : ''
  const rawQaStatus = typeof entry.qaStatus === 'string' ? entry.qaStatus.trim().toUpperCase() : ''
  switch (key) {
    case 'unrepliedInquiries': {
      if (typeof entry.unreplied === 'boolean') return entry.unreplied
      if (typeof entry.firstRepliedAtIso === 'string' && entry.firstRepliedAtIso.trim() !== '') return false
      if (typeof entry.firstRepliedAt === 'string' && entry.firstRepliedAt.trim() !== '') return false
      if (!rawStatus) return true
      return rawStatus === 'NEW' || rawStatus === 'IN_PROGRESS' || rawStatus === 'UNREPLIED'
    }
    case 'factsToConfirm':
      if (!rawStatus) return true
      return rawStatus === 'PENDING' || rawStatus === 'CANDIDATE'
    case 'postsToConfirm':
      if (!rawStatus) return true
      return rawStatus === 'DRAFT' || rawStatus === 'GATE_PASSED' || rawStatus === 'PENDING'
    case 'qaFailures':
      if (!rawStatus && !rawQaStatus) return true
      return rawStatus === 'QA_FAILED' || rawQaStatus === 'FAIL' || rawQaStatus === 'FAILED'
    case 'expiring':
      return true
  }
}

export function parseFilteredQueueItemsFromPayload(key: TodoCategoryKey, payload: unknown): readonly FilteredQueueItem[] {
  const root = isRecord(payload) && isRecord(payload.data) ? payload.data : payload
  const rawList = extractCandidateArrayForTodo(key, root)
  if (!rawList) return []
  const actionHref = HOME_TODO_WORKSPACE_DESTINATIONS[key]
  const out: FilteredQueueItem[] = []

  rawList.forEach((rawItem, idx) => {
    if (!isRecord(rawItem)) return
    if (!matchesTodoFilter(key, rawItem)) return
    const rawId = typeof rawItem.id === 'string' && rawItem.id.trim() ? rawItem.id.trim() : `${key}-${idx + 1}`
    const refCode = toShortSummaryRef(rawId, 'REF')
    const title = pickSafeString(rawItem, ['buyerName', 'title', 'factKey', 'key', 'label', 'subject', 'releaseLabel', 'versionLabel', 'name']) || refCode
    const subtitle = pickSafeString(rawItem, ['subject', 'message', 'factValue', 'value', 'summary', 'platform', 'channel', 'stage', 'qaStatus'])
    const meta = pickSafeString(rawItem, ['expectedNextFollowUpOn', 'receivedAtIso', 'receivedAt', 'scheduledAt', 'createdAt', 'updatedAt']) || null
    out.push({
      refCode,
      title,
      subtitle,
      meta,
      actionHref,
    })
  })

  return out
}

function extractFallbackNumericPayload(payload: unknown, allowArrayLength: boolean, isConversion: boolean): number | null {
  const root = isRecord(payload) && isRecord(payload.data) ? payload.data : payload
  if (root === null || root === undefined) return null
  if (typeof root === 'number') return extractStrictNonNegativeNumber(root)
  if (allowArrayLength && Array.isArray(root)) return root.length
  if (!isRecord(root)) return null
  if (root.status === 'unconnected' || root.connected === false) return null

  if (isConversion && root.value === undefined && root.rate === undefined && root.conversionRate === undefined) {
    const bps = extractStrictNonNegativeNumber(root.conversionRateBps ?? root.bps)
    if (bps !== null) return bps / 100
  }

  const explicit = extractStrictNonNegativeNumber(root.count ?? root.total ?? root.value ?? root.rate ?? root.conversionRate)
  if (explicit !== null) return explicit

  if (allowArrayLength && Array.isArray(root.items)) {
    return root.items.length
  }
  return null
}

export function resolveFallbackTodoFromHttp(descriptor: TodoCategoryDescriptor, httpStatus: number, payload: unknown): TodoMetricCell {
  const { key, href } = descriptor
  if (httpStatus === 404 || httpStatus === 501) {
    return { key, href, status: 'unconnected', count: null, errorRef: null }
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { key, href, status: 'error', count: null, errorRef: extractSafeErrorRef(payload) }
  }
  const root = isRecord(payload) && isRecord(payload.data) ? payload.data : payload
  if (isRecord(root) && (root.status === 'unconnected' || root.connected === false)) {
    return { key, href, status: 'unconnected', count: null, errorRef: null }
  }
  if (typeof root === 'number') {
    const direct = extractStrictNonNegativeNumber(root)
    return direct === null
      ? { key, href, status: 'unconnected', count: null, errorRef: null }
      : { key, href, status: 'ready', count: Math.trunc(direct), errorRef: null }
  }
  if (isRecord(root)) {
    if (key === 'unrepliedInquiries') {
      const unrepliedCount = extractStrictNonNegativeNumber((isRecord(root.counts) ? root.counts.unreplied : undefined) ?? root.matched)
      if (unrepliedCount !== null) {
        return { key, href, status: 'ready', count: Math.trunc(unrepliedCount), errorRef: null }
      }
    }
    const explicit = extractStrictNonNegativeNumber(root.count ?? root.total ?? root.value)
    if (explicit !== null) {
      return { key, href, status: 'ready', count: Math.trunc(explicit), errorRef: null }
    }
    if (key === 'factsToConfirm' && isRecord(root.counts)) {
      const pending = extractStrictNonNegativeNumber(root.counts.pending)
      if (pending !== null) {
        return { key, href, status: 'ready', count: Math.trunc(pending), errorRef: null }
      }
    }
  }
  const rawList = extractCandidateArrayForTodo(key, root)
  if (rawList !== null) {
    const filtered = parseFilteredQueueItemsFromPayload(key, root)
    return { key, href, status: 'ready', count: filtered.length, errorRef: null }
  }
  return { key, href, status: 'unconnected', count: null, errorRef: null }
}

export function resolveFallbackStatFromHttp(descriptor: SevenDayStatDescriptor, httpStatus: number, payload: unknown): SevenDayStatCell {
  const { key, format } = descriptor
  if (httpStatus === 404 || httpStatus === 501) {
    return { key, format, status: 'unconnected', value: null, errorRef: null }
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { key, format, status: 'error', value: null, errorRef: extractSafeErrorRef(payload) }
  }
  const num = extractFallbackNumericPayload(payload, format === 'integer', key === 'conversionRate')
  if (num === null) {
    return { key, format, status: 'unconnected', value: null, errorRef: null }
  }
  return {
    key,
    format,
    status: 'ready',
    value: format === 'integer' ? Math.trunc(num) : num,
    errorRef: null,
  }
}

export function preserveReadyMetricsOnFailure(previous: HomeSummarySnapshot, incomingFailed: HomeSummarySnapshot): HomeSummarySnapshot {
  const hasAnyReadyPrev = HOME_TODO_KEYS.some((k) => previous.todos[k].status === 'ready') || HOME_STAT_KEYS.some((k) => previous.stats[k].status === 'ready')
  if (!hasAnyReadyPrev) return incomingFailed
  return {
    ...incomingFailed,
    todos: previous.todos,
    stats: previous.stats,
    updatedAtIso: previous.updatedAtIso,
    snapshotShortRef: previous.snapshotShortRef,
  }
}
