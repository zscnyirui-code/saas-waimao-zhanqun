// 角色权限矩阵、全局无权说明与移除成员会话吊销工作台纯领域模型（RSC-safe，无 client 指令，零硬编码色值）。
import {
  type Condition,
  can,
  grantablePermissions,
  isPermission,
  isRole,
  PERMISSION_MATRIX,
  PERMISSIONS,
  type Permission,
  ROLES,
  type Role,
} from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type RolesDevicesMessages = typeof zhMessages
export type MatrixMark = 'W' | 'R' | 'G' | '-'
export type MatrixSource = 'server' | 'core_static'
export type DeviceFormFactor = 'DESKTOP' | 'MOBILE' | 'TABLET'
export type MemberStatus = 'ACTIVE' | 'SUSPENDED'
export type LoginEventOutcome = 'SUCCESS' | 'FAILURE'
export type ApproverTargetKind = 'OWNER_ONLY' | 'OWNER_OR_ADMIN'
export type RemoveTargetCheckReason = 'ok' | 'no_permission' | 'cannot_remove_self' | 'cannot_remove_owner'

export const MAX_RECENT_LOGIN_EVENTS = 20
export const ALL_ROLES: readonly Role[] = ROLES
export const ALL_PERMISSIONS: readonly Permission[] = PERMISSIONS

export interface PermissionMatrixRow {
  readonly permission: string
  readonly marks: Readonly<Record<Role, MatrixMark>>
  readonly conditions: Readonly<Partial<Record<Role, readonly Condition[]>>>
  readonly serverLabel?: string
}

export interface GrantableRolePair {
  readonly role: Role
  readonly permissions: readonly Permission[]
}

export interface RemovableMemberRecord {
  readonly code: string
  readonly targetId: string
  readonly name: string
  readonly email: string
  readonly role: Role
  readonly status: MemberStatus
  readonly lastLoginAt: string | null
  /** the viewer's role may not see sign-in times */
  readonly lastLoginHidden?: boolean
  readonly isCurrentUser: boolean
}

export interface RemovedMemberReceipt {
  readonly memberCode: string
  readonly memberName: string
  readonly memberEmail: string
  readonly previousRole: Role
  readonly revokedSessionsCount: number | null
  readonly removedAt: string
}

export interface AccountSessionRecord {
  readonly code: string
  readonly targetId: string
  readonly isCurrent: boolean
  readonly isSelfOwned: boolean
  readonly formFactor: DeviceFormFactor
  readonly deviceLabel: string
  readonly browser: string
  readonly os: string
  readonly region: string
  readonly maskedIp: string
  readonly loginMethod: string
  readonly lastActiveAt: string
}

export interface AccountLoginEventRecord {
  readonly code: string
  readonly eventType: string
  readonly method: string
  readonly outcome: LoginEventOutcome
  readonly failureReason: string | null
  readonly deviceSummary: string
  readonly maskedIp: string
  readonly region: string
  readonly occurredAt: string
}

export interface DeviceSignOutReceipt {
  readonly kind: 'single' | 'all_others'
  readonly deviceLabel: string
  readonly sessionCode: string
  readonly revokedCount: number
}

export interface SecurityWorkbenchSnapshot {
  readonly workspaceRef: string
  readonly accountRef: string
  readonly matrixSource: MatrixSource
  readonly matrixRows: readonly PermissionMatrixRow[]
  readonly membersBackendConnected: boolean
  readonly membersPermissionDenied: boolean
  readonly actorRole: Role | null
  readonly members: readonly RemovableMemberRecord[]
  readonly sessionsBackendConnected: boolean
  readonly sessions: readonly AccountSessionRecord[]
  readonly loginEvents: readonly AccountLoginEventRecord[]
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SAFE_PERMISSION_KEY_RE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/
const VALID_MARKS = new Set<MatrixMark>(['W', 'R', 'G', '-'])
const VALID_CONDITIONS = new Set<Condition>(['own_only_if_configured', 'redact_contact', 'owner_consent_required'])
const FAILED_EVENT_TYPES = new Set<string>(['LOGIN_FAILED', 'MFA_FAILED', 'REAUTH_FAILED'])

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function makeShortCode(seed: string, prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  return `${safePrefix}-${shortDeterministicHash(seed || safePrefix)}`
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function stripControlChars(input: string): string {
  return Array.from(input)
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return code > 31 && code !== 127
    })
    .join('')
    .trim()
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
 * 对 IPv4 / IPv6 来源地址执行尾段脱敏，并拦截任何潜在的原始 UUID 或控制字符泄漏。
 */
export function maskIpAddress(rawIp: string | null | undefined, fallback = '—'): string {
  const safeFallback = containsRawUuid(fallback) ? redactRawUuid(fallback, 'IP') : fallback || '—'
  if (typeof rawIp !== 'string') return safeFallback
  const cleaned = stripControlChars(rawIp)
  if (!cleaned) return safeFallback
  if (containsRawUuid(cleaned)) {
    return redactRawUuid(cleaned, 'IP')
  }

  // 已脱敏地址直接保留
  if (cleaned.includes('*')) {
    return cleaned
  }

  // 去 CIDR 后缀
  const withoutCidr = cleaned.split('/')[0]?.trim() ?? ''
  if (!withoutCidr) return safeFallback

  // IPv4 或带端口 IPv4（如 203.0.113.42 或 198.51.100.88:54321 或 [::ffff:203.0.113.42]）
  const bracketStripped = withoutCidr.startsWith('[') && withoutCidr.includes(']') ? withoutCidr.slice(1, withoutCidr.indexOf(']')) : withoutCidr
  const ipv4PortMatch = bracketStripped.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d{1,5})?$/)
  if (ipv4PortMatch) {
    const octets = [ipv4PortMatch[1], ipv4PortMatch[2], ipv4PortMatch[3], ipv4PortMatch[4]].map((n) => Number(n))
    if (octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return `${octets[0]}.${octets[1]}.${octets[2]}.*`
    }
  }

  // IPv6 映射的 IPv4（如 ::ffff:203.0.113.42）
  const mappedIpv4 = bracketStripped.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i)
  if (mappedIpv4) {
    return `${Number(mappedIpv4[1])}.${Number(mappedIpv4[2])}.${Number(mappedIpv4[3])}.*`
  }

  // 标准/缩写 IPv6（如 2001:0db8:85a3:0000:0000:8a2e:0370:7334 或 ::1）
  if (bracketStripped.includes(':') && /^[0-9a-fA-F:]+$/.test(bracketStripped)) {
    const nonZeroParts = bracketStripped
      .split(':')
      .map((part) => part.toLowerCase())
      .filter((part) => part.length > 0 && !/^0+$/.test(part))
    if (nonZeroParts.length <= 1) {
      return '::*'
    }
    const prefixParts = nonZeroParts.slice(0, Math.min(3, nonZeroParts.length - 1))
    return `${prefixParts.join(':')}::*`
  }

  return safeFallback
}

/**
 * 校验站内安全返回链接，阻断 //evil.com、https://、javascript: 等开放重定向风险。
 */
export function sanitizeInternalBackHref(href: string | null | undefined, fallback = '/settings'): string {
  const safeDefault = typeof fallback === 'string' && fallback.startsWith('/') && !fallback.startsWith('//') ? fallback : '/settings'
  if (typeof href !== 'string') return safeDefault
  const trimmed = stripControlChars(href)
  if (!trimmed?.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\') || containsRawUuid(trimmed)) {
    return safeDefault
  }
  return trimmed
}

export function parseUserAgentSummary(ua: string | null | undefined): {
  browser: string
  os: string
  formFactor: DeviceFormFactor
} {
  const source = typeof ua === 'string' ? redactRawUuid(stripControlChars(ua), 'UA') : ''
  if (!source) {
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
 * 从 @platform/core 构建权威静态角色权限矩阵（作为服务端未接通时的诚实基线）。
 */
export function buildStaticPermissionMatrixRows(): readonly PermissionMatrixRow[] {
  return PERMISSIONS.map((permission) => {
    const entry = PERMISSION_MATRIX[permission]
    const conditions: Partial<Record<Role, readonly Condition[]>> = {}
    if (entry.conditions) {
      for (const role of ROLES) {
        const list = entry.conditions[role]
        if (list && list.length > 0) {
          conditions[role] = [...list]
        }
      }
    }
    return {
      permission,
      marks: { ...entry.marks },
      conditions,
    }
  })
}

export function listGrantableRolePairs(): readonly GrantableRolePair[] {
  const pairs: GrantableRolePair[] = []
  for (const role of ROLES) {
    const permissions = grantablePermissions(role)
    if (permissions.length > 0) {
      pairs.push({ role, permissions })
    }
  }
  return pairs
}

function parseSingleMatrixRow(permissionKey: string, rawRow: unknown): PermissionMatrixRow | null {
  const cleanPerm = permissionKey.trim()
  if (!isPermission(cleanPerm) && !SAFE_PERMISSION_KEY_RE.test(cleanPerm)) return null
  if (!isPlainObject(rawRow)) return null

  const marksSource = isPlainObject(rawRow.marks) ? rawRow.marks : rawRow
  const marks = {} as Record<Role, MatrixMark>
  for (const role of ROLES) {
    const rawMark = marksSource[role]
    const upper = typeof rawMark === 'string' ? (rawMark.trim().toUpperCase() as MatrixMark) : '-'
    if (!VALID_MARKS.has(upper === ('-' as MatrixMark) ? '-' : upper)) {
      return null
    }
    marks[role] = upper
  }

  const conditions: Partial<Record<Role, readonly Condition[]>> = {}
  if (isPlainObject(rawRow.conditions)) {
    for (const role of ROLES) {
      const rawCondList = rawRow.conditions[role]
      if (Array.isArray(rawCondList)) {
        const valid = rawCondList.filter((c): c is Condition => typeof c === 'string' && VALID_CONDITIONS.has(c as Condition))
        if (valid.length > 0) {
          conditions[role] = valid
        }
      }
    }
  }

  const rawLabel = typeof rawRow.label === 'string' && rawRow.label.trim() ? redactRawUuid(stripControlChars(rawRow.label), 'PRM') : undefined

  return {
    permission: cleanPerm,
    marks,
    conditions,
    ...(rawLabel ? { serverLabel: rawLabel } : {}),
  }
}

export function normalizePermissionMatrixPayload(
  raw: unknown,
): { ok: true; source: 'server'; rows: readonly PermissionMatrixRow[]; actorRole: Role | null } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }

  const rows: PermissionMatrixRow[] = []
  const arrayCandidate = Array.isArray(raw.rows) ? raw.rows : Array.isArray(raw.matrix) ? raw.matrix : Array.isArray(raw.items) ? raw.items : null

  if (arrayCandidate) {
    for (const item of arrayCandidate) {
      if (!isPlainObject(item)) return { ok: false }
      const perm = typeof item.permission === 'string' ? item.permission : typeof item.key === 'string' ? item.key : ''
      const parsed = parseSingleMatrixRow(perm, item)
      if (!parsed) return { ok: false }
      rows.push(parsed)
    }
  } else {
    const recordCandidate = isPlainObject(raw.matrix) ? raw.matrix : isPlainObject(raw.permissions) ? raw.permissions : null
    if (!recordCandidate) return { ok: false }
    for (const [perm, rowVal] of Object.entries(recordCandidate)) {
      const parsed = parseSingleMatrixRow(perm, rowVal)
      if (!parsed) return { ok: false }
      rows.push(parsed)
    }
  }

  if (rows.length === 0) return { ok: false }

  const rawRoleCandidate = raw.actorRole ?? raw.currentRole ?? raw.viewerRole
  const normalizedRole = typeof rawRoleCandidate === 'string' ? rawRoleCandidate.trim().toUpperCase() : ''
  const actorRole: Role | null = isRole(normalizedRole) ? normalizedRole : null

  return {
    ok: true,
    source: 'server',
    rows,
    actorRole,
  }
}

/**
 * 推导缺失某项权限时应联系哪类管理员：
 * - 若 ADMIN 在权威矩阵中也具备 W 权限，则可联系“工作区所有者或管理员”；
 * - 否则仅限“工作区所有者”（如 kyb.manage、tenant.delete_export、psp.manage、refund.create 等）。
 */
export function resolveRequiredApproverTarget(permission: string | null | undefined): ApproverTargetKind {
  if (typeof permission === 'string' && isPermission(permission.trim())) {
    const entry = PERMISSION_MATRIX[permission.trim() as Permission]
    return entry.marks.ADMIN === 'W' ? 'OWNER_OR_ADMIN' : 'OWNER_ONLY'
  }
  return 'OWNER_OR_ADMIN'
}

export function isPermissionGrantableForRole(permission: string | null | undefined, actorRole: Role | null | undefined): boolean {
  if (!actorRole || !isRole(actorRole)) return false
  if (typeof permission !== 'string' || !isPermission(permission.trim())) return false
  return PERMISSION_MATRIX[permission.trim() as Permission].marks[actorRole] === 'G'
}

export function resolveLocalizedPermissionLabel(permission: string, copy: RolesDevicesMessages, serverLabel?: string): string {
  const dictKey = permission.trim().replace(/\./g, '_') as keyof RolesDevicesMessages['permissions']
  const fromDict = copy.permissions[dictKey]
  if (typeof fromDict === 'string' && fromDict.trim()) {
    return fromDict
  }
  if (serverLabel?.trim()) {
    return redactRawUuid(serverLabel.trim(), 'PRM')
  }
  return redactRawUuid(permission, 'PRM')
}

export function canActorManageMembers(actorRole: Role | null | undefined, permissionDenied = false): boolean {
  if (permissionDenied || !actorRole || !isRole(actorRole)) return false
  return can({ role: actorRole }, 'member.manage', 'write')
}

export function canActorRemoveTargetMember(
  actorRole: Role | null | undefined,
  target: Pick<RemovableMemberRecord, 'role' | 'isCurrentUser'>,
  permissionDenied = false,
): { readonly allowed: boolean; readonly reason: RemoveTargetCheckReason } {
  if (!canActorManageMembers(actorRole, permissionDenied)) {
    return { allowed: false, reason: 'no_permission' }
  }
  if (target.isCurrentUser) {
    return { allowed: false, reason: 'cannot_remove_self' }
  }
  if (target.role === 'OWNER') {
    return { allowed: false, reason: 'cannot_remove_owner' }
  }
  return { allowed: true, reason: 'ok' }
}

export function normalizeSecurityMembersPayload(raw: unknown): { ok: true; actorRole: Role | null; members: readonly RemovableMemberRecord[] } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const listCandidate = Array.isArray(raw.members) ? raw.members : Array.isArray(raw.items) ? raw.items : null
  if (!listCandidate) return { ok: false }

  const members: RemovableMemberRecord[] = []
  const usedCodes = new Set<string>()

  for (let idx = 0; idx < listCandidate.length; idx++) {
    const item = listCandidate[idx]
    if (!isPlainObject(item)) return { ok: false }

    const rawId =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : typeof item.userId === 'string' && item.userId.trim()
          ? item.userId.trim()
          : typeof item.memberId === 'string' && item.memberId.trim()
            ? item.memberId.trim()
            : ''
    const rawEmail = typeof item.email === 'string' ? item.email.trim() : ''
    const rawRole = typeof item.role === 'string' ? item.role.trim().toUpperCase() : ''

    if (!rawId || !rawEmail || !isRole(rawRole)) return { ok: false }

    let code = makeShortCode(rawId, 'MBR')
    if (usedCodes.has(code)) {
      code = makeShortCode(`${rawId}:${idx}`, 'MBR')
    }
    usedCodes.add(code)

    const rawName = typeof item.name === 'string' ? item.name.trim() : typeof item.displayName === 'string' ? item.displayName.trim() : ''
    const rawLastLogin =
      typeof item.lastLoginAt === 'string' && item.lastLoginAt.trim()
        ? item.lastLoginAt.trim()
        : typeof item.lastSignInAt === 'string' && item.lastSignInAt.trim()
          ? item.lastSignInAt.trim()
          : null

    const status: MemberStatus = typeof item.status === 'string' && item.status.trim().toUpperCase() === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE'

    members.push({
      code,
      targetId: rawId,
      name: rawName
        ? redactRawUuid(rawName, 'MBR')
            .replace(/\s+MBR-[A-Z0-9]{6}$/, '')
            .trim() || redactRawUuid(rawName, 'MBR')
        : '',
      email: redactRawUuid(rawEmail, 'EML'),
      role: rawRole,
      status,
      lastLoginAt: rawLastLogin && !containsRawUuid(rawLastLogin) ? rawLastLogin : null,
      ...(item.lastLoginHidden === true ? { lastLoginHidden: true } : {}),
      isCurrentUser: item.isCurrentUser === true || item.isSelf === true,
    })
  }

  const rawActorCandidate = raw.actorRole ?? raw.currentRole ?? raw.viewerRole
  const actorUpper = typeof rawActorCandidate === 'string' ? rawActorCandidate.trim().toUpperCase() : ''
  const selfMember = members.find((m) => m.isCurrentUser)
  const actorRole: Role | null = isRole(actorUpper) ? actorUpper : (selfMember?.role ?? null)

  return { ok: true, actorRole, members }
}

export function buildRemovedMemberReceipt(raw: unknown, member: RemovableMemberRecord, nowIso = new Date().toISOString()): RemovedMemberReceipt {
  let revokedSessionsCount: number | null = null
  if (isPlainObject(raw)) {
    const candidate = raw.revokedSessionsCount ?? raw.revokedSessions ?? raw.revokedCount
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
      revokedSessionsCount = Math.floor(candidate)
    }
  }
  return {
    memberCode: member.code,
    memberName: member.name || member.email,
    memberEmail: member.email,
    previousRole: member.role,
    revokedSessionsCount,
    removedAt: containsRawUuid(nowIso) ? '' : nowIso,
  }
}

export function canRevokeAccountSession(session: Pick<AccountSessionRecord, 'isCurrent' | 'isSelfOwned'>): boolean {
  return session.isSelfOwned && !session.isCurrent
}

function parseFormFactor(raw: unknown, fallback: DeviceFormFactor): DeviceFormFactor {
  if (typeof raw !== 'string') return fallback
  const upper = raw.trim().toUpperCase()
  if (upper === 'MOBILE' || upper === 'PHONE') return 'MOBILE'
  if (upper === 'TABLET' || upper === 'PAD') return 'TABLET'
  if (upper === 'DESKTOP' || upper === 'LAPTOP') return 'DESKTOP'
  return fallback
}

function normalizeSingleLoginEvent(item: unknown, idx: number, usedCodes: Set<string>): AccountLoginEventRecord | null {
  if (!isPlainObject(item)) return null

  const rawId =
    typeof item.id === 'string' && item.id.trim()
      ? item.id.trim()
      : typeof item.eventId === 'string' && item.eventId.trim()
        ? item.eventId.trim()
        : `evt-${idx}`

  let code = makeShortCode(rawId, 'EVT')
  if (usedCodes.has(code)) {
    code = makeShortCode(`${rawId}:${idx}`, 'EVT')
  }
  usedCodes.add(code)

  const rawEvent =
    typeof item.event === 'string' && item.event.trim()
      ? item.event.trim().toUpperCase()
      : typeof item.eventType === 'string' && item.eventType.trim()
        ? item.eventType.trim().toUpperCase()
        : 'UNKNOWN'
  const safeEvent = containsRawUuid(rawEvent) ? 'UNKNOWN' : rawEvent

  const rawMethod = typeof item.method === 'string' && item.method.trim() ? item.method.trim().toUpperCase() : 'UNKNOWN'
  const safeMethod = containsRawUuid(rawMethod) ? 'UNKNOWN' : rawMethod

  const rawFailureReason =
    typeof item.failureReason === 'string' && item.failureReason.trim()
      ? item.failureReason.trim()
      : typeof item.failure_reason === 'string' && item.failure_reason.trim()
        ? item.failure_reason.trim()
        : null
  const safeFailureReason = rawFailureReason ? redactRawUuid(stripControlChars(rawFailureReason), 'RSN').slice(0, 80) : null

  const rawOutcomeStr =
    typeof item.outcome === 'string' ? item.outcome.trim().toUpperCase() : typeof item.result === 'string' ? item.result.trim().toUpperCase() : ''
  const isFailed =
    FAILED_EVENT_TYPES.has(safeEvent) ||
    item.success === false ||
    rawOutcomeStr === 'FAILURE' ||
    rawOutcomeStr === 'FAILED' ||
    Boolean(safeFailureReason && rawOutcomeStr !== 'SUCCESS')

  const uaSummary = parseUserAgentSummary(typeof item.userAgent === 'string' ? item.userAgent : typeof item.user_agent === 'string' ? item.user_agent : null)
  const rawDeviceLabel = typeof item.deviceLabel === 'string' && item.deviceLabel.trim() ? redactRawUuid(stripControlChars(item.deviceLabel), 'DEV') : ''
  const deviceSummary = rawDeviceLabel || `${uaSummary.browser} · ${uaSummary.os}`

  const rawIp = typeof item.ip === 'string' ? item.ip : typeof item.maskedIp === 'string' ? item.maskedIp : null
  const maskedIp = maskIpAddress(rawIp, '—')

  const rawRegion =
    typeof item.region === 'string' && item.region.trim()
      ? item.region.trim()
      : typeof item.country === 'string' && item.country.trim()
        ? item.country.trim()
        : ''
  const region = rawRegion ? redactRawUuid(stripControlChars(rawRegion), 'LOC') : ''

  const rawOccurredAt =
    typeof item.createdAt === 'string' && item.createdAt.trim()
      ? item.createdAt.trim()
      : typeof item.created_at === 'string' && item.created_at.trim()
        ? item.created_at.trim()
        : typeof item.occurredAt === 'string' && item.occurredAt.trim()
          ? item.occurredAt.trim()
          : ''

  return {
    code,
    eventType: safeEvent,
    method: safeMethod,
    outcome: isFailed ? 'FAILURE' : 'SUCCESS',
    failureReason: safeFailureReason,
    deviceSummary,
    maskedIp,
    region,
    occurredAt: containsRawUuid(rawOccurredAt) ? '' : rawOccurredAt,
  }
}

export function normalizeAccountSessionsPayload(
  raw: unknown,
  options?: { actorUserId?: string | null; fallbackCurrent?: AccountSessionRecord },
): { ok: true; sessions: readonly AccountSessionRecord[]; loginEvents: readonly AccountLoginEventRecord[] } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const sessionsCandidate = Array.isArray(raw.sessions) ? raw.sessions : Array.isArray(raw.items) ? raw.items : null
  if (!sessionsCandidate) return { ok: false }

  const actorUserId = typeof options?.actorUserId === 'string' && options.actorUserId.trim() ? options.actorUserId.trim() : null
  const sessions: AccountSessionRecord[] = []
  const usedSessionCodes = new Set<string>()

  for (let idx = 0; idx < sessionsCandidate.length; idx++) {
    const item = sessionsCandidate[idx]
    if (!isPlainObject(item)) return { ok: false }

    // 严禁暴露或允许操作他人会话：显式标记非本人或 userId 与当前登录用户不一致的记录直接剔除
    if (item.isOwn === false || item.isSelf === false || item.isSelfOwned === false) {
      continue
    }
    const itemUserId =
      typeof item.userId === 'string' && item.userId.trim()
        ? item.userId.trim()
        : typeof item.user_id === 'string' && item.user_id.trim()
          ? item.user_id.trim()
          : null
    if (actorUserId && itemUserId && itemUserId !== actorUserId) {
      continue
    }

    const rawId =
      typeof item.id === 'string' && item.id.trim() ? item.id.trim() : typeof item.sessionId === 'string' && item.sessionId.trim() ? item.sessionId.trim() : ''
    if (!rawId) return { ok: false }

    let code = makeShortCode(rawId, 'SES')
    if (usedSessionCodes.has(code)) {
      code = makeShortCode(`${rawId}:${idx}`, 'SES')
    }
    usedSessionCodes.add(code)

    const uaParsed = parseUserAgentSummary(typeof item.userAgent === 'string' ? item.userAgent : typeof item.user_agent === 'string' ? item.user_agent : null)
    const rawLabel =
      typeof item.deviceLabel === 'string'
        ? item.deviceLabel
        : typeof item.device_label === 'string'
          ? item.device_label
          : typeof item.label === 'string'
            ? item.label
            : ''
    const rawBrowser = typeof item.browser === 'string' && item.browser.trim() ? item.browser.trim() : uaParsed.browser
    const rawOs = typeof item.os === 'string' && item.os.trim() ? item.os.trim() : uaParsed.os
    const rawRegion =
      typeof item.region === 'string' && item.region.trim()
        ? item.region.trim()
        : typeof item.country === 'string' && item.country.trim()
          ? item.country.trim()
          : typeof item.location === 'string' && item.location.trim()
            ? item.location.trim()
            : ''
    const rawIp = typeof item.ip === 'string' ? item.ip : typeof item.maskedIp === 'string' ? item.maskedIp : null
    const rawLoginMethod =
      typeof item.loginMethod === 'string' && item.loginMethod.trim()
        ? item.loginMethod.trim().toUpperCase()
        : typeof item.login_method === 'string' && item.login_method.trim()
          ? item.login_method.trim().toUpperCase()
          : 'UNKNOWN'
    const rawLastActive =
      typeof item.lastActiveAt === 'string' && item.lastActiveAt.trim()
        ? item.lastActiveAt.trim()
        : typeof item.lastSeenAt === 'string' && item.lastSeenAt.trim()
          ? item.lastSeenAt.trim()
          : typeof item.last_seen_at === 'string' && item.last_seen_at.trim()
            ? item.last_seen_at.trim()
            : ''

    const isCurrent = item.isCurrent === true || item.current === true

    sessions.push({
      code,
      targetId: rawId,
      isCurrent,
      isSelfOwned: true,
      formFactor: parseFormFactor(item.formFactor ?? item.deviceType, uaParsed.formFactor),
      deviceLabel: rawLabel.trim() ? redactRawUuid(stripControlChars(rawLabel), 'DEV') : '',
      browser: redactRawUuid(stripControlChars(rawBrowser), 'BRW'),
      os: redactRawUuid(stripControlChars(rawOs), 'SYS'),
      region: rawRegion ? redactRawUuid(stripControlChars(rawRegion), 'LOC') : '',
      maskedIp: maskIpAddress(rawIp, '—'),
      loginMethod: containsRawUuid(rawLoginMethod) ? 'UNKNOWN' : rawLoginMethod,
      lastActiveAt: containsRawUuid(rawLastActive) ? '' : rawLastActive,
    })
  }

  const hasCurrent = sessions.some((s) => s.isCurrent)
  const withCurrent = hasCurrent
    ? sessions
    : options?.fallbackCurrent
      ? [{ ...options.fallbackCurrent, isCurrent: true, isSelfOwned: true }, ...sessions]
      : sessions.length > 0
        ? sessions.map((s, idx) => (idx === 0 ? { ...s, isCurrent: true } : s))
        : [buildDefaultSecurityWorkbenchSnapshot().sessions[0] as AccountSessionRecord]

  const sortedSessions = [...withCurrent].sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent))

  // 最近登录事件归一化：按时间倒序排列并严格截断为最多 20 条
  const rawEventsCandidate = Array.isArray(raw.loginEvents)
    ? raw.loginEvents
    : Array.isArray(raw.recentLoginEvents)
      ? raw.recentLoginEvents
      : Array.isArray(raw.events)
        ? raw.events
        : []

  const parsedEvents: Array<{ record: AccountLoginEventRecord; index: number; ts: number }> = []
  const usedEventCodes = new Set<string>()
  for (let idx = 0; idx < rawEventsCandidate.length; idx++) {
    const rec = normalizeSingleLoginEvent(rawEventsCandidate[idx], idx, usedEventCodes)
    if (rec) {
      const parsedTs = rec.occurredAt ? Date.parse(rec.occurredAt) : Number.NaN
      parsedEvents.push({
        record: rec,
        index: idx,
        ts: Number.isFinite(parsedTs) ? parsedTs : Number.NEGATIVE_INFINITY,
      })
    }
  }

  parsedEvents.sort((a, b) => {
    if (a.ts !== b.ts) return b.ts - a.ts
    return a.index - b.index
  })

  const loginEvents = parsedEvents.slice(0, MAX_RECENT_LOGIN_EVENTS).map((entry) => entry.record)

  return {
    ok: true,
    sessions: sortedSessions,
    loginEvents,
  }
}

export function revokeSingleAccountSession(sessions: readonly AccountSessionRecord[], targetCode: string): readonly AccountSessionRecord[] {
  return sessions.filter((item) => !canRevokeAccountSession(item) || item.code !== targetCode)
}

export function revokeAccountSessionsByCodes(sessions: readonly AccountSessionRecord[], revokedCodes: ReadonlySet<string>): readonly AccountSessionRecord[] {
  return sessions.filter((item) => !canRevokeAccountSession(item) || !revokedCodes.has(item.code))
}

export function buildDefaultSecurityWorkbenchSnapshot(input?: {
  rawTenantId?: string
  rawUserId?: string
  nowIso?: string
  userAgent?: string
}): SecurityWorkbenchSnapshot {
  const nowIso = typeof input?.nowIso === 'string' && input.nowIso.trim() && !containsRawUuid(input.nowIso) ? input.nowIso : new Date().toISOString()
  const workspaceRef = makeShortCode(input?.rawTenantId ?? 'local-workspace', 'WSP')
  const accountRef = makeShortCode(input?.rawUserId ?? 'local-account', 'ACT')
  const uaSummary = parseUserAgentSummary(input?.userAgent)
  const currentCode = makeShortCode(`${workspaceRef}:${accountRef}:current`, 'SES')

  const defaultCurrentSession: AccountSessionRecord = {
    code: currentCode,
    targetId: 'current-session',
    isCurrent: true,
    isSelfOwned: true,
    formFactor: uaSummary.formFactor,
    deviceLabel: '',
    browser: uaSummary.browser,
    os: uaSummary.os,
    region: '',
    maskedIp: '—',
    loginMethod: 'UNKNOWN',
    lastActiveAt: nowIso,
  }

  return {
    workspaceRef,
    accountRef,
    matrixSource: 'core_static',
    matrixRows: buildStaticPermissionMatrixRows(),
    membersBackendConnected: false,
    membersPermissionDenied: false,
    actorRole: null,
    members: [],
    sessionsBackendConnected: false,
    sessions: [defaultCurrentSession],
    loginEvents: [],
  }
}

export function formatSecurityTimestamp(iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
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
