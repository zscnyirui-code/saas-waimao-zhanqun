// 成员离任交接、原首次响应截止时间防重置保护与活跃会话即时吊销纯同构领域模型（无客户端指令、零副作用）。

export const OFFBOARD_MEMBER_ROLES = ['owner', 'admin', 'sales', 'member', 'editor', 'finance', 'viewer'] as const
export type OffboardMemberRole = (typeof OFFBOARD_MEMBER_ROLES)[number]

export type OffboardMemberStatus = 'active' | 'offboarded'

export type OpenWorkKind = 'inquiry' | 'followup'

export const OFFBOARD_WORKFLOW_STATES = [
  'start',
  'check_open_work',
  'completed_receipt',
  'stale_conflict',
  'cancelled_kept',
  'forbidden_deny',
  'already_offboarded_readonly',
  'degraded_501',
  'error_500',
] as const
export type OffboardWorkflowState = (typeof OFFBOARD_WORKFLOW_STATES)[number]

export type OffboardShortRefPrefix = 'MBR' | 'INQ' | 'FLW' | 'RCP' | 'WSP' | 'REF'

export const MEMBER_OFFBOARD_ENDPOINTS = {
  members: '/api/members',
  openWork: (memberId: string): string => `/api/members/${encodeURIComponent(memberId)}/open-work`,
  offboard: (memberId: string): string => `/api/members/${encodeURIComponent(memberId)}/offboard`,
} as const

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SIX_DIGIT_CODE_RE = /^\d{6}$/

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(String(value ?? ''))
}

export function toShortOffboardRef(rawId: string, prefix: OffboardShortRefPrefix = 'REF'): string {
  const cleaned = String(rawId ?? '').trim()
  if (!cleaned) return `${prefix}-00000000`
  return `${prefix}-${fnv1aHex(cleaned.toLowerCase())}`
}

export function redactRawUuids(value: string, prefix: OffboardShortRefPrefix = 'REF'): string {
  if (!value) return ''
  return String(value).replace(RAW_UUID_GLOBAL_RE, (matched) => toShortOffboardRef(matched, prefix))
}

export function buildOffboardScopeKey(tenantId: string, userId: string, locale: string): string {
  return `offboard-scope-${fnv1aHex(`${tenantId}:${userId}:${locale}`)}`
}

export function normalizeOffboardRole(raw: string | null | undefined): OffboardMemberRole {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (normalized === 'owner') return 'owner'
  if (normalized === 'admin') return 'admin'
  if (normalized === 'sales') return 'sales'
  if (normalized === 'member') return 'member'
  if (normalized === 'editor') return 'editor'
  if (normalized === 'finance') return 'finance'
  if (normalized === 'viewer' || normalized === 'readonly' || normalized === 'read_only') return 'viewer'
  return 'viewer'
}

export function normalizeMemberStatus(raw: string | null | undefined): OffboardMemberStatus {
  const normalized = String(raw ?? 'active')
    .trim()
    .toLowerCase()
  if (normalized === 'offboarded' || normalized === 'suspended' || normalized === 'removed' || normalized === 'inactive') {
    return 'offboarded'
  }
  return 'active'
}

/**
 * 仅工作区所有者（owner）且未收到服务端 403 拒绝时，允许发起成员离任交接与活跃会话吊销。
 */
export function canActorOffboardMembers(actorRole: string | null | undefined, forbidden403 = false): boolean {
  if (forbidden403) return false
  return normalizeOffboardRole(actorRole) === 'owner'
}

/**
 * 判定成员是否具备询盘跟进与处理权限：
 * - 只读角色（viewer）在任何情形下一律返回 false；
 * - 若显式传入布尔值 canHandleInquiries，则以此为准；
 * - 若传入细粒度权限列表 permissions，则检查是否具备 inquiry.reply / inquiry_followup / inquiry.handle；
 * - 默认按组织角色判定：owner / admin / sales / member 具备询盘处理权限，editor / finance 默认不具备。
 */
export function hasInquiryFollowupPermission(input: {
  readonly role: OffboardMemberRole
  readonly canHandleInquiries?: boolean | null
  readonly permissions?: readonly string[] | null
}): boolean {
  if (input.role === 'viewer') {
    return false
  }
  if (typeof input.canHandleInquiries === 'boolean') {
    return input.canHandleInquiries
  }
  if (Array.isArray(input.permissions) && input.permissions.length > 0) {
    const normalizedPerms = new Set(input.permissions.map((p) => String(p).trim().toLowerCase()))
    return normalizedPerms.has('inquiry.reply') || normalizedPerms.has('inquiry_followup') || normalizedPerms.has('inquiry.handle')
  }
  return input.role === 'owner' || input.role === 'admin' || input.role === 'sales' || input.role === 'member'
}

export interface OffboardMemberInput {
  readonly id: string
  readonly displayName?: string | null
  readonly name?: string | null
  readonly email: string
  readonly role: OffboardMemberRole | string
  readonly status?: OffboardMemberStatus | string | null
  readonly version?: number | null
  readonly workspaceId?: string | null
  readonly canHandleInquiries?: boolean | null
  readonly permissions?: readonly string[] | null
  readonly openInquiryCount?: number | null
  readonly isCurrentUser?: boolean | null
  readonly offboardedAtIso?: string | null
  readonly handoffAssigneeName?: string | null
  readonly handoffAssigneeEmail?: string | null
  readonly archivedTransferredCount?: number | null
  readonly sessionsRevoked?: boolean | null
}

export interface NormalizedOffboardMember {
  readonly id: string
  readonly shortRef: string
  readonly displayName: string
  readonly email: string
  readonly role: OffboardMemberRole
  readonly status: OffboardMemberStatus
  readonly version: number
  readonly workspaceId: string | null
  readonly canHandleInquiries: boolean
  readonly openInquiryCount: number | null
  readonly isCurrentUser: boolean
  readonly offboardedAtIso: string | null
  readonly handoffAssigneeName: string | null
  readonly handoffAssigneeEmail: string | null
  readonly archivedTransferredCount: number
  readonly sessionsRevoked: boolean
}

export interface OpenWorkItemInput {
  readonly id: string
  readonly kind?: OpenWorkKind | string | null
  readonly buyerName: string
  readonly buyerCompany?: string | null
  readonly subject: string
  readonly firstResponseDeadlineIso: string
}

export interface NormalizedOpenWorkItem {
  readonly id: string
  readonly shortRef: string
  readonly kind: OpenWorkKind
  readonly buyerName: string
  readonly buyerCompany: string | null
  readonly subject: string
  readonly firstResponseDeadlineIso: string
}

export interface OpenWorkSnapshotInput {
  readonly memberId?: string | null
  readonly expectedVersion?: number | null
  readonly items?: readonly OpenWorkItemInput[] | null
}

export interface NormalizedOpenWorkSnapshot {
  readonly memberShortRef: string | null
  readonly expectedVersion: number | null
  readonly items: readonly NormalizedOpenWorkItem[]
}

export interface OffboardWorkspaceSnapshotInput {
  readonly actorRole?: OffboardMemberRole | string | null
  readonly actorMemberId?: string | null
  readonly workspaceId?: string | null
  readonly members?: readonly OffboardMemberInput[] | null
}

export interface NormalizedOffboardWorkspaceSnapshot {
  readonly actorRole: OffboardMemberRole
  readonly actorMemberShortRef: string | null
  readonly workspaceId: string | null
  readonly canOffboardMembers: boolean
  readonly members: readonly NormalizedOffboardMember[]
}

export function normalizeOffboardMember(input: OffboardMemberInput, index = 0): NormalizedOffboardMember {
  const rawId = String(input.id ?? '').trim() || `member-${index + 1}`
  const shortRef = toShortOffboardRef(rawId, 'MBR')
  const rawDisplay = String(input.displayName ?? input.name ?? '').trim()
  const safeName = redactRawUuids(rawDisplay, 'MBR')
  const safeEmail = redactRawUuids(
    String(input.email ?? '')
      .trim()
      .toLowerCase(),
    'MBR',
  )
  const role = normalizeOffboardRole(input.role)
  const status = normalizeMemberStatus(input.status)
  const version = typeof input.version === 'number' && Number.isInteger(input.version) && input.version >= 1 ? input.version : 1
  const workspaceId = input.workspaceId ? String(input.workspaceId).trim() : null
  const canHandleInquiries = hasInquiryFollowupPermission({
    role,
    canHandleInquiries: input.canHandleInquiries,
    permissions: input.permissions,
  })
  const openInquiryCount =
    typeof input.openInquiryCount === 'number' && Number.isFinite(input.openInquiryCount) && input.openInquiryCount >= 0
      ? Math.floor(input.openInquiryCount)
      : null
  const archivedTransferredCount =
    typeof input.archivedTransferredCount === 'number' && Number.isFinite(input.archivedTransferredCount) && input.archivedTransferredCount >= 0
      ? Math.floor(input.archivedTransferredCount)
      : 0

  return {
    id: rawId,
    shortRef,
    displayName: safeName || safeEmail || shortRef,
    email: safeEmail,
    role,
    status,
    version,
    workspaceId,
    canHandleInquiries,
    openInquiryCount,
    isCurrentUser: Boolean(input.isCurrentUser),
    offboardedAtIso: input.offboardedAtIso ? redactRawUuids(String(input.offboardedAtIso).trim(), 'REF') : null,
    handoffAssigneeName: input.handoffAssigneeName ? redactRawUuids(String(input.handoffAssigneeName).trim(), 'MBR') : null,
    handoffAssigneeEmail: input.handoffAssigneeEmail ? redactRawUuids(String(input.handoffAssigneeEmail).trim().toLowerCase(), 'MBR') : null,
    archivedTransferredCount,
    sessionsRevoked: status === 'offboarded' ? (input.sessionsRevoked ?? true) : Boolean(input.sessionsRevoked),
  }
}

export function normalizeOffboardWorkspaceSnapshot(input: OffboardWorkspaceSnapshotInput): NormalizedOffboardWorkspaceSnapshot {
  const actorRole = normalizeOffboardRole(input.actorRole ?? 'viewer')
  const actorMemberShortRef = input.actorMemberId ? toShortOffboardRef(input.actorMemberId, 'MBR') : null
  const workspaceId = input.workspaceId ? String(input.workspaceId).trim() : null
  const members = (input.members ?? []).map((member, idx) => normalizeOffboardMember(member, idx))

  return {
    actorRole,
    actorMemberShortRef,
    workspaceId,
    canOffboardMembers: canActorOffboardMembers(actorRole, false),
    members,
  }
}

export function normalizeOpenWorkItem(input: OpenWorkItemInput, index = 0): NormalizedOpenWorkItem {
  const rawId = String(input.id ?? '').trim() || `work-${index + 1}`
  const rawKind = String(input.kind ?? 'inquiry')
    .trim()
    .toLowerCase()
  const kind: OpenWorkKind = rawKind === 'followup' || rawKind === 'follow_up' ? 'followup' : 'inquiry'
  const prefix: OffboardShortRefPrefix = kind === 'followup' ? 'FLW' : 'INQ'
  const shortRef = toShortOffboardRef(rawId, prefix)
  const buyerName = redactRawUuids(String(input.buyerName ?? '').trim(), 'REF') || shortRef
  const buyerCompany = input.buyerCompany ? redactRawUuids(String(input.buyerCompany).trim(), 'REF') : null
  const subject = redactRawUuids(String(input.subject ?? '').trim(), 'REF') || shortRef
  const firstResponseDeadlineIso = redactRawUuids(String(input.firstResponseDeadlineIso ?? '').trim(), 'REF')

  return {
    id: rawId,
    shortRef,
    kind,
    buyerName,
    buyerCompany,
    subject,
    firstResponseDeadlineIso,
  }
}

export function normalizeOpenWorkSnapshot(input: OpenWorkSnapshotInput): NormalizedOpenWorkSnapshot {
  const memberShortRef = input.memberId ? toShortOffboardRef(input.memberId, 'MBR') : null
  const expectedVersion =
    typeof input.expectedVersion === 'number' && Number.isInteger(input.expectedVersion) && input.expectedVersion >= 1 ? input.expectedVersion : null
  const items = (input.items ?? []).map((item, idx) => normalizeOpenWorkItem(item, idx))

  return {
    memberShortRef,
    expectedVersion,
    items,
  }
}

/**
 * 合格接手人严格筛选：
 * 1. 必须处于同工作区（若携带 workspaceId 则严格匹配）；
 * 2. 必须为在职活跃状态（status === 'active'，已离任/已停用一律排除）；
 * 3. 严禁选择待离任成员本人；
 * 4. 必须具备询盘跟进处理权限（只读 viewer 及无询盘处理权限角色一律排除）。
 */
export function filterEligibleAssignees(params: {
  readonly members: readonly NormalizedOffboardMember[]
  readonly departingMemberId: string
  readonly workspaceId?: string | null
}): readonly NormalizedOffboardMember[] {
  const targetKey = String(params.departingMemberId ?? '').trim()
  const activeWorkspace = params.workspaceId ? String(params.workspaceId).trim() : null

  return params.members.filter((candidate) => {
    if (candidate.status !== 'active') return false
    if (candidate.id === targetKey || candidate.shortRef === targetKey) return false
    if (candidate.role === 'viewer' || !candidate.canHandleInquiries) return false
    if (activeWorkspace && candidate.workspaceId && candidate.workspaceId !== activeWorkspace) {
      return false
    }
    return true
  })
}

export function filterOffboardDirectoryMembers(
  members: readonly NormalizedOffboardMember[],
  filter: { readonly statusFilter?: 'all' | OffboardMemberStatus; readonly query?: string; readonly workspaceId?: string | null },
): readonly NormalizedOffboardMember[] {
  const statusFilter = filter.statusFilter ?? 'all'
  const query = String(filter.query ?? '')
    .trim()
    .toLowerCase()
  const activeWorkspace = filter.workspaceId ? String(filter.workspaceId).trim() : null

  return members.filter((member) => {
    if (activeWorkspace && member.workspaceId && member.workspaceId !== activeWorkspace) {
      return false
    }
    if (statusFilter !== 'all' && member.status !== statusFilter) {
      return false
    }
    if (!query) return true
    return member.displayName.toLowerCase().includes(query) || member.email.toLowerCase().includes(query) || member.shortRef.toLowerCase().includes(query)
  })
}

export function validateSixDigitDynamicCode(rawCode: string): boolean {
  const trimmed = String(rawCode ?? '').trim()
  return SIX_DIGIT_CODE_RE.test(trimmed)
}

export interface PreservedDeadlineEntry {
  readonly workItemId: string
  readonly firstResponseDeadlineIso: string
}

export interface OffboardSubmissionPayload {
  readonly assigneeMemberId: string
  readonly expectedVersion: number
  readonly verificationCode: string
  readonly preserveFirstResponseDeadline: true
  readonly preservedDeadlines: readonly PreservedDeadlineEntry[]
}

export function buildOffboardSubmissionPayload(params: {
  readonly assigneeMemberId: string
  readonly expectedVersion: number
  readonly verificationCode: string
  readonly openWorkItems: readonly NormalizedOpenWorkItem[]
}): OffboardSubmissionPayload {
  return {
    assigneeMemberId: String(params.assigneeMemberId).trim(),
    expectedVersion: params.expectedVersion,
    verificationCode: String(params.verificationCode).trim(),
    preserveFirstResponseDeadline: true,
    preservedDeadlines: params.openWorkItems.map((item) => ({
      workItemId: item.id,
      firstResponseDeadlineIso: item.firstResponseDeadlineIso,
    })),
  }
}

export interface VerifiedTransferredDeadlineItem {
  readonly shortRef: string
  readonly kind: OpenWorkKind
  readonly buyerName: string
  readonly subject: string
  readonly originalFirstResponseDeadlineIso: string
  readonly transferredFirstResponseDeadlineIso: string
  readonly deadlinePreservedExact: boolean
}

export interface NormalizedOffboardReceipt {
  readonly receiptShortRef: string
  readonly departingMemberShortRef: string
  readonly departingMemberName: string
  readonly departingMemberEmail: string
  readonly assigneeShortRef: string
  readonly assigneeName: string
  readonly assigneeEmail: string
  readonly offboardedAtIso: string
  readonly sessionsRevoked: boolean
  readonly revokedSessionCount: number
  /** The removed member's open quotes and waiting approvals; `id` is the quote's, a draft has no number yet. */
  readonly openQuotes: readonly OffboardQuoteRef[]
  readonly waitingApprovals: readonly OffboardQuoteRef[]
  /** The workspace's reply address when it is the removed member's own. */
  readonly replyToAddress: string | null
  readonly allDeadlinesPreserved: boolean
  readonly transferredItems: readonly VerifiedTransferredDeadlineItem[]
}

export interface OffboardQuoteRef {
  readonly id: string
  readonly number: string | null
  readonly buyer: string | null
  readonly total: string
}

const quoteRefs = (value: unknown): OffboardQuoteRef[] =>
  (Array.isArray(value) ? value : []).filter((q): q is OffboardQuoteRef => typeof q?.id === 'string' && typeof q?.total === 'string')

export function normalizeOffboardReceipt(params: {
  readonly response: Record<string, unknown> | null
  readonly departingMember: NormalizedOffboardMember
  readonly assignee: NormalizedOffboardMember
  readonly originalOpenWorkItems: readonly NormalizedOpenWorkItem[]
  readonly nowIso?: string
}): NormalizedOffboardReceipt {
  const raw = params.response ?? {}
  const rawReceiptId = typeof raw.receiptId === 'string' && raw.receiptId.trim() ? raw.receiptId.trim() : `${params.departingMember.id}:${params.assignee.id}`
  const receiptShortRef = toShortOffboardRef(rawReceiptId, 'RCP')
  const offboardedAtIso =
    typeof raw.offboardedAtIso === 'string' && raw.offboardedAtIso.trim()
      ? redactRawUuids(raw.offboardedAtIso.trim(), 'REF')
      : (params.nowIso ?? new Date().toISOString())

  const sessionsRevoked = typeof raw.sessionsRevoked === 'boolean' ? raw.sessionsRevoked : true
  const revokedSessionCount =
    typeof raw.revokedSessionCount === 'number' && Number.isFinite(raw.revokedSessionCount) && raw.revokedSessionCount >= 0
      ? Math.floor(raw.revokedSessionCount)
      : 0

  const serverItemsRaw = Array.isArray(raw.transferredItems) ? raw.transferredItems : []
  const serverDeadlineById = new Map<string, string>()
  for (const entry of serverItemsRaw) {
    if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>
      const id = typeof rec.id === 'string' ? rec.id.trim() : ''
      const dl = typeof rec.firstResponseDeadlineIso === 'string' ? rec.firstResponseDeadlineIso.trim() : ''
      if (id && dl) {
        serverDeadlineById.set(id, redactRawUuids(dl, 'REF'))
      }
    }
  }

  const transferredItems: VerifiedTransferredDeadlineItem[] = params.originalOpenWorkItems.map((orig) => {
    const transferredDeadline = serverDeadlineById.get(orig.id) ?? orig.firstResponseDeadlineIso
    return {
      shortRef: orig.shortRef,
      kind: orig.kind,
      buyerName: orig.buyerName,
      subject: orig.subject,
      originalFirstResponseDeadlineIso: orig.firstResponseDeadlineIso,
      transferredFirstResponseDeadlineIso: transferredDeadline,
      deadlinePreservedExact: transferredDeadline === orig.firstResponseDeadlineIso,
    }
  })

  return {
    receiptShortRef,
    departingMemberShortRef: params.departingMember.shortRef,
    departingMemberName: params.departingMember.displayName,
    departingMemberEmail: params.departingMember.email,
    assigneeShortRef: params.assignee.shortRef,
    assigneeName: params.assignee.displayName,
    assigneeEmail: params.assignee.email,
    offboardedAtIso,
    sessionsRevoked,
    revokedSessionCount,
    openQuotes: quoteRefs(raw.openQuotes),
    waitingApprovals: quoteRefs(raw.waitingApprovals),
    replyToAddress: typeof raw.replyToAddress === 'string' ? raw.replyToAddress : null,
    allDeadlinesPreserved: transferredItems.every((item) => item.deadlinePreservedExact),
    transferredItems,
  }
}

export function formatDeadlineDisplay(isoString: string, locale: string): string {
  const trimmed = String(isoString ?? '').trim()
  if (!trimmed) return '—'
  const parsed = Date.parse(trimmed)
  if (!Number.isFinite(parsed)) return redactRawUuids(trimmed, 'REF')
  try {
    return (
      new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: 'UTC',
      }).format(new Date(parsed)) + ' UTC'
    )
  } catch {
    return redactRawUuids(trimmed, 'REF')
  }
}
