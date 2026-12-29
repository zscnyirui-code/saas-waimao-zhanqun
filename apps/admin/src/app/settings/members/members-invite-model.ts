// 成员名录与角色邀请（UI-AU-07）纯领域模型（RSC-safe，无 client 指令，零硬编码色值）。
import { can, canAssignRole, isRole, type Role } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import type zhMessages from './messages.zh-CN.json'

export type MembersInviteMessages = typeof zhMessages
export type MemberRole = Role
export type AssignableInviteRole = Exclude<Role, 'OWNER'>
export type MemberStatus = 'ACTIVE' | 'SUSPENDED'
export type InviteStatus = 'PENDING' | 'EXPIRED'

export const DEFAULT_FREE_SEAT_LIMIT = 10
export const INVITE_VALIDITY_DAYS = 7

export const ASSIGNABLE_INVITE_ROLES: readonly AssignableInviteRole[] = ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const

export interface WorkspaceMemberRecord {
  readonly code: string
  readonly targetId: string
  readonly name: string
  readonly email: string
  readonly role: MemberRole
  readonly status: MemberStatus
  readonly lastLoginAt: string | null
  /** the viewer's role may not see sign-in times */
  readonly lastLoginHidden?: boolean
  readonly isCurrentUser: boolean
  readonly version?: number
}

export interface PendingInviteRecord {
  readonly code: string
  readonly targetId: string
  readonly email: string
  readonly role: AssignableInviteRole
  readonly status: InviteStatus
  readonly createdAt: string
  readonly expiresAt: string
  readonly isExpired: boolean
}

export interface IssuedInviteReceipt {
  readonly invite: PendingInviteRecord
  readonly created: boolean
  readonly mailSent: boolean
  readonly inviteUrl: string | null
}

export interface MembersDirectorySnapshot {
  readonly workspaceRef: string
  readonly accountRef: string
  readonly backendConnected: boolean
  readonly permissionDenied: boolean
  readonly actorRole: MemberRole | null
  readonly seatLimit: number
  readonly activeSeats: number
  readonly members: readonly WorkspaceMemberRecord[]
  readonly pendingInvites: readonly PendingInviteRecord[]
  readonly serverAssignableRoles?: readonly AssignableInviteRole[]
}

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const MAX_EMAIL_LENGTH = 254
const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const SAFE_TOKEN_RE = /^[A-Za-z0-9_-]{8,256}$/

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

export function isAssignableInviteRole(value: unknown): value is AssignableInviteRole {
  return typeof value === 'string' && (ASSIGNABLE_INVITE_ROLES as readonly string[]).includes(value)
}

/**
 * 与 packages/db-repositories/src/member-invite.ts 保持一致：非空、无首尾空白、长度 <= 254 且符合标准域名邮箱结构。
 */
export function isValidInviteEmail(value: string): boolean {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > MAX_EMAIL_LENGTH) return false
  if (value !== value.trim()) return false
  return STRICT_EMAIL_RE.test(value)
}

export function canActorManageMembers(actorRole: MemberRole | null | undefined, permissionDenied = false): boolean {
  if (permissionDenied || !actorRole || !isRole(actorRole)) return false
  return can({ role: actorRole }, 'member.manage', 'write')
}

/**
 * 仅返回当前操作者角色有权经普通邀请授予的角色列表：
 * - 复用 @platform/core canAssignRole（非 OWNER 不可授予 OWNER，且普通邀请永不包含 OWNER）；
 * - 若服务端显式下发 assignableRoles 子集，则取交集过滤。
 */
export function resolveAssignableInviteRoles(actorRole: MemberRole | null | undefined, serverAssignable?: readonly string[]): readonly AssignableInviteRole[] {
  if (!actorRole || !canActorManageMembers(actorRole)) return []
  const allowedByCore = ASSIGNABLE_INVITE_ROLES.filter((candidate) => canAssignRole({ role: actorRole }, null, candidate))
  if (!Array.isArray(serverAssignable)) return allowedByCore
  const serverSet = new Set(serverAssignable.filter((item): item is AssignableInviteRole => isAssignableInviteRole(item)))
  return allowedByCore.filter((role) => serverSet.has(role))
}

export function isSeatCapReached(activeSeats: number, seatLimit: number): boolean {
  if (!Number.isFinite(seatLimit) || seatLimit <= 0) return false
  return activeSeats >= seatLimit
}

export function buildInviteAcceptUrl(tokenOrUrl: string | null | undefined, origin?: string): string | null {
  if (typeof tokenOrUrl !== 'string') return null
  const trimmed = tokenOrUrl.trim()
  if (!trimmed || containsRawUuid(trimmed)) return null

  const cleanOrigin = typeof origin === 'string' && origin.trim() && origin.trim() !== 'null' ? origin.trim().replace(/\/+$/, '') : ''

  if (trimmed.startsWith('/invite/')) {
    return cleanOrigin ? `${cleanOrigin}${trimmed}` : trimmed
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (!parsed.pathname.startsWith('/invite/')) return null
      return parsed.toString()
    } catch {
      return null
    }
  }
  if (!SAFE_TOKEN_RE.test(trimmed)) return null
  const pathPart = `/invite/${encodeURIComponent(trimmed)}`
  return cleanOrigin ? `${cleanOrigin}${pathPart}` : pathPart
}

export function buildDefaultMembersSnapshot(input?: { rawTenantId?: string; rawUserId?: string }): MembersDirectorySnapshot {
  return {
    workspaceRef: makeShortCode(input?.rawTenantId ?? 'local-workspace', 'WSP'),
    accountRef: makeShortCode(input?.rawUserId ?? 'local-account', 'ACT'),
    backendConnected: false,
    permissionDenied: false,
    actorRole: null,
    seatLimit: DEFAULT_FREE_SEAT_LIMIT,
    activeSeats: 0,
    members: [],
    pendingInvites: [],
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function parseMemberStatus(raw: unknown): MemberStatus {
  if (typeof raw === 'string' && raw.trim().toUpperCase() === 'SUSPENDED') {
    return 'SUSPENDED'
  }
  return 'ACTIVE'
}

function normalizeSinglePendingInvite(item: unknown, idx: number, usedCodes: Set<string>, nowMs: number): PendingInviteRecord | null {
  if (!isPlainObject(item)) return null
  const rawId =
    typeof item.id === 'string' && item.id.trim() ? item.id.trim() : typeof item.inviteId === 'string' && item.inviteId.trim() ? item.inviteId.trim() : ''
  const rawEmail = typeof item.email === 'string' ? item.email.trim().toLowerCase() : ''
  const rawRole = typeof item.role === 'string' ? item.role.trim().toUpperCase() : ''

  if (!rawId || !rawEmail || !isAssignableInviteRole(rawRole)) return null

  const rawStatusUpper = typeof item.status === 'string' ? item.status.trim().toUpperCase() : 'PENDING'
  if (rawStatusUpper !== 'PENDING' && rawStatusUpper !== 'EXPIRED') {
    return null
  }

  let code = makeShortCode(rawId, 'INV')
  if (usedCodes.has(code)) {
    code = makeShortCode(`${rawId}:${idx}`, 'INV')
  }
  usedCodes.add(code)

  const rawCreated =
    typeof item.createdAt === 'string' && item.createdAt.trim()
      ? item.createdAt.trim()
      : typeof item.createdAtIso === 'string' && item.createdAtIso.trim()
        ? item.createdAtIso.trim()
        : ''
  const rawExpires =
    typeof item.expiresAt === 'string' && item.expiresAt.trim()
      ? item.expiresAt.trim()
      : typeof item.expiresAtIso === 'string' && item.expiresAtIso.trim()
        ? item.expiresAtIso.trim()
        : ''

  const expiresMs = rawExpires ? Date.parse(rawExpires) : Number.NaN
  const isExpired = rawStatusUpper === 'EXPIRED' || item.isExpired === true || (Number.isFinite(expiresMs) && expiresMs <= nowMs)

  return {
    code,
    targetId: rawId,
    email: redactRawUuid(rawEmail, 'EML'),
    role: rawRole,
    status: isExpired ? 'EXPIRED' : 'PENDING',
    createdAt: containsRawUuid(rawCreated) ? '' : rawCreated,
    expiresAt: containsRawUuid(rawExpires) ? '' : rawExpires,
    isExpired,
  }
}

export function normalizeMembersDirectoryPayload(
  rawMembersPayload: unknown,
  rawInvitesPayload?: unknown,
  nowMs = Date.now(),
):
  | {
      ok: true
      actorRole: MemberRole | null
      seatLimit: number
      activeSeats: number
      members: readonly WorkspaceMemberRecord[]
      pendingInvites: readonly PendingInviteRecord[]
      serverAssignableRoles?: readonly AssignableInviteRole[]
    }
  | { ok: false } {
  if (!isPlainObject(rawMembersPayload)) return { ok: false }
  const membersCandidate = Array.isArray(rawMembersPayload.members)
    ? rawMembersPayload.members
    : Array.isArray(rawMembersPayload.items)
      ? rawMembersPayload.items
      : null
  if (!membersCandidate) return { ok: false }

  const members: WorkspaceMemberRecord[] = []
  const usedMemberCodes = new Set<string>()

  for (let idx = 0; idx < membersCandidate.length; idx++) {
    const item = membersCandidate[idx]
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
    if (usedMemberCodes.has(code)) {
      code = makeShortCode(`${rawId}:${idx}`, 'MBR')
    }
    usedMemberCodes.add(code)

    const rawName = typeof item.name === 'string' ? item.name.trim() : typeof item.displayName === 'string' ? item.displayName.trim() : ''
    const rawLastLogin =
      typeof item.lastLoginAt === 'string' && item.lastLoginAt.trim()
        ? item.lastLoginAt.trim()
        : typeof item.lastSignInAt === 'string' && item.lastSignInAt.trim()
          ? item.lastSignInAt.trim()
          : null

    members.push({
      code,
      targetId: rawId,
      name: rawName ? redactRawUuid(rawName, 'MBR') : '',
      email: redactRawUuid(rawEmail, 'EML'),
      role: rawRole,
      status: parseMemberStatus(item.status),
      lastLoginAt: rawLastLogin && !containsRawUuid(rawLastLogin) ? rawLastLogin : null,
      ...(item.lastLoginHidden === true ? { lastLoginHidden: true } : {}),
      isCurrentUser: item.isCurrentUser === true || item.isSelf === true,
      ...(typeof item.version === 'number' ? { version: item.version } : {}),
    })
  }

  const rawActorRoleCandidate = rawMembersPayload.actorRole ?? rawMembersPayload.currentRole ?? rawMembersPayload.viewerRole
  const normalizedActorRoleStr = typeof rawActorRoleCandidate === 'string' ? rawActorRoleCandidate.trim().toUpperCase() : ''
  const currentSelfMember = members.find((m) => m.isCurrentUser)
  const actorRole: MemberRole | null = isRole(normalizedActorRoleStr) ? normalizedActorRoleStr : (currentSelfMember?.role ?? null)

  const rawSeatLimit = rawMembersPayload.seatLimit ?? rawMembersPayload.freeLimitMembers
  const seatLimit = typeof rawSeatLimit === 'number' && Number.isFinite(rawSeatLimit) && rawSeatLimit > 0 ? Math.floor(rawSeatLimit) : DEFAULT_FREE_SEAT_LIMIT

  const computedActive = members.filter((m) => m.status === 'ACTIVE').length
  const rawActiveSeats = rawMembersPayload.activeSeats
  const activeSeats =
    typeof rawActiveSeats === 'number' && Number.isFinite(rawActiveSeats) && rawActiveSeats >= 0
      ? Math.max(Math.floor(rawActiveSeats), computedActive)
      : computedActive

  // 待接受邀请来源：优先使用独立 /api/members/invites 响应，否则读取 /api/members 内联 invites / pendingInvites。
  // 遵循 A2-INVITE-SEAT-RETRY-DOT5：即使 activeSeats >= seatLimit，原待处理邀请也必须完整保留绝不丢弃。
  let invitesSource: unknown[] = []
  if (isPlainObject(rawInvitesPayload)) {
    if (Array.isArray(rawInvitesPayload.invites)) invitesSource = rawInvitesPayload.invites
    else if (Array.isArray(rawInvitesPayload.items)) invitesSource = rawInvitesPayload.items
  } else if (Array.isArray(rawMembersPayload.invites)) {
    invitesSource = rawMembersPayload.invites
  } else if (Array.isArray(rawMembersPayload.pendingInvites)) {
    invitesSource = rawMembersPayload.pendingInvites
  }

  const pendingInvites: PendingInviteRecord[] = []
  const usedInviteCodes = new Set<string>()
  for (let idx = 0; idx < invitesSource.length; idx++) {
    const parsedInvite = normalizeSinglePendingInvite(invitesSource[idx], idx, usedInviteCodes, nowMs)
    if (parsedInvite) {
      pendingInvites.push(parsedInvite)
    }
  }

  const serverAssignableRoles = Array.isArray(rawMembersPayload.assignableRoles)
    ? rawMembersPayload.assignableRoles
        .map((r) => (typeof r === 'string' ? r.trim().toUpperCase() : ''))
        .filter((r): r is AssignableInviteRole => isAssignableInviteRole(r))
    : undefined

  return {
    ok: true,
    actorRole,
    seatLimit,
    activeSeats,
    members,
    pendingInvites,
    ...(serverAssignableRoles ? { serverAssignableRoles } : {}),
  }
}

export function normalizeIssuedInvitePayload(raw: unknown, origin?: string, nowMs = Date.now()): { ok: true; receipt: IssuedInviteReceipt } | { ok: false } {
  if (!isPlainObject(raw)) return { ok: false }
  const inviteRaw = isPlainObject(raw.invite) ? raw.invite : raw
  const invite = normalizeSinglePendingInvite(inviteRaw, 0, new Set<string>(), nowMs)
  if (!invite) return { ok: false }

  const created = raw.created !== false
  // 严守诚实反馈铁律：仅当服务端明确返回 mailSent === true 时才认定已发信；未传或 false 一律按未发信展示手动复制链接。
  const mailSent = raw.mailSent === true
  const directUrl = typeof raw.inviteUrl === 'string' ? buildInviteAcceptUrl(raw.inviteUrl, origin) : null
  const tokenUrl = typeof raw.token === 'string' ? buildInviteAcceptUrl(raw.token, origin) : null

  return {
    ok: true,
    receipt: {
      invite,
      created,
      mailSent,
      inviteUrl: directUrl ?? tokenUrl,
    },
  }
}

export function upsertPendingInvite(list: readonly PendingInviteRecord[], nextInvite: PendingInviteRecord): readonly PendingInviteRecord[] {
  const filtered = list.filter((item) => item.code !== nextInvite.code && item.email.toLowerCase() !== nextInvite.email.toLowerCase())
  return [nextInvite, ...filtered]
}

export function removePendingInviteByCode(list: readonly PendingInviteRecord[], code: string): readonly PendingInviteRecord[] {
  return list.filter((item) => item.code !== code)
}

export function formatMemberTimestamp(iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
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
