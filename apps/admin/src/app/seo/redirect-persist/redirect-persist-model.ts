// 纯领域模型：站点 301 重定向持久化校验、成环图检测、编译映射解析与 36 位 UUID 脱敏（零客户端指令，RSC 与客户端通用）。

import type zhMessages from './messages.zh-CN.json'

export type RedirectPersistMessages = typeof zhMessages

export const DEFAULT_SITE_API_SEGMENT = 'current'
export const MAX_REDIRECT_HOPS = 12

const UUID_EXACT_OR_EMBEDDED_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export type RedirectPersistValidationErrorCode =
  | 'EMPTY_SOURCE'
  | 'EMPTY_TARGET'
  | 'INVALID_SOURCE_PATH'
  | 'INVALID_TARGET_PATH'
  | 'ILLEGAL_PROTOCOL'
  | 'OPEN_REDIRECT'
  | 'SELF_REDIRECT'
  | 'DUPLICATE_SOURCE'
  | 'CYCLE_DETECTED'

export interface RedirectPersistContext {
  readonly workspaceRef: string
  readonly accountRef: string
  readonly siteRef: string
  readonly apiSiteSegment: string
}

export interface PersistedRedirectRule {
  readonly apiId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly from: string
  readonly to: string
  readonly statusCode: 301
  readonly updatedAt: string | null
}

export interface AnalyzedPersistedRedirectRule extends PersistedRedirectRule {
  readonly finalTarget: string
  readonly hops: number
  readonly chain: readonly string[]
  readonly isMultiHop: boolean
  readonly loopDetected: boolean
}

export interface CompiledRedirectEntry {
  readonly from: string
  readonly directTo: string
  readonly location: string
  readonly status: 301
  readonly hops: number
}

export type CompiledRedirectMap = ReadonlyMap<string, CompiledRedirectEntry>

export type Redirect301Resolution =
  | {
      readonly matched: true
      readonly status: 301
      readonly location: string
      readonly sourcePath: string
      readonly hops: number
    }
  | {
      readonly matched: false
      readonly status: null
      readonly location: null
      readonly sourcePath: string
      readonly hops: 0
    }

export type StructuredDataRuleId = 'organization' | 'website' | 'breadcrumb' | 'product' | 'article'

export interface StructuredDataRuleItem {
  readonly id: StructuredDataRuleId
  readonly schemaType: string
  readonly offersOmittedOnPrivatePrice: boolean
}

export const STRUCTURED_DATA_RULES: readonly StructuredDataRuleItem[] = [
  { id: 'organization', schemaType: 'Organization', offersOmittedOnPrivatePrice: false },
  { id: 'website', schemaType: 'WebSite', offersOmittedOnPrivatePrice: false },
  { id: 'breadcrumb', schemaType: 'BreadcrumbList', offersOmittedOnPrivatePrice: false },
  { id: 'product', schemaType: 'Product', offersOmittedOnPrivatePrice: true },
  { id: 'article', schemaType: 'Article', offersOmittedOnPrivatePrice: false },
] as const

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
  return `persist-rdr-${index + 1}-${slug || 'item'}`
}

export function sanitizeTimestampDisplay(rawTimestamp: string | null | undefined): string | null {
  if (typeof rawTimestamp !== 'string') return null
  const trimmed = rawTimestamp.trim()
  if (!trimmed) return null
  const parsedMs = Date.parse(trimmed)
  if (!Number.isNaN(parsedMs)) {
    return new Date(parsedMs)
      .toISOString()
      .replace('T', ' ')
      .replace(/\.\d{3}Z$/, ' UTC')
      .replace(/Z$/, ' UTC')
  }
  return redactRawUuid(trimmed, 'TS').slice(0, 48)
}

export function buildDefaultRedirectPersistContext(input?: { rawTenantId?: string; rawUserId?: string; rawSiteId?: string }): RedirectPersistContext {
  const workspaceRef = toShortReferenceCode(input?.rawTenantId, 'WSP', 1)
  const accountRef = toShortReferenceCode(input?.rawUserId, 'ACT', 1)
  const siteRef = toShortReferenceCode(input?.rawSiteId || input?.rawTenantId, 'SIT', 1)
  const apiSiteSegment = (input?.rawSiteId ?? '').trim() || DEFAULT_SITE_API_SEGMENT
  return {
    workspaceRef,
    accountRef,
    siteRef,
    apiSiteSegment,
  }
}

export function buildMerchantSiteRedirectsUrl(siteId?: string): string {
  const segment = (siteId ?? '').trim() || DEFAULT_SITE_API_SEGMENT
  return `/api/merchant/sites/${encodeURIComponent(segment)}/redirects`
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

function mergeQueryWithoutOverwritingTarget(target: string, rawIncomingQuery: string): string {
  const cleanIncoming = rawIncomingQuery.startsWith('?') ? rawIncomingQuery.slice(1) : rawIncomingQuery
  if (!cleanIncoming) return target

  const qIdx = target.indexOf('?')
  const baseTarget = qIdx >= 0 ? target.slice(0, qIdx) : target
  const existingQuery = qIdx >= 0 ? target.slice(qIdx + 1) : ''

  const existingSegments = existingQuery ? existingQuery.split('&').filter(Boolean) : []
  const existingKeys = new Set(existingSegments.map(decodeQueryParamKey))
  const appendedSegments = cleanIncoming
    .split('&')
    .filter(Boolean)
    .filter((seg) => !existingKeys.has(decodeQueryParamKey(seg)))

  const merged = [...existingSegments, ...appendedSegments]
  return merged.length > 0 ? `${baseTarget}?${merged.join('&')}` : baseTarget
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

  if (hasAsciiControlOrSpace(trimmed)) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }

  if (/^https:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      const host = parsed.hostname.toLowerCase()
      const allowSet = new Set((options?.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean))
      if (!allowSet.has(host)) {
        return { ok: false, errorCode: 'OPEN_REDIRECT' }
      }
      const segments = parsed.pathname.split('/')
      if (segments.some((seg) => seg === '.' || seg === '..')) {
        return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
      }
      let normPath = parsed.pathname.replace(/\/{2,}/g, '/') || '/'
      if (normPath.length > 1 && normPath.endsWith('/')) {
        normPath = normPath.slice(0, -1)
      }
      return {
        ok: true,
        target: `${parsed.origin}${normPath}${parsed.search}`,
        internalPath: null,
      }
    } catch {
      return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
    }
  }

  if (GENERIC_SCHEME_RE.test(compact)) {
    return { ok: false, errorCode: 'ILLEGAL_PROTOCOL' }
  }

  if (!trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('#')) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }

  const qIndex = trimmed.indexOf('?')
  const rawPathname = qIndex >= 0 ? trimmed.slice(0, qIndex) : trimmed
  const rawQuery = qIndex >= 0 ? trimmed.slice(qIndex + 1) : ''

  const segments = rawPathname.split('/')
  if (segments.some((seg) => seg === '.' || seg === '..')) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }

  if (!VALID_PATHNAME_CHARS_RE.test(rawPathname)) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }
  if (qIndex >= 0 && (rawQuery.length === 0 || !VALID_QUERY_CHARS_RE.test(rawQuery))) {
    return { ok: false, errorCode: 'INVALID_TARGET_PATH' }
  }

  let collapsedPath = rawPathname.replace(/\/{2,}/g, '/')
  if (collapsedPath.length > 1 && collapsedPath.endsWith('/')) {
    collapsedPath = collapsedPath.slice(0, -1)
  }

  const target = qIndex >= 0 ? `${collapsedPath}?${rawQuery}` : collapsedPath
  return { ok: true, target, internalPath: collapsedPath }
}

export function createPersistedRedirectRecord(
  input: { apiId?: string; from: string; to: string; updatedAt?: string | null },
  index: number,
): PersistedRedirectRule {
  const apiId = (input.apiId ?? '').trim() || `client-${index}`
  const shortRef = toShortReferenceCode(apiId, 'RDR', index)
  const safeKey = buildSafeDomKey(shortRef, index)
  return {
    apiId,
    safeKey,
    shortRef,
    from: input.from,
    to: input.to,
    statusCode: 301,
    updatedAt: sanitizeTimestampDisplay(input.updatedAt),
  }
}

export function validateRedirectPersistCandidate(
  input: { from: string; to: string; editingSafeKey?: string | null },
  existingRules: readonly PersistedRedirectRule[],
  options?: { allowedHosts?: readonly string[] },
):
  | { ok: true; from: string; to: string; statusCode: 301 }
  | { ok: false; field: 'from' | 'to'; errorCode: RedirectPersistValidationErrorCode; cyclePath?: readonly string[] } {
  const normFrom = normalizeSourcePath(input.from)
  if (!normFrom.ok) {
    return { ok: false, field: 'from', errorCode: normFrom.errorCode }
  }

  const normTo = normalizeTargetPath(input.to, options)
  if (!normTo.ok) {
    return { ok: false, field: 'to', errorCode: normTo.errorCode }
  }

  if (normTo.internalPath !== null && normTo.internalPath === normFrom.path) {
    return { ok: false, field: 'to', errorCode: 'SELF_REDIRECT' }
  }

  const editingKey = input.editingSafeKey ?? null
  const activePeers = existingRules.filter((r) => r.safeKey !== editingKey)

  if (activePeers.some((r) => r.from === normFrom.path)) {
    return { ok: false, field: 'from', errorCode: 'DUPLICATE_SOURCE' }
  }

  if (normTo.internalPath !== null) {
    const adjacency = new Map<string, string>()
    for (const peer of activePeers) {
      const peerTarget = normalizeTargetPath(peer.to, options)
      if (peerTarget.ok && peerTarget.internalPath !== null) {
        adjacency.set(peer.from, peerTarget.internalPath)
      }
    }

    const chain: string[] = [normFrom.path]
    const visitedIndex = new Map<string, number>([[normFrom.path, 0]])
    let current: string | null = normTo.internalPath
    let steps = 0

    while (current !== null && steps <= MAX_REDIRECT_HOPS + activePeers.length + 2) {
      chain.push(current)
      if (current === normFrom.path) {
        return { ok: false, field: 'to', errorCode: 'CYCLE_DETECTED', cyclePath: chain }
      }
      const prevIdx = visitedIndex.get(current)
      if (prevIdx !== undefined) {
        return { ok: false, field: 'to', errorCode: 'CYCLE_DETECTED', cyclePath: chain.slice(prevIdx) }
      }
      visitedIndex.set(current, chain.length - 1)
      current = adjacency.get(current) ?? null
      steps += 1
    }
  }

  return {
    ok: true,
    from: normFrom.path,
    to: normTo.target,
    statusCode: 301,
  }
}

export function formatPersistValidationError(
  errorsCopy: RedirectPersistMessages['errors'],
  code: RedirectPersistValidationErrorCode,
  cyclePath?: readonly string[],
): string {
  if (code === 'CYCLE_DETECTED') {
    const formattedCycle = (cyclePath ?? []).map((seg) => redactRawUuid(seg, 'PATH')).join(' → ')
    return errorsCopy.CYCLE_DETECTED.replace('{cycle}', formattedCycle || '...')
  }
  return errorsCopy[code]
}

export function analyzePersistedRedirectGraph(
  rules: readonly PersistedRedirectRule[],
  options?: { allowedHosts?: readonly string[] },
): {
  readonly rules: readonly AnalyzedPersistedRedirectRule[]
  readonly totalCount: number
  readonly multiHopCount: number
} {
  const edgeMap = new Map<string, { directTo: string; internalPath: string | null }>()
  for (const rule of rules) {
    const parsedTarget = normalizeTargetPath(rule.to, options)
    edgeMap.set(rule.from, {
      directTo: parsedTarget.ok ? parsedTarget.target : rule.to,
      internalPath: parsedTarget.ok ? parsedTarget.internalPath : null,
    })
  }

  let multiHopCount = 0
  const analyzed: AnalyzedPersistedRedirectRule[] = rules.map((rule) => {
    const firstEdge = edgeMap.get(rule.from)
    if (!firstEdge || firstEdge.internalPath === null) {
      return {
        ...rule,
        finalTarget: rule.to,
        hops: 1,
        chain: [rule.from, rule.to],
        isMultiHop: false,
        loopDetected: false,
      }
    }

    const chain: string[] = [rule.from, firstEdge.directTo]
    const seen = new Set<string>([rule.from])
    let hops = 1
    let finalTarget = firstEdge.directTo
    let cursor: string | null = firstEdge.internalPath
    let loopDetected = false

    while (cursor !== null) {
      if (seen.has(cursor) || hops >= MAX_REDIRECT_HOPS) {
        loopDetected = true
        break
      }
      seen.add(cursor)
      const nextEdge = edgeMap.get(cursor)
      if (!nextEdge) break
      hops += 1
      finalTarget = nextEdge.directTo
      chain.push(nextEdge.directTo)
      cursor = nextEdge.internalPath
    }

    const isMultiHop = !loopDetected && hops > 1
    if (isMultiHop) multiHopCount += 1

    return {
      ...rule,
      finalTarget,
      hops,
      chain,
      isMultiHop,
      loopDetected,
    }
  })

  return {
    rules: analyzed,
    totalCount: analyzed.length,
    multiHopCount,
  }
}

export function compileRedirectMap(
  rules: readonly { readonly from: string; readonly to: string; readonly statusCode?: number }[],
  options?: { allowedHosts?: readonly string[] },
): CompiledRedirectMap {
  const normalizedEdges = new Map<string, { directTo: string; internalPath: string | null }>()

  for (const item of rules) {
    if (item.statusCode !== undefined && item.statusCode !== 301) continue
    const normFrom = normalizeSourcePath(item.from)
    const normTo = normalizeTargetPath(item.to, options)
    if (!normFrom.ok || !normTo.ok) continue
    if (normTo.internalPath !== null && normTo.internalPath === normFrom.path) continue
    if (!normalizedEdges.has(normFrom.path)) {
      normalizedEdges.set(normFrom.path, {
        directTo: normTo.target,
        internalPath: normTo.internalPath,
      })
    }
  }

  const compiled = new Map<string, CompiledRedirectEntry>()

  for (const [fromPath, firstEdge] of normalizedEdges.entries()) {
    const seen = new Set<string>([fromPath])
    let hops = 1
    let terminalLocation = firstEdge.directTo
    let cursor: string | null = firstEdge.internalPath
    let cyclic = false

    while (cursor !== null) {
      if (seen.has(cursor) || hops >= MAX_REDIRECT_HOPS) {
        cyclic = true
        break
      }
      seen.add(cursor)
      const nextEdge = normalizedEdges.get(cursor)
      if (!nextEdge) break
      hops += 1
      terminalLocation = nextEdge.directTo
      cursor = nextEdge.internalPath
    }

    if (!cyclic) {
      compiled.set(fromPath, {
        from: fromPath,
        directTo: firstEdge.directTo,
        location: terminalLocation,
        status: 301,
        hops,
      })
    }
  }

  return compiled
}

export function resolveRedirect301(redirectMap: CompiledRedirectMap, requestPathOrUrl: string): Redirect301Resolution {
  if (typeof requestPathOrUrl !== 'string') {
    return { matched: false, status: null, location: null, sourcePath: '', hops: 0 }
  }
  const trimmed = requestPathOrUrl.trim()
  if (!trimmed) {
    return { matched: false, status: null, location: null, sourcePath: '', hops: 0 }
  }

  const compact = stripAsciiControlAndSpace(trimmed)
  if (DANGEROUS_PROTOCOL_RE.test(compact)) {
    return { matched: false, status: null, location: null, sourcePath: '', hops: 0 }
  }

  let rawPathname = ''
  let incomingQuery = ''

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      rawPathname = parsed.pathname || '/'
      incomingQuery = parsed.search.startsWith('?') ? parsed.search.slice(1) : ''
    } catch {
      return { matched: false, status: null, location: null, sourcePath: '', hops: 0 }
    }
  } else if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    const withoutHash = trimmed.split('#')[0] ?? ''
    const qIdx = withoutHash.indexOf('?')
    rawPathname = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash
    incomingQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : ''
  } else {
    return { matched: false, status: null, location: null, sourcePath: '', hops: 0 }
  }

  let normalizedPath = rawPathname.replace(/\/{2,}/g, '/') || '/'
  if (normalizedPath.length > 1 && normalizedPath.endsWith('/')) {
    normalizedPath = normalizedPath.slice(0, -1)
  }

  const hit = redirectMap.get(normalizedPath)
  if (!hit) {
    return {
      matched: false,
      status: null,
      location: null,
      sourcePath: normalizedPath,
      hops: 0,
    }
  }

  const cleanQuery = incomingQuery && VALID_QUERY_CHARS_RE.test(incomingQuery) ? incomingQuery : ''
  const location = cleanQuery ? mergeQueryWithoutOverwritingTarget(hit.location, cleanQuery) : hit.location

  return {
    matched: true,
    status: 301,
    location,
    sourcePath: normalizedPath,
    hops: hit.hops,
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function parsePersistedRedirectsPayload(
  payload: unknown,
): { ok: true; rules: PersistedRedirectRule[]; updatedAt: string | null; allowedHosts: string[] } | { ok: false } {
  const rootObj = asRecord(payload)
  if (!rootObj && !Array.isArray(payload)) {
    return { ok: false }
  }

  const nestedData = rootObj ? asRecord(rootObj.data) : null
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(rootObj?.rules)
      ? rootObj.rules
      : Array.isArray(rootObj?.redirects)
        ? rootObj.redirects
        : Array.isArray(rootObj?.items)
          ? rootObj.items
          : Array.isArray(nestedData?.rules)
            ? nestedData.rules
            : null

  if (!rawList) {
    return { ok: false }
  }

  const rawHosts = Array.isArray(rootObj?.allowedHosts) ? rootObj.allowedHosts : Array.isArray(nestedData?.allowedHosts) ? nestedData.allowedHosts : []
  const allowedHosts = rawHosts.filter((h): h is string => typeof h === 'string' && h.trim().length > 0).map((h) => h.trim().toLowerCase())

  const seenSources = new Set<string>()
  const rules: PersistedRedirectRule[] = []
  let latestRuleUpdatedAt: string | null = null

  for (let i = 0; i < rawList.length; i += 1) {
    const row = asRecord(rawList[i])
    if (!row) continue

    const rawFrom =
      typeof row.from === 'string'
        ? row.from
        : typeof row.source === 'string'
          ? row.source
          : typeof row.fromPath === 'string'
            ? row.fromPath
            : typeof row.oldPath === 'string'
              ? row.oldPath
              : ''
    const rawTo =
      typeof row.to === 'string'
        ? row.to
        : typeof row.target === 'string'
          ? row.target
          : typeof row.toPath === 'string'
            ? row.toPath
            : typeof row.newPath === 'string'
              ? row.newPath
              : ''

    const normFrom = normalizeSourcePath(rawFrom)
    const normTo = normalizeTargetPath(rawTo, { allowedHosts })
    if (!normFrom.ok || !normTo.ok) continue
    if (normTo.internalPath !== null && normTo.internalPath === normFrom.path) continue
    if (seenSources.has(normFrom.path)) continue
    seenSources.add(normFrom.path)

    const rawId = typeof row.id === 'string' ? row.id : typeof row.ruleId === 'string' ? row.ruleId : `srv-${i + 1}`
    const rowUpdated = typeof row.updatedAt === 'string' ? row.updatedAt : null
    if (rowUpdated && !latestRuleUpdatedAt) latestRuleUpdatedAt = rowUpdated

    rules.push(
      createPersistedRedirectRecord(
        {
          apiId: rawId,
          from: normFrom.path,
          to: normTo.target,
          updatedAt: rowUpdated,
        },
        rules.length + 1,
      ),
    )
  }

  const rawTopUpdated =
    typeof rootObj?.updatedAt === 'string' ? rootObj.updatedAt : typeof nestedData?.updatedAt === 'string' ? nestedData.updatedAt : latestRuleUpdatedAt

  return {
    ok: true,
    rules,
    updatedAt: sanitizeTimestampDisplay(rawTopUpdated),
    allowedHosts,
  }
}

export function parseServerLoopRejection(
  status: number,
  payload: unknown,
): { isLoopError: true; cyclePath: readonly string[] | null; serverCode: string } | { isLoopError: false } {
  const obj = asRecord(payload)
  const details = obj ? asRecord(obj.details) : null
  const rawCode = typeof obj?.error === 'string' ? obj.error : typeof obj?.code === 'string' ? obj.code : typeof details?.code === 'string' ? details.code : ''

  const codeLower = rawCode.toLowerCase()
  const isLoopCode =
    codeLower === 'redirect_loop_detected' || codeLower.includes('redirect_loop') || codeLower.includes('loop_detected') || codeLower.includes('cycle_detected')

  if (status !== 422 && !isLoopCode) {
    return { isLoopError: false }
  }

  const rawCycleCandidate = Array.isArray(obj?.cycle)
    ? obj.cycle
    : Array.isArray(obj?.cyclePath)
      ? obj.cyclePath
      : Array.isArray(obj?.loop)
        ? obj.loop
        : Array.isArray(obj?.chain)
          ? obj.chain
          : Array.isArray(details?.cycle)
            ? details.cycle
            : null

  const cleanCycle = rawCycleCandidate
    ? rawCycleCandidate.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => redactRawUuid(item.trim(), 'PATH'))
    : null

  return {
    isLoopError: true,
    cyclePath: cleanCycle && cleanCycle.length >= 2 ? cleanCycle : null,
    serverCode: redactRawUuid(rawCode || 'redirect_loop_detected', 'ERR'),
  }
}

export function buildPutRedirectsPayload(rules: readonly Pick<PersistedRedirectRule, 'apiId' | 'from' | 'to'>[]): {
  rules: { id?: string; from: string; to: string; statusCode: 301 }[]
} {
  return {
    rules: rules.map((r) => ({
      ...(r.apiId && !r.apiId.startsWith('client-') ? { id: r.apiId } : {}),
      from: r.from,
      to: r.to,
      statusCode: 301 as const,
    })),
  }
}
