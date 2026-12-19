// 设备会话与通行密钥（UI-DK-20）纯领域模型（RSC-safe，无 client 指令，零硬编码色值）。
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type DevicesPasskeysMessages = typeof zhMessages

export type DeviceFormFactor = 'DESKTOP' | 'MOBILE' | 'TABLET'
export type PasskeyCapabilityState = 'checking' | 'supported' | 'unsupported'

export interface DeviceSessionRecord {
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

export interface PasskeyCredentialRecord {
  readonly code: string
  readonly credentialId: string
  readonly nickname: string
  readonly providerName: string
  readonly registeredAt: string
  readonly lastUsedAt: string | null
  readonly transports: readonly string[]
}

export interface DevicesPasskeysSnapshot {
  readonly accountRef: string
  readonly workspaceRef: string
  readonly sessionsBackendConnected: boolean
  readonly sessions: readonly DeviceSessionRecord[]
  readonly passkeysBackendConnected: boolean
  readonly rpId: string | null
  readonly passkeyUserId: string | null
  readonly passkeys: readonly PasskeyCredentialRecord[]
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UNPADDED_BASE64URL_RE = /^[A-Za-z0-9_-]+$/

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

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function makeShortCode(seed: string, prefix: string): string {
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
  return value.replace(UUID_GLOBAL_RE, (matched) => makeShortCode(matched.toLowerCase(), safePrefix))
}

/**
 * 遵循 MWG passkey-management：严格校验无填充 Base64URL 字符串（非空、仅 [A-Za-z0-9_-]、无 '=' 且 length % 4 !== 1）。
 */
export function isValidBase64Url(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length % 4 !== 1 && UNPADDED_BASE64URL_RE.test(value)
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

/**
 * 遵循 MWG passkey-management AAGUID 规则：全零 AAGUID 或未知 AAGUID 一律回退至可读默认名称，绝不向界面暴露原始 AAGUID。
 */
export function resolvePasskeyProviderLabel(aaguid: string | null | undefined, fallbackLabel: string): string {
  const safeFallback = redactRawUuid(fallbackLabel || 'Platform Passkey', 'PRV')
  if (typeof aaguid !== 'string') return safeFallback
  const normalized = aaguid.trim().toLowerCase()
  if (!normalized || normalized === ZERO_AAGUID) {
    return safeFallback
  }
  return KNOWN_AAGUID_PROVIDERS[normalized] ?? safeFallback
}

export function canRevokeDeviceSession(session: Pick<DeviceSessionRecord, 'isCurrent'>): boolean {
  return !session.isCurrent
}

export function buildDefaultDevicesSnapshot(input?: {
  rawTenantId?: string
  rawUserId?: string
  nowIso?: string
  userAgent?: string
}): DevicesPasskeysSnapshot {
  const nowIso = typeof input?.nowIso === 'string' && input.nowIso.trim() ? input.nowIso : new Date().toISOString()
  const accountRef = makeShortCode(input?.rawUserId ?? 'local-account', 'ACT')
  const workspaceRef = makeShortCode(input?.rawTenantId ?? 'local-workspace', 'WSP')
  const uaSummary = parseUserAgentSummary(input?.userAgent)
  const currentCode = makeShortCode(`${workspaceRef}:${accountRef}:current`, 'SES')

  const currentSession: DeviceSessionRecord = {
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
    sessionsBackendConnected: false,
    sessions: [currentSession],
    passkeysBackendConnected: false,
    rpId: null,
    passkeyUserId: null,
    passkeys: [],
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
  fallbackCurrent?: DeviceSessionRecord,
): { ok: true; sessions: readonly DeviceSessionRecord[] } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const listCandidate = Array.isArray(raw.sessions) ? raw.sessions : Array.isArray(raw.items) ? raw.items : null
  if (!listCandidate) return { ok: false }

  const normalized: DeviceSessionRecord[] = []
  const usedCodes = new Set<string>()

  for (let idx = 0; idx < listCandidate.length; idx++) {
    const item = listCandidate[idx]
    if (!isPlainObject(item)) return { ok: false }

    const rawId =
      typeof item.id === 'string' && item.id.trim() ? item.id.trim() : typeof item.sessionId === 'string' && item.sessionId.trim() ? item.sessionId.trim() : ''
    if (!rawId) return { ok: false }

    let code = makeShortCode(rawId, 'SES')
    if (usedCodes.has(code)) {
      code = makeShortCode(`${rawId}:${idx}`, 'SES')
    }
    usedCodes.add(code)

    const uaParsed = parseUserAgentSummary(typeof item.userAgent === 'string' ? item.userAgent : null)
    const rawLabel = typeof item.deviceLabel === 'string' ? item.deviceLabel : typeof item.label === 'string' ? item.label : ''
    const rawBrowser = typeof item.browser === 'string' && item.browser.trim() ? item.browser.trim() : uaParsed.browser
    const rawOs = typeof item.os === 'string' && item.os.trim() ? item.os.trim() : uaParsed.os
    const rawRegion = typeof item.region === 'string' ? item.region.trim() : typeof item.location === 'string' ? item.location.trim() : ''
    const rawLastActive =
      typeof item.lastActiveAt === 'string' && item.lastActiveAt.trim()
        ? item.lastActiveAt.trim()
        : typeof item.lastSeenAt === 'string' && item.lastSeenAt.trim()
          ? item.lastSeenAt.trim()
          : ''

    const isCurrent = item.isCurrent === true || item.current === true

    normalized.push({
      code,
      targetId: rawId,
      isCurrent,
      formFactor: parseFormFactor(item.formFactor ?? item.deviceType, uaParsed.formFactor),
      deviceLabel: rawLabel.trim() ? redactRawUuid(rawLabel.trim(), 'DEV') : '',
      browser: redactRawUuid(rawBrowser, 'BRW'),
      os: redactRawUuid(rawOs, 'SYS'),
      region: rawRegion ? redactRawUuid(rawRegion, 'LOC') : '',
      lastActiveAt: containsRawUuid(rawLastActive) ? '' : rawLastActive,
    })
  }

  // 确保当前活跃会话始终存在且排在首位
  const hasCurrent = normalized.some((s) => s.isCurrent)
  const withCurrent = hasCurrent
    ? normalized
    : fallbackCurrent
      ? [{ ...fallbackCurrent, isCurrent: true }, ...normalized]
      : normalized.length > 0
        ? normalized.map((s, idx) => (idx === 0 ? { ...s, isCurrent: true } : s))
        : [buildDefaultDevicesSnapshot().sessions[0] as DeviceSessionRecord]

  const sorted = [...withCurrent].sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent))
  return { ok: true, sessions: sorted }
}

export function normalizePasskeysPayload(
  raw: unknown,
  fallbackProviderLabel: string,
):
  | {
      ok: true
      rpId: string | null
      passkeyUserId: string | null
      passkeys: readonly PasskeyCredentialRecord[]
    }
  | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const listCandidate = Array.isArray(raw.credentials)
    ? raw.credentials
    : Array.isArray(raw.passkeys)
      ? raw.passkeys
      : Array.isArray(raw.items)
        ? raw.items
        : null
  if (!listCandidate) return { ok: false }

  const rpId = typeof raw.rpId === 'string' && raw.rpId.trim() && !containsRawUuid(raw.rpId) ? raw.rpId.trim() : null
  const rawUserId = raw.userId ?? raw.passkeyUserId
  const uid = isValidBase64Url(rawUserId) ? rawUserId : null

  const items: PasskeyCredentialRecord[] = []
  const usedCodes = new Set<string>()

  for (let idx = 0; idx < listCandidate.length; idx++) {
    const item = listCandidate[idx]
    if (!isPlainObject(item)) return { ok: false }

    const rawCredId =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : typeof item.credentialId === 'string' && item.credentialId.trim()
          ? item.credentialId.trim()
          : ''
    if (!rawCredId) return { ok: false }

    let code = makeShortCode(rawCredId, 'PK')
    if (usedCodes.has(code)) {
      code = makeShortCode(`${rawCredId}:${idx}`, 'PK')
    }
    usedCodes.add(code)

    const providerName = resolvePasskeyProviderLabel(typeof item.aaguid === 'string' ? item.aaguid : null, fallbackProviderLabel)
    const rawNickname =
      typeof item.name === 'string' && item.name.trim()
        ? item.name.trim()
        : typeof item.nickname === 'string' && item.nickname.trim()
          ? item.nickname.trim()
          : providerName

    const rawRegisteredAt =
      typeof item.registeredAt === 'string' && item.registeredAt.trim()
        ? item.registeredAt.trim()
        : typeof item.createdAt === 'string' && item.createdAt.trim()
          ? item.createdAt.trim()
          : ''
    const rawLastUsedAt = typeof item.lastUsedAt === 'string' && item.lastUsedAt.trim() ? item.lastUsedAt.trim() : null
    const transports = Array.isArray(item.transports) ? item.transports.filter((t): t is string => typeof t === 'string' && !containsRawUuid(t)) : []

    items.push({
      code,
      credentialId: rawCredId,
      nickname: redactRawUuid(rawNickname, 'PKN'),
      providerName,
      registeredAt: containsRawUuid(rawRegisteredAt) ? '' : rawRegisteredAt,
      lastUsedAt: rawLastUsedAt && !containsRawUuid(rawLastUsedAt) ? rawLastUsedAt : null,
      transports,
    })
  }

  return { ok: true, rpId, passkeyUserId: uid, passkeys: items }
}

export function revokeSingleSessionFromList(sessions: readonly DeviceSessionRecord[], targetCode: string): readonly DeviceSessionRecord[] {
  return sessions.filter((item) => item.isCurrent || item.code !== targetCode)
}

export function revokeAllOtherSessionsFromList(sessions: readonly DeviceSessionRecord[]): readonly DeviceSessionRecord[] {
  return sessions.filter((item) => item.isCurrent)
}

export function formatSessionTimestamp(iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
  if (!iso || typeof iso !== 'string') return fallback
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return fallback
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(parsed)
}
