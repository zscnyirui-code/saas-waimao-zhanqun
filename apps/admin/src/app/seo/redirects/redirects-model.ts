// 纯领域模型与重定向图校验器（零客户端标记指令，可安全在 RSC 与客户端组件中复用）：
// 1. 36 位 UUID 确定性脱敏，杜绝原始租户/用户/站点/规则 UUID 进入 DOM；
// 2. 严格源路径与目标路径规范化，拦截危险协议（javascript:/data:/vbscript:/http:）与开放重定向（//、/\、未授权外部域名）；
// 3. 有向函数图校验：自重定向（含查询串同路径死循环）、重复源冲突、任意跳数闭环检测与多跳链式告警归并；
// 4. 批量 CSV / 逐行预检（含批内冲突与批内成环递增校验）与离线路径解析模拟器（保留原始查询参数，零外部请求）。

import type zhMessages from './messages.zh-CN.json'

export type RedirectsMessages = typeof zhMessages

export const REDIRECT_STATUS_CODES = [301, 302] as const
export type RedirectStatusCode = (typeof REDIRECT_STATUS_CODES)[number]

export const MAX_REDIRECT_HOPS = 12
export const DEFAULT_SITE_API_SEGMENT = 'current'

const UUID_EXACT_OR_EMBEDDED_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export type RedirectValidationErrorCode =
  | 'EMPTY_SOURCE'
  | 'EMPTY_TARGET'
  | 'INVALID_SOURCE_PATH'
  | 'INVALID_TARGET_PATH'
  | 'ILLEGAL_PROTOCOL'
  | 'OPEN_REDIRECT'
  | 'INVALID_STATUS_CODE'
  | 'SELF_REDIRECT'
  | 'DUPLICATE_SOURCE'
  | 'CYCLE_DETECTED'

export type BatchRejectReasonCode = RedirectValidationErrorCode | 'MALFORMED_LINE'

export interface RedirectsWorkspaceContext {
  readonly workspaceRef: string
  readonly accountRef: string
  readonly siteRef: string
  readonly apiSiteSegment: string
}

export interface RedirectRuleRecord {
  readonly apiId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly from: string
  readonly to: string
  readonly statusCode: RedirectStatusCode
  readonly updatedAt: string | null
}

export interface AnalyzedRedirectRule extends RedirectRuleRecord {
  readonly finalTarget: string
  readonly hops: number
  readonly chain: readonly string[]
  readonly isMultiHop: boolean
  readonly loopDetected: boolean
}

export interface RedirectGraphAnalysis {
  readonly rules: readonly AnalyzedRedirectRule[]
  readonly totalCount: number
  readonly permanentCount: number
  readonly temporaryCount: number
  readonly multiHopCount: number
}

export interface BatchAcceptedItem {
  readonly lineNumber: number
  readonly rawLine: string
  readonly from: string
  readonly to: string
  readonly statusCode: RedirectStatusCode
  readonly finalTarget: string
  readonly hops: number
  readonly isMultiHop: boolean
}

export interface BatchRejectedItem {
  readonly lineNumber: number
  readonly rawLine: string
  readonly fromRaw: string
  readonly toRaw: string
  readonly statusRaw: string
  readonly reasonCode: BatchRejectReasonCode
  readonly cyclePath?: readonly string[]
}

export interface BatchPreflightReport {
  readonly totalLines: number
  readonly acceptedCount: number
  readonly rejectedCount: number
  readonly warningCount: number
  readonly accepted: readonly BatchAcceptedItem[]
  readonly rejected: readonly BatchRejectedItem[]
}

export interface SimulationHop {
  readonly step: number
  readonly from: string
  readonly to: string
  readonly statusCode: RedirectStatusCode
}

export type RedirectSimulationOutcome =
  | {
      readonly ok: true
      readonly matched: boolean
      readonly inputNormalized: string
      readonly preservedQuery: string
      readonly finalTarget: string
      readonly hopCount: number
      readonly hasMultiHopWarning: boolean
      readonly loopDetected: boolean
      readonly steps: readonly SimulationHop[]
    }
  | {
      readonly ok: false
      readonly errorCode: 'EMPTY_INPUT' | 'ILLEGAL_PROTOCOL' | 'INVALID_URL_OR_PATH'
    }

function stripAsciiControlAndSpace(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code > 0x20 && code !== 0x7f) {
      out += value[i]
    }
  }
  return out
}

function hasAsciiControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

export function containsRawUuid(value: string): boolean {
  return typeof value === 'string' && UUID_TEST_RE.test(value)
}

export function redactRawUuid(value: string, fallbackPrefix = 'REF'): string {
  const prefix = (
    fallbackPrefix
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') || 'REF'
  ).slice(0, 6)
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${prefix}-LOCAL`
  }
  return value.replace(UUID_EXACT_OR_EMBEDDED_RE, (matched) => {
    const tail = matched.replace(/-/g, '').slice(-6).toUpperCase()
    return `${prefix}-${tail}`
  })
}

export function toShortReferenceCode(rawId: string | undefined, prefix: string, seqFallback = 1): string {
  const cleanPrefix = (
    prefix
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') || 'REF'
  ).slice(0, 6)
  const trimmed = (rawId ?? '').trim()
  if (!trimmed) {
    return `${cleanPrefix}-${String(seqFallback).padStart(4, '0')}`
  }
  if (containsRawUuid(trimmed)) {
    const matched = UUID_TEST_RE.exec(trimmed)
    const tail = (matched?.[0] ?? trimmed).replace(/-/g, '').slice(-6).toUpperCase()
    return `${cleanPrefix}-${tail}`
  }
  const upper = trimmed.toUpperCase()
  if (upper.startsWith(`${cleanPrefix}-`) && /^[A-Z0-9_-]{4,24}$/.test(upper)) {
    return upper
  }
  const alnum = upper.replace(/[^A-Z0-9]/g, '').slice(-6)
  return `${cleanPrefix}-${alnum || String(seqFallback).padStart(4, '0')}`
}

export function buildSafeDomKey(shortRef: string, index: number): string {
  const slug = shortRef
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `rdr-${index + 1}-${slug || 'item'}`
}

export function buildDefaultRedirectsContext(input?: { rawTenantId?: string; rawUserId?: string; rawSiteId?: string }): RedirectsWorkspaceContext {
  const workspaceRef = toShortReferenceCode(input?.rawTenantId, 'WSP', 1)
  const accountRef = toShortReferenceCode(input?.rawUserId, 'ACT', 1)
  const siteRef = toShortReferenceCode(input?.rawSiteId || input?.rawTenantId, 'SIT', 1)
  const rawSite = (input?.rawSiteId ?? '').trim()
  const apiSiteSegment = rawSite && !containsRawUuid(rawSite) ? rawSite : DEFAULT_SITE_API_SEGMENT
  return {
    workspaceRef,
    accountRef,
    siteRef,
    apiSiteSegment,
  }
}

export function buildSiteRedirectsUrl(siteId?: string): string {
  const segment = (siteId ?? '').trim() || DEFAULT_SITE_API_SEGMENT
  return `/api/sites/${encodeURIComponent(segment)}/redirects`
}

const DANGEROUS_PROTOCOL_RE = /^(?:javascript|data|vbscript|file|ftp|mailto|tel|blob|about):/i
const INSECURE_HTTP_RE = /^http:/i
const GENERIC_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const VALID_PATHNAME_CHARS_RE = /^\/[A-Za-z0-9._~%/-]*$/
const VALID_QUERY_CHARS_RE = /^[A-Za-z0-9._~%+&=-]*$/

function decodeQueryParamKey(segment: string): string {
  const eqIdx = segment.indexOf('=')
  const rawKey = eqIdx >= 0 ? segment.slice(0, eqIdx) : segment
  try {
    return decodeURIComponent(rawKey.replace(/\+/g, ' '))
  } catch {
    return rawKey
  }
}

export function mergeQueryWithoutOverwritingTarget(target: string, rawIncomingQuery: string): string {
  const cleanIncoming = rawIncomingQuery.startsWith('?') ? rawIncomingQuery.slice(1) : rawIncomingQuery
  if (!cleanIncoming) return target

  const hashIdx = target.indexOf('#')
  const withoutHash = hashIdx >= 0 ? target.slice(0, hashIdx) : target
  const hashSuffix = hashIdx >= 0 ? target.slice(hashIdx) : ''

  const qIdx = withoutHash.indexOf('?')
  const baseTarget = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash
  const existingQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : ''

  const existingSegments = existingQuery ? existingQuery.split('&').filter(Boolean) : []
  const existingKeys = new Set(existingSegments.map(decodeQueryParamKey))
  const appendedSegments = cleanIncoming
    .split('&')
    .filter(Boolean)
    .filter((seg) => !existingKeys.has(decodeQueryParamKey(seg)))

  const merged = [...existingSegments, ...appendedSegments]
  return merged.length > 0 ? `${baseTarget}?${merged.join('&')}${hashSuffix}` : `${baseTarget}${hashSuffix}`
}

export function normalizeSourcePath(
  raw: string,
): { ok: true; path: string } | { ok: false; errorCode: 'EMPTY_SOURCE' | 'ILLEGAL_PROTOCOL' | 'OPEN_REDIRECT' | 'INVALID_SOURCE_PATH' } {
  if (typeof raw !== 'string') {
    return { ok: false, errorCode: 'INVALID_SOURCE_PATH' }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, errorCode: 'EMPTY_SOURCE' }
  }

  const compact = stripAsciiControlAndSpace(trimmed)
  if (DANGEROUS_PROTOCOL_RE.test(compact) || INSECURE_HTTP_RE.test(compact)) {
    return { ok: false, errorCode: 'ILLEGAL_PROTOCOL' }
  }

  if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\')) {
    return { ok: false, errorCode: 'OPEN_REDIRECT' }
  }

  if (!trimmed.startsWith('/') || hasAsciiControlOrSpace(trimmed) || /[\\?#]/.test(trimmed)) {
    return { ok: false, errorCode: 'INVALID_SOURCE_PATH' }
  }

  const segments = trimmed.split('/')
  if (segments.some((seg) => seg === '.' || seg === '..')) {
    return { ok: false, errorCode: 'INVALID_SOURCE_PATH' }
  }

  if (!VALID_PATHNAME_CHARS_RE.test(trimmed)) {
    return { ok: false, errorCode: 'INVALID_SOURCE_PATH' }
  }

  let collapsed = trimmed.replace(/\/{2,}/g, '/')
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    collapsed = collapsed.slice(0, -1)
  }

  return { ok: true, path: collapsed }
}

export function normalizeTargetPath(
  raw: string,
  options?: { allowedHosts?: readonly string[] },
):
  | { ok: true; target: string; internalPath: string | null }
  | { ok: false; errorCode: 'EMPTY_TARGET' | 'ILLEGAL_PROTOCOL' | 'OPEN_REDIRECT' | 'INVALID_TARGET_PATH' } {
  if (typeof raw !== 'string') {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, errorCode: 'EMPTY_TARGET' }
  }

  const compact = stripAsciiControlAndSpace(trimmed)
  if (DANGEROUS_PROTOCOL_RE.test(compact) || INSECURE_HTTP_RE.test(compact)) {
    return { ok: false, errorCode: 'ILLEGAL_PROTOCOL' }
  }

  if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\')) {
    return { ok: false, errorCode: 'OPEN_REDIRECT' }
  }

  if (hasAsciiControlOrSpace(trimmed) || trimmed.includes('\\')) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }

  if (/^https:\/\//i.test(trimmed)) {
    const authoritySegment = trimmed.slice('https://'.length).split('/')[0] ?? ''
    if (authoritySegment.includes('@')) {
      return { ok: false, errorCode: 'OPEN_REDIRECT' }
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(trimmed)
    } catch {
      return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
    }
    if (parsedUrl.username || parsedUrl.password) {
      return { ok: false, errorCode: 'OPEN_REDIRECT' }
    }
    if (parsedUrl.hash) {
      return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
    }

    const allowedSet = new Set((options?.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean))
    const host = parsedUrl.hostname.toLowerCase()
    if (!allowedSet.has(host)) {
      return { ok: false, errorCode: 'OPEN_REDIRECT' }
    }

    const normPathname = normalizeSourcePath(parsedUrl.pathname || '/')
    if (!normPathname.ok) {
      return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
    }
    const rawQuery = parsedUrl.search ? parsedUrl.search.slice(1) : ''
    if (rawQuery && !VALID_QUERY_CHARS_RE.test(rawQuery)) {
      return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
    }

    const portSuffix = parsedUrl.port ? `:${parsedUrl.port}` : ''
    const querySuffix = rawQuery ? `?${rawQuery}` : ''
    return {
      ok: true,
      target: `https://${host}${portSuffix}${normPathname.path}${querySuffix}`,
      internalPath: normPathname.path,
    }
  }

  if (GENERIC_SCHEME_RE.test(compact)) {
    return { ok: false, errorCode: 'ILLEGAL_PROTOCOL' }
  }

  if (!trimmed.startsWith('/') || trimmed.includes('#')) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }

  const queryParts = trimmed.split('?')
  if (queryParts.length > 2) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }
  const rawPathname = queryParts[0] ?? ''
  const rawQuery = queryParts[1]
  const normPathname = normalizeSourcePath(rawPathname)
  if (!normPathname.ok) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }
  if (rawQuery !== undefined && !VALID_QUERY_CHARS_RE.test(rawQuery)) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }

  const target = rawQuery && rawQuery.length > 0 ? `${normPathname.path}?${rawQuery}` : normPathname.path
  return {
    ok: true,
    target,
    internalPath: normPathname.path,
  }
}

export function parseStatusCode(raw: unknown): { ok: true; statusCode: RedirectStatusCode } | { ok: false; errorCode: 'INVALID_STATUS_CODE' } {
  if (raw === 301 || raw === 302) {
    return { ok: true, statusCode: raw }
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '' || trimmed === '301') return { ok: true, statusCode: 301 }
    if (trimmed === '302') return { ok: true, statusCode: 302 }
  }
  if (raw === undefined || raw === null) {
    return { ok: true, statusCode: 301 }
  }
  return { ok: false, errorCode: 'INVALID_STATUS_CODE' }
}

interface InternalEdge {
  readonly from: string
  readonly target: string
  readonly internalPath: string | null
  readonly statusCode: RedirectStatusCode
}

function buildEdgeMap(rules: readonly RedirectRuleRecord[], options?: { allowedHosts?: readonly string[] }): Map<string, InternalEdge> {
  const map = new Map<string, InternalEdge>()
  for (const rule of rules) {
    const normT = normalizeTargetPath(rule.to, options)
    map.set(rule.from, {
      from: rule.from,
      target: normT.ok ? normT.target : rule.to,
      internalPath: normT.ok ? normT.internalPath : rule.to.startsWith('/') ? (rule.to.split('?')[0] ?? rule.to) : null,
      statusCode: rule.statusCode,
    })
  }
  return map
}

function traceForwardFrom(
  startFrom: string,
  edgeMap: ReadonlyMap<string, InternalEdge>,
): {
  readonly finalTarget: string
  readonly hops: number
  readonly chain: readonly string[]
  readonly loopDetected: boolean
  readonly cyclePath?: readonly string[]
} {
  const visited: string[] = [startFrom]
  const pathTrack: string[] = [startFrom]
  const seen = new Set<string>([startFrom])
  let currentPath: string | null = startFrom
  let finalTarget = startFrom
  let hops = 0

  while (currentPath !== null && hops < MAX_REDIRECT_HOPS) {
    const edge = edgeMap.get(currentPath)
    if (!edge) break
    hops += 1
    finalTarget = edge.target
    const nextLookup = edge.internalPath
    if (!nextLookup) {
      visited.push(edge.target)
      break
    }
    if (seen.has(nextLookup)) {
      const cycleStart = pathTrack.indexOf(nextLookup)
      const cyclePath = [...pathTrack.slice(Math.max(cycleStart, 0)), nextLookup]
      return {
        finalTarget,
        hops,
        chain: [...visited, nextLookup],
        loopDetected: true,
        cyclePath,
      }
    }
    visited.push(edge.target)
    pathTrack.push(nextLookup)
    seen.add(nextLookup)
    currentPath = nextLookup
  }

  return {
    finalTarget,
    hops,
    chain: visited,
    loopDetected: false,
  }
}

export function validateRedirectCandidate(
  input: {
    from: string
    to: string
    statusCode?: unknown
    editingSafeKey?: string | null
  },
  existingRules: readonly RedirectRuleRecord[],
  options?: { allowedHosts?: readonly string[] },
):
  | {
      ok: true
      from: string
      to: string
      statusCode: RedirectStatusCode
      finalTarget: string
      hops: number
      chain: readonly string[]
      createsMultiHopChain: boolean
    }
  | {
      ok: false
      errorCode: RedirectValidationErrorCode
      field: 'from' | 'to' | 'statusCode'
      cyclePath?: readonly string[]
    } {
  const normFromRes = normalizeSourcePath(input.from)
  if (!normFromRes.ok) {
    return { ok: false, errorCode: normFromRes.errorCode, field: 'from' }
  }

  const normToRes = normalizeTargetPath(input.to, options)
  if (!normToRes.ok) {
    return { ok: false, errorCode: normToRes.errorCode, field: 'to' }
  }

  const statusRes = parseStatusCode(input.statusCode)
  if (!statusRes.ok) {
    return { ok: false, errorCode: statusRes.errorCode, field: 'statusCode' }
  }

  const normFrom = normFromRes.path
  const normTo = normToRes.target
  const internalTargetPath = normToRes.internalPath

  if (normFrom === normTo || (internalTargetPath !== null && normFrom === internalTargetPath)) {
    return { ok: false, errorCode: 'SELF_REDIRECT', field: 'to' }
  }

  const duplicate = existingRules.some((rule) => rule.safeKey !== (input.editingSafeKey ?? null) && rule.from === normFrom)
  if (duplicate) {
    return { ok: false, errorCode: 'DUPLICATE_SOURCE', field: 'from' }
  }

  const candidateRules = existingRules.filter((rule) => rule.safeKey !== (input.editingSafeKey ?? null))
  const edgeMap = buildEdgeMap(candidateRules, options)
  edgeMap.set(normFrom, {
    from: normFrom,
    target: normTo,
    internalPath: internalTargetPath,
    statusCode: statusRes.statusCode,
  })

  const forward = traceForwardFrom(normFrom, edgeMap)
  if (forward.loopDetected) {
    return {
      ok: false,
      errorCode: 'CYCLE_DETECTED',
      field: 'to',
      cyclePath: forward.cyclePath,
    }
  }

  let hasUpstreamPointingHere = false
  for (const edge of edgeMap.values()) {
    if (edge.from !== normFrom && edge.internalPath === normFrom) {
      hasUpstreamPointingHere = true
      break
    }
  }

  return {
    ok: true,
    from: normFrom,
    to: normTo,
    statusCode: statusRes.statusCode,
    finalTarget: forward.finalTarget,
    hops: forward.hops,
    chain: forward.chain,
    createsMultiHopChain: forward.hops >= 2 || hasUpstreamPointingHere,
  }
}

export function analyzeRedirectGraph(rules: readonly RedirectRuleRecord[], options?: { allowedHosts?: readonly string[] }): RedirectGraphAnalysis {
  const edgeMap = buildEdgeMap(rules, options)
  let permanentCount = 0
  let temporaryCount = 0
  let multiHopCount = 0

  const analyzed: AnalyzedRedirectRule[] = rules.map((rule) => {
    if (rule.statusCode === 302) temporaryCount += 1
    else permanentCount += 1

    const trace = traceForwardFrom(rule.from, edgeMap)
    const isMultiHop = trace.hops >= 2
    if (isMultiHop) multiHopCount += 1

    return {
      ...rule,
      finalTarget: trace.finalTarget,
      hops: trace.hops,
      chain: trace.chain,
      isMultiHop,
      loopDetected: trace.loopDetected,
    }
  })

  return {
    rules: analyzed,
    totalCount: analyzed.length,
    permanentCount,
    temporaryCount,
    multiHopCount,
  }
}

const HEADER_FIRST_COL_SET = new Set(['from', 'source', 'legacy', 'old', 'old_path', 'source_path', '源路径', '旧路径', '旧网址'])

function parseBatchRowColumns(line: string): string[] {
  const trimmed = line.trim()
  if (trimmed.includes(',') || trimmed.includes(';')) {
    const delimiter = trimmed.includes(',') ? ',' : ';'
    const cols: string[] = []
    let current = ''
    let inQuotes = false
    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed[i]
      if (ch === '"') {
        if (inQuotes && trimmed[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          inQuotes = !inQuotes
        }
      } else if (ch === delimiter && !inQuotes) {
        cols.push(current.trim())
        current = ''
      } else {
        current += ch
      }
    }
    cols.push(current.trim())
    return cols
  }

  if (trimmed.includes('->')) {
    const [left = '', rightPart = ''] = trimmed.split('->')
    const rightTokens = rightPart.trim().split(/\s+/).filter(Boolean)
    if (rightTokens.length >= 2) {
      return [left.trim(), rightTokens[0] ?? '', rightTokens[1] ?? '']
    }
    return [left.trim(), rightPart.trim()]
  }

  return trimmed.split(/\s+/).filter(Boolean)
}

export function preflightBatchRedirects(
  rawText: string,
  existingRules: readonly RedirectRuleRecord[],
  options?: { allowedHosts?: readonly string[] },
): BatchPreflightReport {
  const lines = String(rawText ?? '').split(/\r?\n/)
  const workingRules: RedirectRuleRecord[] = [...existingRules]
  const stagedAccepted: {
    readonly lineNumber: number
    readonly rawLine: string
    readonly safeKey: string
    readonly from: string
    readonly to: string
    readonly statusCode: RedirectStatusCode
  }[] = []
  const rejected: BatchRejectedItem[] = []

  let totalCandidateLines = 0
  let nonEmptySeen = 0

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? ''
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }

    const cols = parseBatchRowColumns(trimmed)
    const firstColLower = (cols[0] ?? '').trim().toLowerCase()
    if (nonEmptySeen === 0 && !firstColLower.startsWith('/') && HEADER_FIRST_COL_SET.has(firstColLower)) {
      nonEmptySeen += 1
      continue
    }
    nonEmptySeen += 1
    totalCandidateLines += 1

    const lineNumber = idx + 1
    if (cols.length < 2 || cols.length > 3) {
      rejected.push({
        lineNumber,
        rawLine: trimmed,
        fromRaw: cols[0] ?? '',
        toRaw: cols[1] ?? '',
        statusRaw: cols[2] ?? '',
        reasonCode: 'MALFORMED_LINE',
      })
      continue
    }

    const fromRaw = cols[0] ?? ''
    const toRaw = cols[1] ?? ''
    const statusRaw = cols[2] ?? ''

    const check = validateRedirectCandidate(
      {
        from: fromRaw,
        to: toRaw,
        statusCode: statusRaw === '' ? 301 : statusRaw,
      },
      workingRules,
      options,
    )

    if (!check.ok) {
      rejected.push({
        lineNumber,
        rawLine: trimmed,
        fromRaw,
        toRaw,
        statusRaw,
        reasonCode: check.errorCode,
        cyclePath: check.cyclePath,
      })
      continue
    }

    const syntheticSafeKey = `batch-line-${lineNumber}`
    const syntheticRule: RedirectRuleRecord = {
      apiId: syntheticSafeKey,
      safeKey: syntheticSafeKey,
      shortRef: toShortReferenceCode(syntheticSafeKey, 'BTH', lineNumber),
      from: check.from,
      to: check.to,
      statusCode: check.statusCode,
      updatedAt: null,
    }
    workingRules.push(syntheticRule)
    stagedAccepted.push({
      lineNumber,
      rawLine: trimmed,
      safeKey: syntheticSafeKey,
      from: check.from,
      to: check.to,
      statusCode: check.statusCode,
    })
  }

  const finalGraph = analyzeRedirectGraph(workingRules, options)
  const analyzedBySafeKey = new Map(finalGraph.rules.map((r) => [r.safeKey, r]))

  let warningCount = 0
  const accepted: BatchAcceptedItem[] = stagedAccepted.map((item) => {
    const analyzed = analyzedBySafeKey.get(item.safeKey)
    const hops = analyzed?.hops ?? 1
    const finalTarget = analyzed?.finalTarget ?? item.to
    const isMultiHop = analyzed?.isMultiHop ?? hops >= 2
    if (isMultiHop) warningCount += 1
    return {
      lineNumber: item.lineNumber,
      rawLine: item.rawLine,
      from: item.from,
      to: item.to,
      statusCode: item.statusCode,
      finalTarget,
      hops,
      isMultiHop,
    }
  })

  return {
    totalLines: totalCandidateLines,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    warningCount,
    accepted,
    rejected,
  }
}

export function simulateRedirectResolution(
  rawInput: string,
  rules: readonly RedirectRuleRecord[],
  options?: { allowedHosts?: readonly string[] },
): RedirectSimulationOutcome {
  if (typeof rawInput !== 'string' || rawInput.trim().length === 0) {
    return { ok: false, errorCode: 'EMPTY_INPUT' }
  }
  const trimmed = rawInput.trim()
  const compact = stripAsciiControlAndSpace(trimmed)
  if (DANGEROUS_PROTOCOL_RE.test(compact)) {
    return { ok: false, errorCode: 'ILLEGAL_PROTOCOL' }
  }

  let extractedPathname = ''
  let preservedQuery = ''

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      extractedPathname = parsed.pathname || '/'
      preservedQuery = parsed.search || ''
    } catch {
      return { ok: false, errorCode: 'INVALID_URL_OR_PATH' }
    }
  } else if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    const hashStripped = trimmed.split('#')[0] ?? ''
    const qIdx = hashStripped.indexOf('?')
    if (qIdx >= 0) {
      extractedPathname = hashStripped.slice(0, qIdx)
      const q = hashStripped.slice(qIdx + 1)
      if (!VALID_QUERY_CHARS_RE.test(q)) {
        return { ok: false, errorCode: 'INVALID_URL_OR_PATH' }
      }
      preservedQuery = q ? `?${q}` : ''
    } else {
      extractedPathname = hashStripped
    }
  } else if (GENERIC_SCHEME_RE.test(compact)) {
    return { ok: false, errorCode: 'ILLEGAL_PROTOCOL' }
  } else {
    return { ok: false, errorCode: 'INVALID_URL_OR_PATH' }
  }

  const normStart = normalizeSourcePath(extractedPathname)
  if (!normStart.ok) {
    return { ok: false, errorCode: normStart.errorCode === 'ILLEGAL_PROTOCOL' ? 'ILLEGAL_PROTOCOL' : 'INVALID_URL_OR_PATH' }
  }

  const edgeMap = buildEdgeMap(rules, options)
  const startPath = normStart.path
  const seen = new Set<string>([startPath])
  const steps: SimulationHop[] = []
  let currentPath: string | null = startPath
  let resolvedTarget = startPath
  let loopDetected = false

  while (currentPath !== null && steps.length < MAX_REDIRECT_HOPS) {
    const edge = edgeMap.get(currentPath)
    if (!edge) break
    steps.push({
      step: steps.length + 1,
      from: edge.from,
      to: edge.target,
      statusCode: edge.statusCode,
    })
    resolvedTarget = edge.target
    const nextPath = edge.internalPath
    if (!nextPath) break
    if (seen.has(nextPath)) {
      loopDetected = true
      break
    }
    seen.add(nextPath)
    currentPath = nextPath
  }

  const finalTarget = mergeQueryWithoutOverwritingTarget(resolvedTarget, preservedQuery)

  return {
    ok: true,
    matched: steps.length > 0,
    inputNormalized: startPath,
    preservedQuery,
    finalTarget,
    hopCount: steps.length,
    hasMultiHopWarning: steps.length >= 2,
    loopDetected,
    steps,
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

export function createClientRedirectRecord(
  input: {
    readonly apiId?: string
    readonly from: string
    readonly to: string
    readonly statusCode: RedirectStatusCode
    readonly updatedAt?: string | null
  },
  seqIndex: number,
): RedirectRuleRecord {
  const apiId = (input.apiId ?? '').trim() || `local-rule-${seqIndex}`
  const shortRef = toShortReferenceCode(apiId, 'RDR', seqIndex)
  const safeKey = buildSafeDomKey(shortRef, seqIndex)
  return {
    apiId,
    safeKey,
    shortRef,
    from: input.from,
    to: input.to,
    statusCode: input.statusCode,
    updatedAt: typeof input.updatedAt === 'string' ? redactRawUuid(input.updatedAt, 'TS') : null,
  }
}

export function parseRedirectsListPayload(payload: unknown): { ok: true; rules: RedirectRuleRecord[]; allowedHosts: string[] } | { ok: false } {
  let rawItems: unknown[] | null = null
  let rawAllowedHosts: unknown = null

  if (Array.isArray(payload)) {
    rawItems = payload
  } else if (isPlainObject(payload)) {
    const container = isPlainObject(payload.data) ? payload.data : payload
    rawAllowedHosts = container.allowedHosts ?? payload.allowedHosts
    if (Array.isArray(container.rules)) {
      rawItems = container.rules
    } else if (Array.isArray(container.items)) {
      rawItems = container.items
    } else if (Array.isArray(container.redirects)) {
      rawItems = container.redirects
    } else if (isPlainObject(container.redirectMap)) {
      rawItems = Object.entries(container.redirectMap).map(([from, targetVal]) => {
        if (typeof targetVal === 'string') {
          return { from, to: targetVal, statusCode: 301 }
        }
        if (isPlainObject(targetVal)) {
          return { from, to: targetVal.to ?? targetVal.target, statusCode: targetVal.statusCode ?? targetVal.status ?? 301 }
        }
        return null
      })
    } else if (container.rules !== undefined || container.items !== undefined || container.redirects !== undefined || container.redirectMap !== undefined) {
      return { ok: false }
    } else {
      rawItems = []
    }
  } else {
    return { ok: false }
  }

  const allowedHosts: string[] = Array.isArray(rawAllowedHosts)
    ? rawAllowedHosts.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((h) => h.trim().toLowerCase())
    : []

  const rules: RedirectRuleRecord[] = []
  const seenSources = new Set<string>()

  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i]
    if (!isPlainObject(item)) continue
    const rawFrom =
      typeof item.from === 'string' ? item.from : typeof item.source === 'string' ? item.source : typeof item.fromPath === 'string' ? item.fromPath : ''
    const rawTo = typeof item.to === 'string' ? item.to : typeof item.target === 'string' ? item.target : typeof item.toPath === 'string' ? item.toPath : ''
    const normFrom = normalizeSourcePath(rawFrom)
    const normTo = normalizeTargetPath(rawTo, { allowedHosts })
    const parsedCode = parseStatusCode(item.statusCode ?? item.status ?? 301)

    if (!normFrom.ok || !normTo.ok || !parsedCode.ok) continue
    if (seenSources.has(normFrom.path)) continue
    if (normFrom.path === normTo.target || (normTo.internalPath !== null && normFrom.path === normTo.internalPath)) continue

    seenSources.add(normFrom.path)
    const rawId = typeof item.id === 'string' ? item.id : typeof item.ruleId === 'string' ? item.ruleId : `srv-${i + 1}`
    rules.push(
      createClientRedirectRecord(
        {
          apiId: rawId,
          from: normFrom.path,
          to: normTo.target,
          statusCode: parsedCode.statusCode,
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
        },
        rules.length + 1,
      ),
    )
  }

  return { ok: true, rules, allowedHosts }
}

export function formatRedirectValidationError(copy: RedirectsMessages['errors'], errorCode: BatchRejectReasonCode, cyclePath?: readonly string[]): string {
  if (errorCode === 'CYCLE_DETECTED') {
    const cycleStr = cyclePath && cyclePath.length > 0 ? cyclePath.join(' → ') : 'A → B → A'
    return copy.CYCLE_DETECTED.replace('{cycle}', cycleStr)
  }
  return copy[errorCode]
}
