// 团队成员角色权限矩阵、最后一位所有者防锁定硬保护与成员邀请纯同构领域模型（无客户端指令、零副作用）。

import { can, type Permission, type Role } from '@platform/core'

export const TEAM_ROLES = ['owner', 'admin', 'member', 'viewer'] as const
export const CANONICAL_TEAM_ROLES = ['owner', 'admin', 'sales', 'editor', 'finance', 'viewer'] as const
export type TeamRole = (typeof CANONICAL_TEAM_ROLES)[number] | (typeof TEAM_ROLES)[number]

/** A role as it is stored and chosen across canonical specialist roles and legacy synthetic fixtures. */
export type TeamRoleChoice = TeamRole
const STORED_ROLES: readonly string[] = ['owner', 'admin', 'editor', 'sales', 'finance', 'viewer']

function assignedRoleOf(raw: string | null | undefined): { readonly assignedRole?: TeamRoleChoice } {
  const value = String(raw ?? '')
    .trim()
    .toLowerCase()
  return STORED_ROLES.includes(value) ? { assignedRole: value as TeamRoleChoice } : {}
}

export const TEAM_CAPABILITY_DOMAINS = ['site_publish', 'inquiry_quote', 'wallet_invoice', 'team_management'] as const
export type TeamCapabilityDomain = (typeof TEAM_CAPABILITY_DOMAINS)[number]

export type CapabilityAccessLevel = 'full' | 'limited' | 'readonly' | 'none'

export type TeamShortRefPrefix = 'MBR' | 'INV' | 'ORG' | 'SCP' | 'REF'

/** The permissions each column of the table stands for; its cells follow the core permission matrix. */
const DOMAIN_PERMISSIONS = {
  site_publish: ['page.edit', 'site.publish'],
  inquiry_quote: ['inquiry.view', 'inquiry.reply', 'quote.create', 'quote.send'],
  wallet_invoice: ['wallet.manage'],
} as const satisfies Record<string, readonly Permission[]>

/** A right that needs a grant does not count until it is granted. */
function levelOf(role: Role, permissions: readonly Permission[]): CapabilityAccessLevel {
  const writes = permissions.filter((permission) => can({ role }, permission)).length
  if (writes === permissions.length) return 'full'
  if (writes > 0) return 'limited'
  return permissions.some((permission) => can({ role }, permission, 'read')) ? 'readonly' : 'none'
}

function capabilitiesOf(role: Role): Readonly<Record<TeamCapabilityDomain, CapabilityAccessLevel>> {
  const wallet = levelOf(role, DOMAIN_PERMISSIONS.wallet_invoice)
  return {
    site_publish: levelOf(role, DOMAIN_PERMISSIONS.site_publish),
    inquiry_quote: levelOf(role, DOMAIN_PERMISSIONS.inquiry_quote),
    // An admin reads statements and downloads invoices, which the table calls scoped access
    wallet_invoice: role === 'ADMIN' && wallet === 'readonly' ? 'limited' : wallet,
    // Every member reads the directory on this page; only owners manage owners
    team_management: role === 'OWNER' ? 'full' : can({ role }, 'member.manage') ? 'limited' : 'readonly',
  }
}

export const ROLE_CAPABILITY_MATRIX: Readonly<Record<TeamRole, Readonly<Record<TeamCapabilityDomain, CapabilityAccessLevel>>>> = {
  owner: capabilitiesOf('OWNER'),
  admin: capabilitiesOf('ADMIN'),
  sales: capabilitiesOf('SALES'),
  editor: capabilitiesOf('EDITOR'),
  finance: capabilitiesOf('FINANCE'),
  viewer: capabilitiesOf('VIEWER'),
  // not a stored role: kept for older synthetic data
  member: {
    site_publish: 'limited',
    inquiry_quote: 'limited',
    wallet_invoice: 'none',
    team_management: 'readonly',
  },
} as const

export const TEAM_API_ENDPOINTS = {
  workspace: '/api/team/roles-invite',
  memberRole: (memberId: string): string => `/api/team/members/${encodeURIComponent(memberId)}/role`,
  memberRemove: (memberId: string): string => `/api/team/members/${encodeURIComponent(memberId)}`,
  invitations: '/api/team/invitations',
  invitationResend: (invitationId: string): string => `/api/team/invitations/${encodeURIComponent(invitationId)}/resend`,
  invitationRevoke: (invitationId: string): string => `/api/team/invitations/${encodeURIComponent(invitationId)}`,
} as const

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const EMAIL_FORMAT_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

export function toShortTeamRef(rawId: string, prefix: TeamShortRefPrefix = 'REF'): string {
  const cleaned = String(rawId ?? '').trim()
  if (!cleaned) return `${prefix}-00000000`
  return `${prefix}-${fnv1aHex(cleaned.toLowerCase())}`
}

export function redactRawUuids(value: string, prefix: TeamShortRefPrefix = 'REF'): string {
  if (!value) return ''
  return String(value).replace(RAW_UUID_GLOBAL_RE, (matched) => toShortTeamRef(matched, prefix))
}

export function buildTeamScopeKey(tenantId: string, userId: string, locale: string): string {
  return `team-scope-${fnv1aHex(`${tenantId}:${userId}:${locale}`)}`
}

export function normalizeTeamRole(raw: string | null | undefined): TeamRole {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (normalized === 'owner') return 'owner'
  if (normalized === 'admin') return 'admin'
  if (normalized === 'sales') return 'sales'
  if (normalized === 'editor') return 'editor'
  if (normalized === 'finance') return 'finance'
  if (normalized === 'member') return 'member'
  if (normalized === 'viewer' || normalized === 'readonly' || normalized === 'read_only') return 'viewer'
  return 'viewer'
}

export function sanitizeManualInvitePath(rawUrl: string | null | undefined): string | null {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return redactRawUuids(trimmed, 'INV')
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return redactRawUuids(parsed.toString(), 'INV')
    }
  } catch {
    return null
  }
  return null
}

export interface TeamMemberInput {
  readonly id: string
  readonly displayName: string
  readonly email: string
  readonly role: TeamRole | string
  readonly assignedRole?: string
  readonly status?: 'active' | 'suspended' | string
  readonly version?: number
  readonly isCurrentUser?: boolean
  readonly lastActiveAtIso?: string | null
}

export interface TeamInvitationInput {
  readonly id: string
  readonly email: string
  readonly role: TeamRole | string
  readonly assignedRole?: string
  readonly status?: 'pending' | 'expired' | 'revoked' | string
  readonly expiresAtIso: string
  readonly invitedByDisplay?: string | null
  readonly manualInviteUrl?: string | null
  readonly sentCount?: number
}

export interface TeamWorkspaceSnapshotInput {
  readonly actorRole?: TeamRole | string | null
  readonly actorMemberId?: string | null
  readonly emailConfigured?: boolean
  readonly seatLimit?: number | null
  readonly members?: readonly TeamMemberInput[]
  readonly invitations?: readonly TeamInvitationInput[]
}

export interface NormalizedTeamMember {
  readonly id: string
  readonly shortRef: string
  readonly displayName: string
  readonly email: string
  readonly role: TeamRole
  readonly assignedRole?: TeamRoleChoice
  readonly status: 'active' | 'suspended'
  readonly version: number
  readonly isCurrentUser: boolean
  readonly lastActiveAtIso: string | null
}

export interface NormalizedTeamInvitation {
  readonly id: string
  readonly shortRef: string
  readonly email: string
  readonly role: TeamRole
  readonly assignedRole?: TeamRoleChoice
  readonly status: 'pending' | 'expired' | 'revoked'
  readonly expiresAtIso: string
  readonly invitedByDisplay: string | null
  readonly manualInviteUrl: string | null
  readonly sentCount: number
}

export interface NormalizedTeamWorkspaceSnapshot {
  readonly actorRole: TeamRole
  readonly actorMemberShortRef: string | null
  readonly emailConfigured: boolean
  readonly seatLimit: number | null
  readonly members: readonly NormalizedTeamMember[]
  readonly invitations: readonly NormalizedTeamInvitation[]
}

export function normalizeTeamMember(input: TeamMemberInput, index = 0): NormalizedTeamMember {
  const rawId = String(input.id ?? '').trim() || `member-${index + 1}`
  const shortRef = toShortTeamRef(rawId, 'MBR')
  const rawName = redactRawUuids(String(input.displayName ?? '').trim(), 'MBR')
  const email = redactRawUuids(
    String(input.email ?? '')
      .trim()
      .toLowerCase(),
    'MBR',
  )
  const statusNorm =
    String(input.status ?? 'active')
      .trim()
      .toLowerCase() === 'suspended'
      ? 'suspended'
      : 'active'
  const parsedVersion = typeof input.version === 'number' && Number.isInteger(input.version) && input.version >= 1 ? input.version : 1

  return {
    id: rawId,
    shortRef,
    displayName: rawName || email || shortRef,
    email,
    role: normalizeTeamRole(input.role),
    ...assignedRoleOf(input.assignedRole),
    status: statusNorm,
    version: parsedVersion,
    isCurrentUser: Boolean(input.isCurrentUser),
    lastActiveAtIso: input.lastActiveAtIso ? String(input.lastActiveAtIso).trim() : null,
  }
}

export function normalizeTeamInvitation(input: TeamInvitationInput, index = 0): NormalizedTeamInvitation {
  const rawId = String(input.id ?? '').trim() || `invite-${index + 1}`
  const shortRef = toShortTeamRef(rawId, 'INV')
  const rawStatus = String(input.status ?? 'pending')
    .trim()
    .toLowerCase()
  const status: 'pending' | 'expired' | 'revoked' = rawStatus === 'expired' ? 'expired' : rawStatus === 'revoked' ? 'revoked' : 'pending'
  const sentCount = typeof input.sentCount === 'number' && Number.isInteger(input.sentCount) && input.sentCount >= 1 ? input.sentCount : 1

  return {
    id: rawId,
    shortRef,
    email: redactRawUuids(
      String(input.email ?? '')
        .trim()
        .toLowerCase(),
      'INV',
    ),
    role: normalizeTeamRole(input.role),
    ...assignedRoleOf(input.assignedRole),
    status,
    expiresAtIso: String(input.expiresAtIso ?? '').trim(),
    invitedByDisplay: input.invitedByDisplay ? redactRawUuids(String(input.invitedByDisplay).trim(), 'MBR') : null,
    manualInviteUrl: sanitizeManualInvitePath(input.manualInviteUrl),
    sentCount,
  }
}

export function normalizeTeamWorkspaceSnapshot(input: TeamWorkspaceSnapshotInput): NormalizedTeamWorkspaceSnapshot {
  const actorRole = normalizeTeamRole(input.actorRole ?? 'viewer')
  const actorMemberShortRef = input.actorMemberId ? toShortTeamRef(input.actorMemberId, 'MBR') : null
  const seatLimit = typeof input.seatLimit === 'number' && Number.isInteger(input.seatLimit) && input.seatLimit > 0 ? input.seatLimit : null
  const members = (input.members ?? []).map((m, idx) => normalizeTeamMember(m, idx))
  const invitations = (input.invitations ?? []).map((inv, idx) => normalizeTeamInvitation(inv, idx)).filter((inv) => inv.status === 'pending')

  return {
    actorRole,
    actorMemberShortRef,
    emailConfigured: Boolean(input.emailConfigured),
    seatLimit,
    members,
    invitations,
  }
}

export function countActiveOwners(members: readonly NormalizedTeamMember[]): number {
  let count = 0
  for (const member of members) {
    if (member.role === 'owner' && member.status === 'active') {
      count += 1
    }
  }
  return count
}

export interface ActorWorkspaceAccess {
  readonly actorRole: TeamRole
  readonly isReadOnlyView: boolean
  readonly canInvite: boolean
  readonly canManageMembers: boolean
  readonly canAssignOwner: boolean
}

const NON_MANAGER_TEAM_ROLES: ReadonlySet<TeamRole> = new Set(['sales', 'editor', 'finance', 'member', 'viewer'])

export function evaluateActorWorkspaceAccess(actorRole: TeamRole, forbidden403 = false): ActorWorkspaceAccess {
  if (forbidden403 || NON_MANAGER_TEAM_ROLES.has(actorRole)) {
    return {
      actorRole,
      isReadOnlyView: true,
      canInvite: false,
      canManageMembers: false,
      canAssignOwner: false,
    }
  }
  if (actorRole === 'admin') {
    return {
      actorRole,
      isReadOnlyView: false,
      canInvite: true,
      canManageMembers: true,
      canAssignOwner: false,
    }
  }
  return {
    actorRole: 'owner',
    isReadOnlyView: false,
    canInvite: true,
    canManageMembers: true,
    canAssignOwner: true,
  }
}

export type MemberMutationReason =
  | 'ALLOWED'
  | 'READONLY_ACTOR'
  | 'LAST_OWNER_LOCKOUT'
  | 'ADMIN_CANNOT_MUTATE_OWNER'
  | 'ADMIN_CANNOT_GRANT_OWNER'
  | 'NO_OP_SAME_ROLE'
  | 'MEMBER_NOT_FOUND'

export interface MemberMutationDecision {
  readonly allowed: boolean
  readonly requiresConfirmDialog: boolean
  readonly reason: MemberMutationReason
}

export interface EvaluateMemberMutationParams {
  readonly actorRole: TeamRole
  readonly forbidden403?: boolean
  readonly members: readonly NormalizedTeamMember[]
  readonly targetMemberId: string
  readonly intent: 'change-role' | 'remove'
  readonly nextRole?: TeamRole
  /** set when the choice is finer than the group: editor to sales stays 'member' but is a change */
  readonly nextAssignedRole?: TeamRoleChoice
}

/**
 * 最后一位所有者防锁定硬保护与角色任免边界判定：
 * - sales / editor / finance / member / viewer 或 403 -> 全局只读拦截；
 * - 组织内仅剩 1 位活跃 owner 时，任何对该唯一 owner 的降权或移除一律拒绝（LAST_OWNER_LOCKOUT）；
 * - admin 不可变更或移除 owner，亦不可委任新 owner；
 * - 移除任意成员、委任新 owner 或降权既有 owner 均要求原生 <dialog> 二次确认。
 */
export function evaluateMemberMutationGuard({
  actorRole,
  forbidden403 = false,
  members,
  targetMemberId,
  intent,
  nextRole,
  nextAssignedRole,
}: EvaluateMemberMutationParams): MemberMutationDecision {
  const access = evaluateActorWorkspaceAccess(actorRole, forbidden403)
  if (access.isReadOnlyView) {
    return { allowed: false, requiresConfirmDialog: false, reason: 'READONLY_ACTOR' }
  }

  const target = members.find((m) => m.id === targetMemberId || m.shortRef === targetMemberId)
  if (!target) {
    return { allowed: false, requiresConfirmDialog: false, reason: 'MEMBER_NOT_FOUND' }
  }

  if (intent === 'change-role') {
    if (!nextRole || (nextRole === target.role && (nextAssignedRole ?? nextRole) === (target.assignedRole ?? target.role))) {
      return { allowed: false, requiresConfirmDialog: false, reason: 'NO_OP_SAME_ROLE' }
    }
  }

  if (actorRole === 'admin' && target.role === 'owner') {
    return { allowed: false, requiresConfirmDialog: false, reason: 'ADMIN_CANNOT_MUTATE_OWNER' }
  }

  if (actorRole === 'admin' && intent === 'change-role' && nextRole === 'owner') {
    return { allowed: false, requiresConfirmDialog: false, reason: 'ADMIN_CANNOT_GRANT_OWNER' }
  }

  const activeOwnerCount = countActiveOwners(members)
  if (target.role === 'owner' && target.status === 'active' && activeOwnerCount <= 1) {
    if (intent === 'remove' || (intent === 'change-role' && nextRole !== 'owner')) {
      return {
        allowed: false,
        requiresConfirmDialog: false,
        reason: 'LAST_OWNER_LOCKOUT',
      }
    }
  }

  const requiresConfirmDialog = intent === 'remove' || target.role === 'owner' || nextRole === 'owner'
  return {
    allowed: true,
    requiresConfirmDialog,
    reason: 'ALLOWED',
  }
}

export function filterTeamMembers(
  members: readonly NormalizedTeamMember[],
  filter: { readonly roleFilter?: 'all' | TeamRole; readonly query?: string },
): readonly NormalizedTeamMember[] {
  const roleFilter = filter.roleFilter ?? 'all'
  const query = String(filter.query ?? '')
    .trim()
    .toLowerCase()

  return members.filter((member) => {
    const effectiveRole = member.assignedRole ?? member.role
    if (roleFilter !== 'all' && member.role !== roleFilter && effectiveRole !== roleFilter) {
      return false
    }
    if (!query) return true
    return member.displayName.toLowerCase().includes(query) || member.email.toLowerCase().includes(query) || member.shortRef.toLowerCase().includes(query)
  })
}

export type InvitationValidationErrorCode =
  | 'EMAIL_REQUIRED'
  | 'INVALID_EMAIL_FORMAT'
  | 'ALREADY_MEMBER'
  | 'DUPLICATE_PENDING_INVITE'
  | 'SEAT_LIMIT_REACHED'
  | 'FORBIDDEN_ROLE'
  | 'ADMIN_CANNOT_INVITE_OWNER'

export type InvitationValidationResult =
  | { readonly ok: true; readonly normalizedEmail: string; readonly role: TeamRole }
  | { readonly ok: false; readonly code: InvitationValidationErrorCode }

export interface ValidateInvitationDraftParams {
  readonly rawEmail: string
  readonly role: TeamRole
  readonly actorRole: TeamRole
  readonly members: readonly NormalizedTeamMember[]
  readonly invitations: readonly NormalizedTeamInvitation[]
  readonly seatLimit?: number | null
  readonly nowMs?: number
}

export function validateInvitationDraft({
  rawEmail,
  role,
  actorRole,
  members,
  invitations,
  seatLimit,
  nowMs,
}: ValidateInvitationDraftParams): InvitationValidationResult {
  if (NON_MANAGER_TEAM_ROLES.has(actorRole)) {
    return { ok: false, code: 'FORBIDDEN_ROLE' }
  }
  if (actorRole === 'admin' && role === 'owner') {
    return { ok: false, code: 'ADMIN_CANNOT_INVITE_OWNER' }
  }

  const normalizedEmail = String(rawEmail ?? '')
    .trim()
    .toLowerCase()
  if (!normalizedEmail) {
    return { ok: false, code: 'EMAIL_REQUIRED' }
  }
  if (normalizedEmail.length > 254 || !EMAIL_FORMAT_RE.test(normalizedEmail)) {
    return { ok: false, code: 'INVALID_EMAIL_FORMAT' }
  }

  if (members.some((m) => m.email.toLowerCase() === normalizedEmail)) {
    return { ok: false, code: 'ALREADY_MEMBER' }
  }

  const referenceNow = nowMs ?? Date.now()
  const activePendingInvites = invitations.filter((inv) => {
    if (inv.status !== 'pending') return false
    const parsedExp = Date.parse(inv.expiresAtIso)
    if (Number.isFinite(parsedExp) && parsedExp <= referenceNow) return false
    return true
  })

  if (activePendingInvites.some((inv) => inv.email.toLowerCase() === normalizedEmail)) {
    return { ok: false, code: 'DUPLICATE_PENDING_INVITE' }
  }

  if (typeof seatLimit === 'number' && seatLimit > 0) {
    const activeMembersCount = members.filter((m) => m.status === 'active').length
    if (activeMembersCount + activePendingInvites.length >= seatLimit) {
      return { ok: false, code: 'SEAT_LIMIT_REACHED' }
    }
  }

  return {
    ok: true,
    normalizedEmail,
    role,
  }
}

export interface InviteCountdownResult {
  readonly expired: boolean
  readonly remainingDays: number
  readonly remainingHours: number
  readonly remainingMinutes: number
  readonly urgency: 'expired' | 'critical' | 'normal'
}

export function computeInviteCountdown(expiresAtIso: string, nowMs = Date.now()): InviteCountdownResult {
  const expiresMs = Date.parse(expiresAtIso)
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      expired: true,
      remainingDays: 0,
      remainingHours: 0,
      remainingMinutes: 0,
      urgency: 'expired',
    }
  }

  const diffMs = expiresMs - nowMs
  const totalMinutes = Math.max(1, Math.floor(diffMs / 60_000))
  const remainingDays = Math.floor(totalMinutes / (60 * 24))
  const remainingHours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const remainingMinutes = totalMinutes % 60

  return {
    expired: false,
    remainingDays,
    remainingHours,
    remainingMinutes,
    urgency: diffMs <= 24 * 60 * 60 * 1000 ? 'critical' : 'normal',
  }
}
