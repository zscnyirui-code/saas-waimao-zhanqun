// 登录设备会话、无密码通行密钥与自助诊断工单纯领域模型（服务端安全，无客户端指令，零硬编码色值）。
import type { EnabledAdminLocale } from '@platform/i18n'
import { analyzeHelpRedaction } from '@/components/ui/help-redaction'
import type zhMessages from './messages.zh-CN.json'

export type SecurityDiagnosticsMessages = typeof zhMessages

export type DeviceFormFactor = 'DESKTOP' | 'MOBILE' | 'TABLET'
export type WebAuthnCapabilityState = 'checking' | 'supported' | 'unsupported'
export type TicketSeverity = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'
export type TicketCategory = 'GENERAL' | 'SITE'
export type DiagnosticProbeStatus = 'ready' | 'degraded' | 'unconfigured' | 'forbidden' | 'unreachable'

export const ALLOWED_TICKET_SEVERITIES: readonly TicketSeverity[] = ['LOW', 'NORMAL', 'HIGH', 'URGENT']
export const ALLOWED_TICKET_CATEGORIES: readonly TicketCategory[] = ['GENERAL', 'SITE']

export interface SecuritySessionRecord {
  readonly code: string
  readonly targetId: string
  readonly isCurrent: boolean
  readonly formFactor: DeviceFormFactor
  readonly deviceLabel: string
  readonly browser: string
  readonly os: string
  readonly region: string
  readonly lastActiveAt: string
}

export interface SecurityPasskeyRecord {
  readonly code: string
  readonly credentialId: string
  readonly nickname: string
  readonly providerName: string
  readonly registeredAt: string
  readonly lastUsedAt: string | null
  readonly transports: readonly string[]
}

export interface DiagnosticSnapshot {
  readonly snapshotCode: string
  readonly capturedAt: string
  readonly accountRef: string
  readonly workspaceRef: string
  readonly activeSessionCount: number
  readonly readOnlyRole: boolean
  readonly webauthnCapability: WebAuthnCapabilityState
  readonly healthStatus: DiagnosticProbeStatus
  readonly healthLatencyMs: number | null
  readonly domainsStatus: DiagnosticProbeStatus
  readonly boundDomainCount: number | null
  readonly releasesStatus: DiagnosticProbeStatus
  readonly latestReleaseCode: string | null
  readonly browserSummary: string
  readonly osSummary: string
  readonly locale: EnabledAdminLocale
  readonly online: boolean
  readonly summaryText: string
}

export interface SecurityWorkspaceSnapshot {
  readonly accountRef: string
  readonly workspaceRef: string
  readonly readOnly: boolean
  readonly sessionsBackendConnected: boolean
  readonly sessions: readonly SecuritySessionRecord[]
  readonly webauthnBackendConnected: boolean
  readonly rpId: string | null
  readonly webauthnUserId: string | null
  readonly registeredKeys: readonly SecurityPasskeyRecord[]
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UNPADDED_BASE64URL_RE = /^[A-Za-z0-9_-]+$/

const COOKIE_HEADER_RE = /\b(?:Set-Cookie|Cookie)\s*:\s*[^|\r\n]+/gi
const PREFIXED_COOKIE_KV_RE = /\b(?:__Host-|__Secure-)[A-Za-z0-9_.-]*\s*=\s*[^\s;|&'"]+/gi
const SESSION_COOKIE_KV_RE = /\b(?:session|session_id|sessionId|sid|csrf|xsrf)\s*=\s*[^\s;|&'"]+/gi
const UNIX_HOST_PATH_RE = /(?:^|(?<=[\s=:'"(`|]))\/(?:working_dir|srv|Users|home|var|etc|opt|root|tmp|private)(?:\/[^\s|'"`<>)]+)+/g
const WINDOWS_HOST_PATH_RE = /\b[A-Za-z]:\\(?:[^\s|'"`<>\\]+\\?)+/g

const ZERO_AAGUID = '00000000-0000-0000-0000-000000000000'

const KNOWN_AAGUID_PROVIDERS: Readonly<Record<string, string>> = {
  'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'iCloud Keychain',
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'iCloud Keychain (Managed)',
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
  '08987058-cadc-4b81-b6e1-30de50dcbe96': 'Windows Hello',
  '9ddd1817-af5a-4672-a2b9-3e3dd95000a9': 'Windows Hello',
  'bada5566-a7aa-401f-bd96-45619a55120d': '1Password',
  'adce0002-35bc-c60a-648b-0b25f1f05503': 'Chrome on macOS',
  'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden',
}

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function makeShortRefCode(seed: string, prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  return `${safePrefix}-${shortDeterministicHash(seed || safePrefix)}`
}

export function containsRawUuid(value: string): boolean {
  if (typeof value !== 'string') return false
  return UUID_SINGLE_RE.test(value)
}

export function redactRawUuid(value: string, fallbackPrefix = 'REF'): string {
  const safePrefix = fallbackPrefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${safePrefix}-000000`
  }
  return value.replace(UUID_GLOBAL_RE, (matched) => makeShortRefCode(matched.toLowerCase(), safePrefix))
}

/**
 * 严格清洗自助诊断快照与工单正文中的敏感片段：
 * 剥离 36 位 UUID、Cookie 头与会话键值对、Bearer/JWT/API 凭据、邮箱/电话及宿主机文件系统路径。
 */
export function sanitizeDiagnosticText(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0) return ''

  let text = raw
  text = text.replace(COOKIE_HEADER_RE, 'Cookie: [REDACTED_COOKIE]')
  text = text.replace(PREFIXED_COOKIE_KV_RE, '[REDACTED_COOKIE]')
  text = text.replace(SESSION_COOKIE_KV_RE, 'session=[REDACTED_COOKIE]')
  text = text.replace(UNIX_HOST_PATH_RE, '[REDACTED_PATH]')
  text = text.replace(WINDOWS_HOST_PATH_RE, '[REDACTED_PATH]')

  const helpRedacted = analyzeHelpRedaction(text).redactedText
  return redactRawUuid(helpRedacted, 'REF')
}

export function isValidBase64Url(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length % 4 !== 1 && UNPADDED_BASE64URL_RE.test(value)
}

export function decodeBase64UrlToUint8Array(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padLen = (4 - (normalized.length % 4)) % 4
  const padded = normalized + '='.repeat(padLen)
  if (typeof atob === 'function') {
    const bin = atob(padded)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  }
  return new Uint8Array(Buffer.from(padded, 'base64'))
}

export function encodeArrayBufferToBase64Url(input: ArrayBuffer | ArrayBufferView | null | undefined): string {
  if (!input) return ''
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  if (typeof btoa === 'function') {
    let binary = ''
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i] ?? 0)
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  }
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function validatePasskeyNickname(
  input: string,
): { valid: true; trimmed: string } | { valid: false; reason: 'empty' | 'too_short' | 'too_long' | 'invalid_format' } {
  const trimmed = typeof input === 'string' ? input.trim() : ''
  if (trimmed.length === 0) return { valid: false, reason: 'empty' }
  if (trimmed.length < 2) return { valid: false, reason: 'too_short' }
  if (trimmed.length > 64) return { valid: false, reason: 'too_long' }
  if (hasControlCharacter(trimmed) || containsRawUuid(trimmed)) {
    return { valid: false, reason: 'invalid_format' }
  }
  return { valid: true, trimmed }
}

export function validateTicketDraft(draft: { subject: string; description: string; severity: string; category: string }): {
  valid: boolean
  subjectValid: boolean
  descriptionValid: boolean
  severityValid: boolean
  categoryValid: boolean
} {
  const trimmedSubject = typeof draft.subject === 'string' ? draft.subject.trim() : ''
  const trimmedDescription = typeof draft.description === 'string' ? draft.description.trim() : ''
  const subjectValid = trimmedSubject.length >= 1 && trimmedSubject.length <= 200
  const descriptionValid = trimmedDescription.length >= 10 && trimmedDescription.length <= 4000
  const severityValid = (ALLOWED_TICKET_SEVERITIES as readonly string[]).includes(draft.severity)
  const categoryValid = (ALLOWED_TICKET_CATEGORIES as readonly string[]).includes(draft.category)

  return {
    valid: subjectValid && descriptionValid && severityValid && categoryValid,
    subjectValid,
    descriptionValid,
    severityValid,
    categoryValid,
  }
}

export function parseUserAgentSummary(ua: string | null | undefined): {
  browser: string
  os: string
  formFactor: DeviceFormFactor
} {
  const source = typeof ua === 'string' ? redactRawUuid(ua, 'UA') : ''
  if (!source.trim()) {
    return { browser: 'Web Browser', os: 'Desktop OS', formFactor: 'DESKTOP' }
  }

  let formFactor: DeviceFormFactor = 'DESKTOP'
  if (/iPad|Tablet|PlayBook|Silk/i.test(source) || (/Android/i.test(source) && !/Mobile/i.test(source))) {
    formFactor = 'TABLET'
  } else if (/iPhone|iPod|Android.*Mobile|Windows Phone|Mobile/i.test(source)) {
    formFactor = 'MOBILE'
  }

  let os = 'Desktop OS'
  const iosMatch = source.match(/(?:iPhone|CPU) OS (\d+)(?:_(\d+))?/i)
  const ipadOsMatch = source.match(/iPad.*OS (\d+)(?:_(\d+))?/i)
  const androidMatch = source.match(/Android (\d+(?:\.\d+)?)/i)
  const macMatch = source.match(/Mac OS X (\d+)[._](\d+)/i)
  if (iosMatch) {
    os = `iOS ${iosMatch[1]}${iosMatch[2] ? `.${iosMatch[2]}` : ''}`
  } else if (ipadOsMatch) {
    os = `iPadOS ${ipadOsMatch[1]}${ipadOsMatch[2] ? `.${ipadOsMatch[2]}` : ''}`
  } else if (androidMatch) {
    os = `Android ${androidMatch[1]}`
  } else if (/Windows NT 10\.0/i.test(source)) {
    os = 'Windows 10/11'
  } else if (/Windows NT/i.test(source)) {
    os = 'Windows'
  } else if (macMatch) {
    os = 'macOS'
  } else if (/Linux/i.test(source)) {
    os = 'Linux'
  }

  let browser = 'Web Browser'
  const edgMatch = source.match(/Edg(?:e|A|iOS)?\/(\d+)/i)
  const oprMatch = source.match(/(?:OPR|Opera)\/(\d+)/i)
  const chromeMatch = source.match(/(?:Chrome|CriOS)\/(\d+)/i)
  const firefoxMatch = source.match(/(?:Firefox|FxiOS)\/(\d+)/i)
  const safariVersionMatch = source.match(/Version\/(\d+(?:\.\d+)?).*Safari/i)

  if (edgMatch) {
    browser = `Edge ${edgMatch[1]}`
  } else if (oprMatch) {
    browser = `Opera ${oprMatch[1]}`
  } else if (chromeMatch) {
    browser = `Chrome ${chromeMatch[1]}`
  } else if (firefoxMatch) {
    browser = `Firefox ${firefoxMatch[1]}`
  } else if (safariVersionMatch) {
    browser = `Safari ${safariVersionMatch[1]}`
  } else if (/Safari/i.test(source)) {
    browser = 'Safari'
  }

  return { browser, os, formFactor }
}

export function resolvePasskeyProviderLabel(aaguid: string | null | undefined, fallbackLabel: string): string {
  const safeFallback = redactRawUuid(fallbackLabel || 'Platform Authenticator', 'PRV')
  if (typeof aaguid !== 'string') return safeFallback
  const normalized = aaguid.trim().toLowerCase()
  if (!normalized || normalized === ZERO_AAGUID) {
    return safeFallback
  }
  return KNOWN_AAGUID_PROVIDERS[normalized] ?? safeFallback
}

export function canDirectlyRevokeSession(session: Pick<SecuritySessionRecord, 'isCurrent'>): boolean {
  return !session.isCurrent
}

export function revokeSingleSessionFromList(sessions: readonly SecuritySessionRecord[], targetCode: string): readonly SecuritySessionRecord[] {
  return sessions.filter((item) => item.isCurrent || item.code !== targetCode)
}

export function revokeAllOtherSessionsFromList(sessions: readonly SecuritySessionRecord[]): readonly SecuritySessionRecord[] {
  return sessions.filter((item) => item.isCurrent)
}

export function buildDefaultSecurityWorkspaceSnapshot(input?: {
  rawTenantId?: string
  rawUserId?: string
  nowIso?: string
  userAgent?: string
  readOnly?: boolean
}): SecurityWorkspaceSnapshot {
  const nowIso = typeof input?.nowIso === 'string' && input.nowIso.trim() ? input.nowIso : new Date().toISOString()
  const accountRef = makeShortRefCode(input?.rawUserId ?? 'local-account', 'ACT')
  const workspaceRef = makeShortRefCode(input?.rawTenantId ?? 'local-workspace', 'WSP')
  const uaSummary = parseUserAgentSummary(input?.userAgent)
  const currentCode = makeShortRefCode(`${workspaceRef}:${accountRef}:current`, 'SES')

  const currentSession: SecuritySessionRecord = {
    code: currentCode,
    targetId: 'current-session',
    isCurrent: true,
    formFactor: uaSummary.formFactor,
    deviceLabel: '',
    browser: uaSummary.browser,
    os: uaSummary.os,
    region: '',
    lastActiveAt: nowIso,
  }

  return {
    accountRef,
    workspaceRef,
    readOnly: Boolean(input?.readOnly),
    sessionsBackendConnected: false,
    sessions: [currentSession],
    webauthnBackendConnected: false,
    rpId: null,
    webauthnUserId: null,
    registeredKeys: [],
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function parseFormFactor(raw: unknown, fallback: DeviceFormFactor): DeviceFormFactor {
  if (typeof raw !== 'string') return fallback
  const upper = raw.trim().toUpperCase()
  if (upper === 'MOBILE' || upper === 'PHONE') return 'MOBILE'
  if (upper === 'TABLET' || upper === 'PAD') return 'TABLET'
  if (upper === 'DESKTOP' || upper === 'LAPTOP') return 'DESKTOP'
  return fallback
}

export function normalizeSessionsPayload(
  raw: unknown,
  fallbackCurrent?: SecuritySessionRecord,
): { ok: true; sessions: readonly SecuritySessionRecord[] } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const listCandidate = Array.isArray(raw.sessions) ? raw.sessions : Array.isArray(raw.items) ? raw.items : null
  if (!listCandidate) return { ok: false }

  const normalized: SecuritySessionRecord[] = []
  const usedCodes = new Set<string>()

  for (let idx = 0; idx < listCandidate.length; idx++) {
    const item = listCandidate[idx]
    if (!isPlainObject(item)) return { ok: false }

    const rawId =
      typeof item.id === 'string' && item.id.trim() ? item.id.trim() : typeof item.sessionId === 'string' && item.sessionId.trim() ? item.sessionId.trim() : ''
    if (!rawId) return { ok: false }

    let code = makeShortRefCode(rawId, 'SES')
    if (usedCodes.has(code)) {
      code = makeShortRefCode(`${rawId}:${idx}`, 'SES')
    }
    usedCodes.add(code)

    const uaParsed = parseUserAgentSummary(typeof item.userAgent === 'string' ? item.userAgent : null)
    const rawLabel = typeof item.deviceLabel === 'string' ? item.deviceLabel : typeof item.label === 'string' ? item.label : ''
    const rawBrowser = typeof item.browser === 'string' && item.browser.trim() ? item.browser.trim() : uaParsed.browser
    const rawOs = typeof item.os === 'string' && item.os.trim() ? item.os.trim() : uaParsed.os
    const rawRegion = typeof item.region === 'string' ? item.region : typeof item.location === 'string' ? item.location : ''
    const rawLastActive =
      typeof item.lastActiveAt === 'string' && item.lastActiveAt.trim()
        ? item.lastActiveAt.trim()
        : typeof item.updatedAt === 'string' && item.updatedAt.trim()
          ? item.updatedAt.trim()
          : ''

    normalized.push({
      code,
      targetId: rawId,
      isCurrent: Boolean(item.isCurrent ?? item.current),
      formFactor: parseFormFactor(item.formFactor, uaParsed.formFactor),
      deviceLabel: rawLabel.trim() ? sanitizeDiagnosticText(rawLabel.trim()) : '',
      browser: sanitizeDiagnosticText(rawBrowser),
      os: sanitizeDiagnosticText(rawOs),
      region: rawRegion.trim() ? sanitizeDiagnosticText(rawRegion.trim()) : '',
      lastActiveAt: rawLastActive,
    })
  }

  if (normalized.length === 0 && fallbackCurrent) {
    return { ok: true, sessions: [fallbackCurrent] }
  }

  if (normalized.length > 0 && !normalized.some((item) => item.isCurrent)) {
    if (fallbackCurrent) {
      normalized.unshift(fallbackCurrent)
    } else if (normalized[0]) {
      normalized[0] = { ...normalized[0], isCurrent: true }
    }
  }

  normalized.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent))
  return { ok: true, sessions: normalized }
}

export function normalizeSinglePasskeyRecord(item: unknown, fallbackProviderLabel: string, indexSeed = 0): SecurityPasskeyRecord | null {
  if (!isPlainObject(item)) return null
  const rawCredId =
    typeof item.credentialId === 'string' && item.credentialId.trim()
      ? item.credentialId.trim()
      : typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : ''
  if (!rawCredId) return null

  const code = makeShortRefCode(`${rawCredId}:${indexSeed}`, 'PK')
  const rawNickname =
    typeof item.nickname === 'string' && item.nickname.trim()
      ? item.nickname.trim()
      : typeof item.name === 'string' && item.name.trim()
        ? item.name.trim()
        : typeof item.label === 'string' && item.label.trim()
          ? item.label.trim()
          : code

  const providerFromPayload = typeof item.providerName === 'string' && item.providerName.trim() ? sanitizeDiagnosticText(item.providerName.trim()) : ''
  const resolvedProvider = providerFromPayload || resolvePasskeyProviderLabel(typeof item.aaguid === 'string' ? item.aaguid : null, fallbackProviderLabel)

  const registeredAt =
    typeof item.registeredAt === 'string' && item.registeredAt.trim()
      ? item.registeredAt.trim()
      : typeof item.createdAt === 'string' && item.createdAt.trim()
        ? item.createdAt.trim()
        : ''
  const lastUsedAt = typeof item.lastUsedAt === 'string' && item.lastUsedAt.trim() ? item.lastUsedAt.trim() : null
  const transports = Array.isArray(item.transports)
    ? item.transports.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim())
    : []

  return {
    code,
    credentialId: rawCredId,
    nickname: sanitizeDiagnosticText(rawNickname),
    providerName: resolvedProvider,
    registeredAt,
    lastUsedAt,
    transports,
  }
}

export function normalizePasskeysPayload(
  raw: unknown,
  fallbackProviderLabel: string,
):
  | {
      ok: true
      rpId: string | null
      webauthnUserId: string | null
      registeredKeys: readonly SecurityPasskeyRecord[]
    }
  | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const listCandidate = Array.isArray(raw.passkeys)
    ? raw.passkeys
    : Array.isArray(raw.credentials)
      ? raw.credentials
      : Array.isArray(raw.items)
        ? raw.items
        : null
  if (!listCandidate) return { ok: false }

  const rpId = typeof raw.rpId === 'string' && raw.rpId.trim() && !containsRawUuid(raw.rpId) ? raw.rpId.trim() : null
  const webauthnUserId = typeof raw.userId === 'string' && isValidBase64Url(raw.userId.trim()) ? raw.userId.trim() : null

  const normalized: SecurityPasskeyRecord[] = []
  const usedCodes = new Set<string>()

  for (let idx = 0; idx < listCandidate.length; idx++) {
    const parsed = normalizeSinglePasskeyRecord(listCandidate[idx], fallbackProviderLabel, idx)
    if (!parsed) return { ok: false }
    let code = parsed.code
    if (usedCodes.has(code)) {
      code = makeShortRefCode(`${parsed.credentialId}:dup:${idx}`, 'PK')
    }
    usedCodes.add(code)
    normalized.push({ ...parsed, code })
  }

  return {
    ok: true,
    rpId,
    webauthnUserId,
    registeredKeys: normalized,
  }
}

export function buildSanitizedDiagnosticSnapshot(input: {
  readonly accountRef: string
  readonly workspaceRef: string
  readonly activeSessionCount: number
  readonly readOnlyRole: boolean
  readonly webauthnCapability: WebAuthnCapabilityState
  readonly healthStatus: DiagnosticProbeStatus
  readonly healthLatencyMs: number | null
  readonly domainsStatus: DiagnosticProbeStatus
  readonly boundDomainCount: number | null
  readonly releasesStatus: DiagnosticProbeStatus
  readonly rawLatestReleaseId?: string | null
  readonly userAgent?: string | null
  readonly locale: EnabledAdminLocale
  readonly online: boolean
  readonly capturedAt?: string
}): DiagnosticSnapshot {
  const capturedAt = typeof input.capturedAt === 'string' && input.capturedAt.trim() ? input.capturedAt : new Date().toISOString()
  const safeAccountRef = sanitizeDiagnosticText(input.accountRef || 'ACT-000000')
  const safeWorkspaceRef = sanitizeDiagnosticText(input.workspaceRef || 'WSP-000000')
  const snapshotCode = makeShortRefCode(`${safeWorkspaceRef}:${safeAccountRef}:${capturedAt}`, 'DIAG')
  const ua = parseUserAgentSummary(input.userAgent)

  const latestReleaseCode =
    typeof input.rawLatestReleaseId === 'string' && input.rawLatestReleaseId.trim() ? makeShortRefCode(input.rawLatestReleaseId.trim(), 'REL') : null

  const lines = [
    `[${snapshotCode}] timestamp=${capturedAt}`,
    `workspace=${safeWorkspaceRef} account=${safeAccountRef} activeSessions=${Math.max(1, input.activeSessionCount)} readOnly=${input.readOnlyRole ? 'yes' : 'no'}`,
    `health=${input.healthStatus}${input.healthLatencyMs !== null ? ` (${Math.max(0, Math.round(input.healthLatencyMs))}ms)` : ''} online=${input.online ? 'yes' : 'no'}`,
    `domains=${input.domainsStatus}${input.boundDomainCount !== null ? ` (count=${input.boundDomainCount})` : ''} releases=${input.releasesStatus}${latestReleaseCode ? ` (latest=${latestReleaseCode})` : ''}`,
    `client=${sanitizeDiagnosticText(ua.browser)}/${sanitizeDiagnosticText(ua.os)} locale=${input.locale} webauthn=${input.webauthnCapability}`,
  ]

  const summaryText = sanitizeDiagnosticText(lines.join('\n'))

  return {
    snapshotCode,
    capturedAt,
    accountRef: safeAccountRef,
    workspaceRef: safeWorkspaceRef,
    activeSessionCount: Math.max(1, input.activeSessionCount),
    readOnlyRole: input.readOnlyRole,
    webauthnCapability: input.webauthnCapability,
    healthStatus: input.healthStatus,
    healthLatencyMs: input.healthLatencyMs,
    domainsStatus: input.domainsStatus,
    boundDomainCount: input.boundDomainCount,
    releasesStatus: input.releasesStatus,
    latestReleaseCode,
    browserSummary: sanitizeDiagnosticText(ua.browser),
    osSummary: sanitizeDiagnosticText(ua.os),
    locale: input.locale,
    online: input.online,
    summaryText,
  }
}

export function composeTicketSubmissionBody(description: string, snapshot: DiagnosticSnapshot | null, attachSnapshot: boolean): string {
  const cleanDesc = sanitizeDiagnosticText(description.trim())
  if (!attachSnapshot || !snapshot) {
    return cleanDesc.slice(0, 8000)
  }
  const combined = `${cleanDesc}\n\n[Sanitized Diagnostic Snapshot ${snapshot.snapshotCode}]\n${sanitizeDiagnosticText(snapshot.summaryText)}`
  return combined.slice(0, 8000)
}

export function formatSessionTimestamp(iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
  if (typeof iso !== 'string' || !iso.trim()) return fallback
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return fallback
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }).format(new Date(ts))
  } catch {
    return fallback
  }
}
