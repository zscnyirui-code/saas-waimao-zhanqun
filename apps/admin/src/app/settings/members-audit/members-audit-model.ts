import type zhMessages from './messages.zh-CN.json'

export type MembersAuditMessages = typeof zhMessages

export const CANONICAL_MEMBER_ROLES = ['owner', 'admin', 'sales', 'editor', 'finance', 'viewer'] as const
export type CanonicalMemberRole = (typeof CANONICAL_MEMBER_ROLES)[number]

export const MEMBER_ROLES = ['owner', 'admin', 'sales', 'editor', 'finance', 'member', 'viewer'] as const
export type MemberRole = (typeof MEMBER_ROLES)[number]

export const CANONICAL_INVITABLE_ROLES = ['admin', 'sales', 'editor', 'finance', 'viewer'] as const
export const INVITABLE_ROLES = ['admin', 'sales', 'editor', 'finance', 'member', 'viewer'] as const
export type InvitableRole = (typeof INVITABLE_ROLES)[number]

export const KYB_STATUSES = ['unsubmitted', 'pending_review', 'approved', 'rejected'] as const
export type KybStatus = (typeof KYB_STATUSES)[number]

export const AUDIT_TIME_RANGES = ['24h', '7d', '30d', '90d'] as const
export type AuditTimeRange = (typeof AUDIT_TIME_RANGES)[number]

export const AUDIT_ACTION_CATEGORIES = ['all', 'member_access', 'role_permission', 'kyb_verification', 'security_export'] as const
export type AuditActionCategory = (typeof AUDIT_ACTION_CATEGORIES)[number]
export type SpecificAuditCategory = Exclude<AuditActionCategory, 'all'>

export type AuditExportPhase = 'select_range' | 'preview_ready' | 'step_up_verify' | 'generating' | 'completed'

export interface WorkspaceContextSummary {
  readonly workspaceRef: string
  readonly operatorRef: string
}

export interface MemberInput {
  readonly id: string
  readonly name: string
  readonly email: string
  readonly role: MemberRole | string
  readonly status?: 'active' | 'invited' | 'suspended' | string
  readonly lastActiveAtIso?: string | null
  readonly lastActiveHidden?: boolean
  readonly isCurrentUser?: boolean
}

export interface KybInput {
  readonly status: KybStatus | string
  readonly entityName?: string
  readonly registrationNumber?: string
  readonly documentNumber?: string
  readonly contactName?: string
  readonly contactEmail?: string
  readonly rejectionReason?: string | null
  readonly submissionReceiptRef?: string | null
  readonly submittedAtIso?: string | null
}

export interface AuditEntryInput {
  readonly id: string
  readonly category: SpecificAuditCategory | string
  readonly actionLabel: string
  readonly actorName: string
  readonly actorEmail?: string
  readonly targetSummary: string
  readonly occurredAtIso: string
}

export interface MembersAuditSnapshotInput {
  readonly actorRole?: MemberRole | string
  readonly currentOperatorId?: string | null
  readonly members?: readonly MemberInput[]
  readonly kyb?: KybInput | null
  readonly auditEvents?: readonly AuditEntryInput[]
}

export interface NormalizedWorkspaceMember {
  readonly id: string
  readonly shortRef: string
  readonly name: string
  readonly maskedEmail: string
  readonly emailFingerprint: string
  readonly role: MemberRole
  readonly status: 'active' | 'invited' | 'suspended'
  readonly lastActiveAtIso: string | null
  readonly lastActiveHidden?: boolean
  readonly isCurrentUser: boolean
}

export interface KybDraftInput {
  readonly entityName: string
  readonly registrationNumber: string
  readonly documentNumber: string
  readonly contactName: string
  readonly contactEmail: string
}

export interface NormalizedKybRecord {
  readonly status: KybStatus
  readonly entityName: string
  readonly registrationNumber: string
  readonly documentNumber: string
  readonly contactName: string
  readonly contactEmail: string
  readonly maskedContactEmail: string
  readonly rejectionReason: string | null
  readonly submissionReceiptRef: string | null
  readonly submittedAtIso: string | null
}

export interface NormalizedAuditLogEntry {
  readonly id: string
  readonly shortRef: string
  readonly category: SpecificAuditCategory
  readonly actionLabel: string
  readonly actorName: string
  readonly maskedActorEmail: string
  readonly targetSummary: string
  readonly occurredAtIso: string
}

export interface NormalizedMembersAuditSnapshot {
  readonly workspaceContext: WorkspaceContextSummary
  readonly actorRole: MemberRole
  readonly currentOperatorId: string | null
  readonly members: readonly NormalizedWorkspaceMember[]
  readonly kyb: NormalizedKybRecord
  readonly auditEvents: readonly NormalizedAuditLogEntry[]
  /** false for an account without two-factor: there is no code to ask for */
  readonly stepUpRequired: boolean
  /** Server count of what the export of each time range contains */
  readonly exportCounts?: Partial<Record<AuditTimeRange, number>>
  readonly kybVisible: boolean
  readonly kybSubmissionAvailable: boolean
}

export interface NormalizedAuditExportReceipt {
  readonly receiptRef: string
  readonly timeRange: AuditTimeRange
  readonly recordCount: number
  readonly downloadUrl: string
  readonly generatedAtIso: string
}

export interface ActorPermissions {
  readonly isReadOnly: boolean
  readonly canInvite: boolean
  readonly canChangeRole: boolean
  readonly canRemoveMember: boolean
  readonly canSubmitKyb: boolean
  readonly canExportAudit: boolean
}

export type MemberRemovalReason = 'ALLOWED' | 'READONLY_ACTOR' | 'CANNOT_REMOVE_SELF' | 'LAST_OWNER_PROTECTED' | 'ADMIN_CANNOT_REMOVE_OWNER'

export interface MemberRemovalGuardResult {
  readonly allowed: boolean
  readonly reason: MemberRemovalReason
}

export type RoleChangeReason =
  | 'ALLOWED'
  | 'READONLY_ACTOR'
  | 'LAST_OWNER_PROTECTED'
  | 'ADMIN_CANNOT_MUTATE_OWNER'
  | 'ADMIN_CANNOT_GRANT_OWNER'
  | 'NO_OP_SAME_ROLE'

export interface RoleChangeGuardResult {
  readonly allowed: boolean
  readonly reason: RoleChangeReason
}

export type InviteValidationResult =
  | { readonly ok: true; readonly normalizedEmail: string; readonly role: MemberRole }
  | { readonly ok: false; readonly code: 'READONLY_ACTOR' | 'EMAIL_REQUIRED' | 'INVALID_EMAIL' | 'ALREADY_MEMBER' | 'INVALID_ROLE' }

export interface KybValidationResult {
  readonly ok: boolean
  readonly errors: Partial<Record<keyof KybDraftInput, string>>
}

export interface FullKybValidationResult extends KybValidationResult {
  readonly firstInvalidStep: 1 | 2 | 3 | null
}

export interface AuditFilterInput {
  readonly timeRange: AuditTimeRange
  readonly actionType: AuditActionCategory
  readonly actorQuery: string
  readonly page: number
  readonly pageSize: number
}

export interface PaginatedAuditLogsResult {
  readonly matchedEvents: readonly NormalizedAuditLogEntry[]
  readonly pageItems: readonly NormalizedAuditLogEntry[]
  readonly totalMatched: number
  readonly totalPages: number
  readonly currentPage: number
}

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const EMAIL_FORMAT_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const STEP_UP_CODE_RE = /^\d{6}$/

const TIME_RANGE_MS: Readonly<Record<AuditTimeRange, number>> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function redactUuidRef(raw: string | null | undefined, prefix = 'REF'): string {
  const safePrefix = prefix.trim().toUpperCase() || 'REF'
  const alnum = String(raw ?? '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
  if (alnum.length >= 8) {
    return `${safePrefix}-${alnum.slice(0, 4)}…${alnum.slice(-4)}`
  }
  if (alnum.length > 0) {
    return `${safePrefix}-${alnum.padEnd(6, '0').slice(0, 6)}`
  }
  return `${safePrefix}-UNSET0`
}

export function sanitizeTextNoUuid(raw: string | null | undefined, prefix = 'REF'): string {
  const source = String(raw ?? '')
  return source.replace(UUID_GLOBAL_RE, (matched) => redactUuidRef(matched, prefix))
}

export function maskEmailAddress(email: string | null | undefined): string {
  const trimmed = String(email ?? '').trim()
  if (!trimmed) return '—'
  const atIndex = trimmed.lastIndexOf('@')
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return sanitizeTextNoUuid(trimmed)
  }
  const local = trimmed.slice(0, atIndex)
  const domain = sanitizeTextNoUuid(trimmed.slice(atIndex + 1))
  const visiblePrefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2)
  return `${visiblePrefix}***@${domain}`
}

export function buildWorkspaceContextSummary(input: { rawTenantId?: string | null; rawUserId?: string | null } = {}): WorkspaceContextSummary {
  return {
    workspaceRef: redactUuidRef(input.rawTenantId, 'WS'),
    operatorRef: redactUuidRef(input.rawUserId, 'OP'),
  }
}

export function isValidStepUpCode(code: string): boolean {
  return STEP_UP_CODE_RE.test(code.trim())
}

export function isValidEmailFormat(email: string): boolean {
  const trimmed = email.trim()
  return trimmed.length <= 254 && EMAIL_FORMAT_RE.test(trimmed)
}

export function normalizeMemberRole(raw: unknown, fallback: MemberRole = 'viewer'): MemberRole {
  const lowered = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (
    lowered === 'owner' ||
    lowered === 'admin' ||
    lowered === 'sales' ||
    lowered === 'editor' ||
    lowered === 'finance' ||
    lowered === 'member' ||
    lowered === 'viewer'
  ) {
    return lowered
  }
  return fallback
}

export function normalizeKybStatus(raw: unknown): KybStatus {
  const lowered = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (lowered === 'unsubmitted' || lowered === 'pending_review' || lowered === 'approved' || lowered === 'rejected') {
    return lowered
  }
  return 'unsubmitted'
}

export function normalizeAuditCategory(raw: unknown): SpecificAuditCategory {
  const lowered = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (lowered === 'member_access' || lowered === 'role_permission' || lowered === 'kyb_verification' || lowered === 'security_export') {
    return lowered
  }
  return 'member_access'
}

export function evaluateActorPermissions(actorRole: MemberRole, forcedReadOnly = false): ActorPermissions {
  const isReadOnly =
    forcedReadOnly || actorRole === 'viewer' || actorRole === 'member' || actorRole === 'sales' || actorRole === 'editor' || actorRole === 'finance'
  if (isReadOnly) {
    return {
      isReadOnly: true,
      canInvite: false,
      canChangeRole: false,
      canRemoveMember: false,
      canSubmitKyb: false,
      canExportAudit: false,
    }
  }
  return {
    isReadOnly: false,
    canInvite: true,
    canChangeRole: true,
    canRemoveMember: true,
    canSubmitKyb: true,
    canExportAudit: true,
  }
}

export function countActiveOwners(members: readonly NormalizedWorkspaceMember[]): number {
  return members.filter((member) => member.role === 'owner' && member.status !== 'suspended').length
}

export function evaluateMemberRemovalGuard(params: {
  readonly actorRole: MemberRole
  readonly forcedReadOnly?: boolean
  readonly target: NormalizedWorkspaceMember
  readonly activeOwnerCount: number
}): MemberRemovalGuardResult {
  const perms = evaluateActorPermissions(params.actorRole, params.forcedReadOnly)
  if (perms.isReadOnly) {
    return { allowed: false, reason: 'READONLY_ACTOR' }
  }
  if (params.target.isCurrentUser) {
    return { allowed: false, reason: 'CANNOT_REMOVE_SELF' }
  }
  if (params.target.role === 'owner' && params.activeOwnerCount <= 1) {
    return { allowed: false, reason: 'LAST_OWNER_PROTECTED' }
  }
  if (params.actorRole === 'admin' && params.target.role === 'owner') {
    return { allowed: false, reason: 'ADMIN_CANNOT_REMOVE_OWNER' }
  }
  return { allowed: true, reason: 'ALLOWED' }
}

export function evaluateRoleChangeGuard(params: {
  readonly actorRole: MemberRole
  readonly forcedReadOnly?: boolean
  readonly target: NormalizedWorkspaceMember
  readonly nextRole: MemberRole
  readonly activeOwnerCount: number
}): RoleChangeGuardResult {
  const perms = evaluateActorPermissions(params.actorRole, params.forcedReadOnly)
  if (perms.isReadOnly) {
    return { allowed: false, reason: 'READONLY_ACTOR' }
  }
  if (params.target.role === 'owner' && params.nextRole !== 'owner' && params.activeOwnerCount <= 1) {
    return { allowed: false, reason: 'LAST_OWNER_PROTECTED' }
  }
  if (params.actorRole === 'admin' && params.target.role === 'owner') {
    return { allowed: false, reason: 'ADMIN_CANNOT_MUTATE_OWNER' }
  }
  if (params.actorRole === 'admin' && params.nextRole === 'owner') {
    return { allowed: false, reason: 'ADMIN_CANNOT_GRANT_OWNER' }
  }
  if (params.target.role === params.nextRole) {
    return { allowed: false, reason: 'NO_OP_SAME_ROLE' }
  }
  return { allowed: true, reason: 'ALLOWED' }
}

export function isRoleSelectLocked(params: {
  readonly actorRole: MemberRole
  readonly forcedReadOnly?: boolean
  readonly target: NormalizedWorkspaceMember
  readonly activeOwnerCount: number
}): { readonly locked: boolean; readonly reason: 'READONLY_ACTOR' | 'LAST_OWNER_PROTECTED' | 'ADMIN_CANNOT_MUTATE_OWNER' | null } {
  const perms = evaluateActorPermissions(params.actorRole, params.forcedReadOnly)
  // A pending invitation has no membership to change yet
  if (perms.isReadOnly || params.target.status === 'invited') return { locked: true, reason: 'READONLY_ACTOR' }
  if (params.target.role === 'owner' && params.activeOwnerCount <= 1) {
    return { locked: true, reason: 'LAST_OWNER_PROTECTED' }
  }
  if (params.actorRole === 'admin' && params.target.role === 'owner') {
    return { locked: true, reason: 'ADMIN_CANNOT_MUTATE_OWNER' }
  }
  return { locked: false, reason: null }
}

export function validateMemberInviteInput(params: {
  readonly email: string
  readonly role: string
  readonly existingMembers: readonly NormalizedWorkspaceMember[]
  readonly actorRole: MemberRole
  readonly forcedReadOnly?: boolean
}): InviteValidationResult {
  const perms = evaluateActorPermissions(params.actorRole, params.forcedReadOnly)
  if (perms.isReadOnly) {
    return { ok: false, code: 'READONLY_ACTOR' }
  }
  const trimmedEmail = params.email.trim()
  if (!trimmedEmail) {
    return { ok: false, code: 'EMAIL_REQUIRED' }
  }
  if (!isValidEmailFormat(trimmedEmail)) {
    return { ok: false, code: 'INVALID_EMAIL' }
  }
  const normalizedEmail = trimmedEmail.toLowerCase()
  const duplicate = params.existingMembers.some((member) => member.emailFingerprint === normalizedEmail)
  if (duplicate) {
    return { ok: false, code: 'ALREADY_MEMBER' }
  }
  const loweredRole = params.role.trim().toLowerCase()
  const allowedRoles: readonly string[] = params.actorRole === 'owner' ? ['owner', ...INVITABLE_ROLES] : INVITABLE_ROLES
  if (!allowedRoles.includes(loweredRole)) {
    return { ok: false, code: 'INVALID_ROLE' }
  }
  return {
    ok: true,
    normalizedEmail,
    role: normalizeMemberRole(loweredRole, 'member'),
  }
}

export function validateKybStep(step: 1 | 2 | 3, draft: KybDraftInput): KybValidationResult {
  const errors: Partial<Record<keyof KybDraftInput, string>> = {}
  if (step === 1) {
    if (draft.entityName.trim().length < 2) errors.entityName = 'entityName'
    if (draft.registrationNumber.trim().length < 4) errors.registrationNumber = 'registrationNumber'
  } else if (step === 2) {
    if (draft.documentNumber.trim().length < 4) errors.documentNumber = 'documentNumber'
  } else {
    if (draft.contactName.trim().length < 2) errors.contactName = 'contactName'
    if (!isValidEmailFormat(draft.contactEmail)) errors.contactEmail = 'contactEmail'
  }
  return { ok: Object.keys(errors).length === 0, errors }
}

export function validateFullKybDraft(draft: KybDraftInput): FullKybValidationResult {
  const step1 = validateKybStep(1, draft)
  const step2 = validateKybStep(2, draft)
  const step3 = validateKybStep(3, draft)
  const errors: Partial<Record<keyof KybDraftInput, string>> = {
    ...step1.errors,
    ...step2.errors,
    ...step3.errors,
  }
  const firstInvalidStep: 1 | 2 | 3 | null = !step1.ok ? 1 : !step2.ok ? 2 : !step3.ok ? 3 : null
  return {
    ok: firstInvalidStep === null,
    firstInvalidStep,
    errors,
  }
}

export function filterAndPaginateAuditLogs(events: readonly NormalizedAuditLogEntry[], filter: AuditFilterInput, nowMs = Date.now()): PaginatedAuditLogsResult {
  const windowMs = TIME_RANGE_MS[filter.timeRange] ?? TIME_RANGE_MS['30d']
  const query = filter.actorQuery.trim().toLowerCase()

  const matchedEvents = events.filter((entry) => {
    const ts = Date.parse(entry.occurredAtIso)
    if (Number.isFinite(ts)) {
      const elapsed = nowMs - ts
      if (elapsed > windowMs || elapsed < -86_400_000) return false
    }
    if (filter.actionType !== 'all' && entry.category !== filter.actionType) {
      return false
    }
    if (query) {
      const haystack = `${entry.actorName} ${entry.maskedActorEmail} ${entry.shortRef}`.toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })

  const safePageSize = Math.max(1, Math.floor(filter.pageSize || 5))
  const totalMatched = matchedEvents.length
  const totalPages = Math.max(1, Math.ceil(totalMatched / safePageSize))
  const currentPage = Math.min(Math.max(1, Math.floor(filter.page || 1)), totalPages)
  const start = (currentPage - 1) * safePageSize
  const pageItems = matchedEvents.slice(start, start + safePageSize)

  return {
    matchedEvents,
    pageItems,
    totalMatched,
    totalPages,
    currentPage,
  }
}

export function normalizeSingleMember(raw: unknown, currentOperatorId?: string | null, index = 0): NormalizedWorkspaceMember {
  const record = isRecord(raw) ? raw : {}
  const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `member-${index}`
  const rawEmail = typeof record.email === 'string' ? record.email.trim() : ''
  const rawStatus = String(record.status ?? 'active')
    .trim()
    .toLowerCase()
  const status: 'active' | 'invited' | 'suspended' =
    rawStatus === 'invited' || rawStatus === 'pending' ? 'invited' : rawStatus === 'suspended' ? 'suspended' : 'active'
  const isCurrentUser = Boolean(record.isCurrentUser) || (Boolean(currentOperatorId) && id === currentOperatorId)

  return {
    id,
    shortRef: redactUuidRef(id, 'MBR'),
    name: sanitizeTextNoUuid(typeof record.name === 'string' && record.name.trim() ? record.name.trim() : 'Workspace Member', 'MBR'),
    maskedEmail: maskEmailAddress(rawEmail),
    emailFingerprint: rawEmail.toLowerCase(),
    role: normalizeMemberRole(record.role, 'viewer'),
    status,
    lastActiveAtIso: typeof record.lastActiveAtIso === 'string' && record.lastActiveAtIso.trim() ? record.lastActiveAtIso.trim() : null,
    ...(record.lastActiveHidden === true ? { lastActiveHidden: true } : {}),
    isCurrentUser,
  }
}

export function normalizeKybRecord(raw: unknown): NormalizedKybRecord {
  const record = isRecord(raw) ? raw : {}
  const contactEmail = typeof record.contactEmail === 'string' ? sanitizeTextNoUuid(record.contactEmail.trim()) : ''
  const rawReceipt = typeof record.submissionReceiptRef === 'string' && record.submissionReceiptRef.trim() ? record.submissionReceiptRef.trim() : null
  const rawReason = typeof record.rejectionReason === 'string' && record.rejectionReason.trim() ? record.rejectionReason.trim() : null

  return {
    status: normalizeKybStatus(record.status),
    entityName: sanitizeTextNoUuid(typeof record.entityName === 'string' ? record.entityName.trim() : ''),
    registrationNumber: sanitizeTextNoUuid(typeof record.registrationNumber === 'string' ? record.registrationNumber.trim() : ''),
    documentNumber: sanitizeTextNoUuid(typeof record.documentNumber === 'string' ? record.documentNumber.trim() : ''),
    contactName: sanitizeTextNoUuid(typeof record.contactName === 'string' ? record.contactName.trim() : ''),
    contactEmail,
    maskedContactEmail: maskEmailAddress(contactEmail),
    rejectionReason: rawReason ? sanitizeTextNoUuid(rawReason, 'VER') : null,
    submissionReceiptRef: rawReceipt ? redactUuidRef(rawReceipt, 'VER') : null,
    submittedAtIso: typeof record.submittedAtIso === 'string' && record.submittedAtIso.trim() ? record.submittedAtIso.trim() : null,
  }
}

export function normalizeAuditLogEntry(raw: unknown, index = 0): NormalizedAuditLogEntry {
  const record = isRecord(raw) ? raw : {}
  const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `audit-${index}`
  return {
    id,
    shortRef: redactUuidRef(id, 'AUD'),
    category: normalizeAuditCategory(record.category),
    actionLabel: sanitizeTextNoUuid(typeof record.actionLabel === 'string' ? record.actionLabel.trim() : 'Audit event', 'REF'),
    actorName: sanitizeTextNoUuid(typeof record.actorName === 'string' && record.actorName.trim() ? record.actorName.trim() : 'System', 'OP'),
    maskedActorEmail: maskEmailAddress(typeof record.actorEmail === 'string' ? record.actorEmail : ''),
    targetSummary: sanitizeTextNoUuid(typeof record.targetSummary === 'string' ? record.targetSummary.trim() : '—', 'REF'),
    occurredAtIso: typeof record.occurredAtIso === 'string' && record.occurredAtIso.trim() ? record.occurredAtIso.trim() : '',
  }
}

export function normalizeMembersAuditSnapshot(payload: unknown, fallbackContext?: WorkspaceContextSummary): NormalizedMembersAuditSnapshot {
  const record = isRecord(payload) ? payload : {}
  const currentOperatorId = typeof record.currentOperatorId === 'string' && record.currentOperatorId.trim() ? record.currentOperatorId.trim() : null
  const workspaceContext = fallbackContext ?? buildWorkspaceContextSummary({ rawUserId: currentOperatorId })
  const rawMembers = Array.isArray(record.members) ? record.members : []
  const rawEvents = Array.isArray(record.auditEvents) ? record.auditEvents : []

  return {
    workspaceContext,
    actorRole: normalizeMemberRole(record.actorRole, 'owner'),
    currentOperatorId,
    members: rawMembers.map((item, idx) => normalizeSingleMember(item, currentOperatorId, idx)),
    kyb: normalizeKybRecord(record.kyb),
    auditEvents: rawEvents.map((item, idx) => normalizeAuditLogEntry(item, idx)),
    stepUpRequired: record.stepUpRequired !== false,
    ...(isRecord(record.exportCounts) ? { exportCounts: record.exportCounts as Partial<Record<AuditTimeRange, number>> } : {}),
    kybVisible: record.kybVisible !== false,
    kybSubmissionAvailable: record.kybSubmissionAvailable !== false,
  }
}

export function normalizeAuditExportReceipt(raw: unknown, fallbackRange: AuditTimeRange, fallbackCount: number): NormalizedAuditExportReceipt {
  const record = isRecord(raw) ? raw : {}
  const rawId = typeof record.exportId === 'string' && record.exportId.trim() ? record.exportId.trim() : 'EXP00001'
  const countVal = typeof record.recordCount === 'number' && Number.isFinite(record.recordCount) ? Math.max(0, Math.floor(record.recordCount)) : fallbackCount
  const rawDownloadUrl =
    typeof record.downloadUrl === 'string' && record.downloadUrl.trim() ? sanitizeTextNoUuid(record.downloadUrl.trim(), 'EXP') : '#audit-export-ready'
  const generatedAtIso = typeof record.generatedAtIso === 'string' && record.generatedAtIso.trim() ? record.generatedAtIso.trim() : ''

  return {
    receiptRef: redactUuidRef(rawId, 'EXP'),
    timeRange: fallbackRange,
    recordCount: countVal,
    downloadUrl: rawDownloadUrl,
    generatedAtIso,
  }
}

export function formatUtcDisplay(iso: string | null | undefined, fallbackText: string): string {
  if (!iso) return fallbackText
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return fallbackText
  return `${parsed.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}
