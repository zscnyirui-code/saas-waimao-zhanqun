'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type ChangeEvent, type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { resolveAssignableInviteRoles } from '@/app/settings/members/members-invite-model'
import membersEn from '@/app/settings/members/messages.en.json'
import membersZh from '@/app/settings/members/messages.zh-CN.json'
import { validateSixDigitDynamicCode } from '@/app/team/member-offboard/member-offboard-model'
import { Icon } from '@/components/icons'
import { StepUpCodeField, stepUpCopy } from '@/components/step-up-code-field'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine, SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { TeamConfirmDialog } from './team-confirm-dialog'
import {
  CANONICAL_TEAM_ROLES,
  type CapabilityAccessLevel,
  computeInviteCountdown,
  countActiveOwners,
  evaluateActorWorkspaceAccess,
  evaluateMemberMutationGuard,
  filterTeamMembers,
  type InvitationValidationErrorCode,
  type NormalizedTeamInvitation,
  type NormalizedTeamMember,
  type NormalizedTeamWorkspaceSnapshot,
  normalizeTeamInvitation,
  normalizeTeamRole,
  normalizeTeamWorkspaceSnapshot,
  ROLE_CAPABILITY_MATRIX,
  redactRawUuids,
  sanitizeManualInvitePath,
  TEAM_API_ENDPOINTS,
  TEAM_CAPABILITY_DOMAINS,
  type TeamCapabilityDomain,
  type TeamInvitationInput,
  type TeamRole,
  type TeamRoleChoice,
  type TeamWorkspaceSnapshotInput,
  validateInvitationDraft,
} from './team-roles-invite-model'

export interface TeamRolesInviteWorkbenchProps {
  /** true for an account with two-factor on: removing a member asks for its code */
  readonly stepUpRequired?: boolean
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: TeamWorkspaceSnapshotInput | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowMs?: number
}

type ActionFeedbackState =
  | { readonly kind: 'none' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'email-unconfigured'; readonly message: string }
  | { readonly kind: 'conflict-409'; readonly message: string; readonly showReload: boolean }
  | { readonly kind: 'unconnected'; readonly message: string }
  | { readonly kind: 'ownership-transfer'; readonly message: string }
  | { readonly kind: 'error-500'; readonly message: string; readonly canRetry: boolean }

interface PendingRoleConfirmState {
  readonly open: boolean
  readonly member: NormalizedTeamMember | null
  readonly nextRole: TeamRoleChoice
}

interface PendingRemoveConfirmState {
  readonly open: boolean
  readonly member: NormalizedTeamMember | null
}

function formatTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

function parseRetryAfterSeconds(res: Response, payload: Record<string, unknown> | null): number {
  const headerVal = res.headers?.get?.('retry-after')
  if (headerVal) {
    const parsedHeader = Number.parseInt(headerVal, 10)
    if (Number.isFinite(parsedHeader) && parsedHeader > 0) {
      return Math.min(parsedHeader, 3600)
    }
  }
  const bodyVal = payload?.retryAfterSeconds
  if (typeof bodyVal === 'number' && Number.isFinite(bodyVal) && bodyVal > 0) {
    return Math.min(Math.floor(bodyVal), 3600)
  }
  return 30
}

async function safeReadJsonObject(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await res.json()
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return data as Record<string, unknown>
    }
  } catch {
    return null
  }
  return null
}

function levelBadgeStyle(level: CapabilityAccessLevel): string {
  if (level === 'full') return 'border-ok/30 bg-ok-soft text-ok'
  if (level === 'limited') return 'border-brand/30 bg-brand-soft text-brand'
  if (level === 'readonly') return 'border-info/30 bg-info-soft text-info'
  return 'border-line bg-surface-muted text-ink-muted'
}

function roleBadgeStyle(role: TeamRole): string {
  if (role === 'owner') return 'border-brand/30 bg-brand-soft text-brand'
  if (role === 'admin') return 'border-info/30 bg-info-soft text-info'
  if (role === 'sales' || role === 'member') return 'border-ok/30 bg-ok-soft text-ok'
  if (role === 'editor') return 'border-brand/25 bg-brand-soft text-brand'
  if (role === 'finance') return 'border-warn/30 bg-warn-soft text-warn'
  return 'border-line bg-surface-muted text-ink-muted'
}

export function TeamRolesInviteWorkbench({
  locale,
  initialSnapshot,
  autoFetch,
  viewportMode = 'auto',
  nowMs,
  stepUpRequired = false,
}: TeamRolesInviteWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  // the role names of /settings/members, so one role reads the same on both pages
  const roleNames: Readonly<Record<string, string>> = (locale === 'en' ? membersEn : membersZh).roles
  const roleName = (role: TeamRoleChoice): string => copy.roles[role] ?? roleNames[role.toUpperCase()] ?? copy.roles.viewer
  const [stepUpCode, setStepUpCode] = useState('')
  const [stepUpError, setStepUpError] = useState<string | null>(null)
  const baseId = useId()
  const inviteEmailRef = useRef<HTMLInputElement>(null)
  const retryTaskRef = useRef<(() => Promise<void>) | null>(null)

  const shouldAutoFetch = autoFetch ?? !initialSnapshot
  const initialNormalized = useMemo<NormalizedTeamWorkspaceSnapshot | null>(
    () => (initialSnapshot ? normalizeTeamWorkspaceSnapshot(initialSnapshot) : null),
    [initialSnapshot],
  )

  const [fetchPhase, setFetchPhase] = useState<'loading' | 'ready' | 'error' | 'unconnected'>(
    initialNormalized ? 'ready' : shouldAutoFetch ? 'loading' : 'unconnected',
  )
  const [forbidden403, setForbidden403] = useState(false)
  const [actorRole, setActorRole] = useState<TeamRole>(() => initialNormalized?.actorRole ?? 'viewer')
  const [emailConfigured, setEmailConfigured] = useState<boolean>(() => initialNormalized?.emailConfigured ?? false)
  const [seatLimit, setSeatLimit] = useState<number | null>(() => initialNormalized?.seatLimit ?? null)
  const [members, setMembers] = useState<readonly NormalizedTeamMember[]>(() => initialNormalized?.members ?? [])
  const [invitations, setInvitations] = useState<readonly NormalizedTeamInvitation[]>(() => initialNormalized?.invitations ?? [])

  // 搜索与角色筛选状态
  const [roleFilter, setRoleFilter] = useState<'all' | TeamRole>('all')
  const [searchQuery, setSearchQuery] = useState('')
  useEffect(() => {
    if (initialSnapshot) {
      const normalized = normalizeTeamWorkspaceSnapshot(initialSnapshot)
      setActorRole(normalized.actorRole)
      setEmailConfigured(normalized.emailConfigured)
      setSeatLimit(normalized.seatLimit)
      setMembers(normalized.members)
      setInvitations(normalized.invitations)
      setForbidden403(false)
      setFetchPhase('ready')
    }
  }, [initialSnapshot])

  // 邀请表单状态
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<TeamRoleChoice>('sales')
  const [inviteValidationCode, setInviteValidationCode] = useState<InvitationValidationErrorCode | null>(null)
  const [submittingInvite, setSubmittingInvite] = useState(false)
  const [latestManualInviteUrl, setLatestManualInviteUrl] = useState<string | null>(null)

  // 行级写操作与全局冷却/提示状态
  const [mutatingMemberId, setMutatingMemberId] = useState<string | null>(null)
  const [busyInvitationId, setBusyInvitationId] = useState<string | null>(null)
  const [cooldownSeconds, setCooldownSeconds] = useState(0)
  const [feedback, setFeedback] = useState<ActionFeedbackState>({ kind: 'none' })

  // 原生 <dialog> 二次确认状态
  const [removeDialog, setRemoveDialog] = useState<PendingRemoveConfirmState>({ open: false, member: null })
  const [ownerRoleDialog, setOwnerRoleDialog] = useState<PendingRoleConfirmState>({
    open: false,
    member: null,
    nextRole: 'admin',
  })

  const effectiveNowMs = nowMs ?? Date.now()
  const activeOwnerCount = useMemo(() => countActiveOwners(members), [members])
  const access = useMemo(() => evaluateActorWorkspaceAccess(actorRole, forbidden403), [actorRole, forbidden403])
  const visibleMembers = useMemo(() => filterTeamMembers(members, { roleFilter, query: searchQuery }), [members, roleFilter, searchQuery])
  const hasLegacyGenericMember = useMemo(
    () => members.some((m) => m.role === 'member' && !m.assignedRole) || invitations.some((i) => i.role === 'member' && !i.assignedRole),
    [members, invitations],
  )
  const visibleMatrixRoles = useMemo<readonly TeamRole[]>(
    () => (hasLegacyGenericMember ? [...CANONICAL_TEAM_ROLES, 'member'] : CANONICAL_TEAM_ROLES),
    [hasLegacyGenericMember],
  )

  const hydrateWorkspace = useCallback((raw: TeamWorkspaceSnapshotInput) => {
    const normalized = normalizeTeamWorkspaceSnapshot(raw)
    setActorRole(normalized.actorRole)
    setEmailConfigured(normalized.emailConfigured)
    setSeatLimit(normalized.seatLimit)
    setMembers(normalized.members)
    setInvitations(normalized.invitations)
  }, [])

  const fetchWorkspaceSnapshot = useCallback(async () => {
    if (typeof fetch !== 'function') {
      setFetchPhase('unconnected')
      return
    }
    setFetchPhase('loading')
    try {
      const res = await fetch(TEAM_API_ENDPOINTS.workspace, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
      const payload = await safeReadJsonObject(res)
      if (res.status === 404 || res.status === 501) {
        setFetchPhase('unconnected')
        return
      }
      if (res.status === 403) {
        setForbidden403(true)
        if (payload) {
          const inner = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as TeamWorkspaceSnapshotInput
          hydrateWorkspace(inner)
        }
        setFetchPhase('ready')
        return
      }
      if (res.status === 429) {
        setCooldownSeconds(parseRetryAfterSeconds(res, payload))
        setFetchPhase('error')
        return
      }
      if (!res.ok) {
        setFetchPhase('error')
        return
      }
      const rawData = (payload?.data && typeof payload.data === 'object' ? payload.data : (payload ?? {})) as TeamWorkspaceSnapshotInput
      hydrateWorkspace(rawData)
      setForbidden403(false)
      setFetchPhase('ready')
    } catch {
      setFetchPhase('error')
    }
  }, [hydrateWorkspace])

  useEffect(() => {
    if (shouldAutoFetch && !initialNormalized) {
      void fetchWorkspaceSnapshot()
    }
  }, [fetchWorkspaceSnapshot, initialNormalized, shouldAutoFetch])

  useEffect(() => {
    if (cooldownSeconds <= 0) return
    const timer = window.setTimeout(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0))
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [cooldownSeconds])

  const reloadRosterAfterConflict = useCallback(async () => {
    if (typeof fetch !== 'function') return
    try {
      const res = await fetch(TEAM_API_ENDPOINTS.workspace, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
      const payload = await safeReadJsonObject(res)
      if (res.ok && payload) {
        const rawData = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as TeamWorkspaceSnapshotInput
        hydrateWorkspace(rawData)
        setFeedback({ kind: 'none' })
      }
    } catch {
      setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: false })
    }
  }, [copy.feedback.error500Action, hydrateWorkspace])

  const executeRolePatch = useCallback(
    async (member: NormalizedTeamMember, nextRole: TeamRoleChoice, selectEl?: HTMLSelectElement | null) => {
      const shown = member.assignedRole ?? member.role
      const guard = evaluateMemberMutationGuard({
        actorRole,
        forbidden403,
        members,
        targetMemberId: member.id,
        intent: 'change-role',
        nextRole: normalizeTeamRole(nextRole),
        nextAssignedRole: nextRole,
      })
      if (!guard.allowed || typeof fetch !== 'function') {
        if (selectEl) selectEl.value = shown
        return
      }

      setMutatingMemberId(member.id)
      try {
        const res = await fetch(TEAM_API_ENDPOINTS.memberRole(member.id), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            role: nextRole,
            expectedVersion: member.version,
          }),
        })
        const payload = await safeReadJsonObject(res)

        if (res.status === 409 && payload?.code === 'OWNERSHIP_TRANSFER_REQUIRED') {
          if (selectEl) selectEl.value = shown
          setOwnerRoleDialog({ open: false, member: null, nextRole: 'admin' })
          setFeedback({ kind: 'ownership-transfer', message: copy.feedback.ownershipTransferRequired })
          return
        }

        if (res.status === 409) {
          if (selectEl) selectEl.value = shown
          const serverVerRaw = payload?.currentVersion ?? payload?.serverVersion
          const serverVer = typeof serverVerRaw === 'number' && Number.isFinite(serverVerRaw) ? serverVerRaw : member.version + 1
          setFeedback({
            kind: 'conflict-409',
            message: formatTemplate(copy.feedback.conflict409Role, { version: serverVer }),
            showReload: true,
          })
          return
        }

        if (res.status === 403) {
          if (selectEl) selectEl.value = shown
          setForbidden403(true)
          return
        }

        if (res.status === 404 || res.status === 501) {
          if (selectEl) selectEl.value = shown
          setFeedback({ kind: 'unconnected', message: copy.feedback.unconnectedAction })
          return
        }

        if (res.status === 429) {
          if (selectEl) selectEl.value = shown
          setCooldownSeconds(parseRetryAfterSeconds(res, payload))
          return
        }

        if (!res.ok) {
          if (selectEl) selectEl.value = shown
          retryTaskRef.current = async () => {
            await executeRolePatch(member, nextRole)
          }
          setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
          return
        }

        const returnedMember = payload?.member && typeof payload.member === 'object' ? (payload.member as Record<string, unknown>) : null
        const nextVersion =
          typeof returnedMember?.version === 'number' && Number.isInteger(returnedMember.version) && returnedMember.version >= 1
            ? returnedMember.version
            : member.version + 1

        setMembers((prev) =>
          prev.map((m) => {
            if (m.id !== member.id) return m
            const { assignedRole: _prevAssigned, ...rest } = m
            return {
              ...rest,
              role: normalizeTeamRole(nextRole),
              ...(nextRole === 'member' ? {} : { assignedRole: nextRole }),
              version: nextVersion,
            }
          }),
        )
        setOwnerRoleDialog({ open: false, member: null, nextRole: 'admin' })
        retryTaskRef.current = null
        setFeedback({
          kind: 'success',
          message: formatTemplate(copy.feedback.roleUpdated, { name: member.displayName }),
        })
      } catch {
        if (selectEl) selectEl.value = shown
        retryTaskRef.current = async () => {
          await executeRolePatch(member, nextRole, selectEl)
        }
        setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
      } finally {
        setMutatingMemberId(null)
      }
    },
    [actorRole, copy.feedback, forbidden403, members],
  )

  const handleMemberRoleSelectChange = useCallback(
    (member: NormalizedTeamMember, event: ChangeEvent<HTMLSelectElement>) => {
      const nextRole = event.currentTarget.value as TeamRoleChoice
      const shown = member.assignedRole ?? member.role
      const guard = evaluateMemberMutationGuard({
        actorRole,
        forbidden403,
        members,
        targetMemberId: member.id,
        intent: 'change-role',
        nextRole: normalizeTeamRole(nextRole),
        nextAssignedRole: nextRole,
      })

      if (!guard.allowed) {
        event.currentTarget.value = shown
        return
      }

      if (guard.requiresConfirmDialog) {
        event.currentTarget.value = shown
        setOwnerRoleDialog({
          open: true,
          member,
          nextRole,
        })
        return
      }

      const selectEl = event.currentTarget
      void executeRolePatch(member, nextRole, selectEl)
    },
    [actorRole, executeRolePatch, forbidden403, members],
  )

  const handleRequestRemoveMember = useCallback(
    (member: NormalizedTeamMember) => {
      const guard = evaluateMemberMutationGuard({
        actorRole,
        forbidden403,
        members,
        targetMemberId: member.id,
        intent: 'remove',
      })
      if (!guard.allowed) return
      setStepUpCode('')
      setStepUpError(null)
      setRemoveDialog({ open: true, member })
    },
    [actorRole, forbidden403, members],
  )

  const executeRemoveMember = useCallback(
    async (member: NormalizedTeamMember) => {
      const guard = evaluateMemberMutationGuard({
        actorRole,
        forbidden403,
        members,
        targetMemberId: member.id,
        intent: 'remove',
      })
      if (!guard.allowed || typeof fetch !== 'function') {
        setRemoveDialog({ open: false, member: null })
        return
      }

      // the dialog stays open until there is a code to send
      if (stepUpRequired && !validateSixDigitDynamicCode(stepUpCode)) {
        setStepUpError(stepUpCopy(locale).codeInvalidError)
        return
      }

      setMutatingMemberId(member.id)
      try {
        const res = await fetch(TEAM_API_ENDPOINTS.memberRemove(member.id), {
          method: 'DELETE',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ expectedVersion: member.version, ...(stepUpRequired ? { stepUpCode: stepUpCode.trim() } : {}) }),
        })
        const payload = await safeReadJsonObject(res)

        if (stepUpRequired && (res.status === 401 || res.status === 429)) {
          setStepUpCode('')
          setStepUpError(stepUpCopy(locale).codeRejectedError)
          return
        }

        if (res.status === 409) {
          const serverVerRaw = payload?.currentVersion ?? payload?.serverVersion
          const serverVer = typeof serverVerRaw === 'number' && Number.isFinite(serverVerRaw) ? serverVerRaw : member.version + 1
          setRemoveDialog({ open: false, member: null })
          setFeedback({
            kind: 'conflict-409',
            message: formatTemplate(copy.feedback.conflict409Role, { version: serverVer }),
            showReload: true,
          })
          return
        }

        if (res.status === 404 || res.status === 501) {
          setRemoveDialog({ open: false, member: null })
          setFeedback({ kind: 'unconnected', message: copy.feedback.unconnectedAction })
          return
        }

        if (res.status === 429) {
          setRemoveDialog({ open: false, member: null })
          setCooldownSeconds(parseRetryAfterSeconds(res, payload))
          return
        }

        if (!res.ok) {
          setRemoveDialog({ open: false, member: null })
          retryTaskRef.current = async () => {
            await executeRemoveMember(member)
          }
          // a used code cannot be sent again; with two-factor the merchant starts from the row
          setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: !stepUpRequired })
          return
        }

        setMembers((prev) => prev.filter((m) => m.id !== member.id))
        setRemoveDialog({ open: false, member: null })
        retryTaskRef.current = null
        setFeedback({
          kind: 'success',
          message: formatTemplate(copy.feedback.memberRemoved, { name: member.displayName }),
        })
      } catch {
        setRemoveDialog({ open: false, member: null })
        retryTaskRef.current = async () => {
          await executeRemoveMember(member)
        }
        setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
      } finally {
        setMutatingMemberId(null)
      }
    },
    [actorRole, copy.feedback, forbidden403, members, locale, stepUpCode, stepUpRequired],
  )

  const submitInvitationRequest = useCallback(
    async (normalizedEmail: string, targetRole: TeamRoleChoice) => {
      if (typeof fetch !== 'function') return
      setSubmittingInvite(true)
      try {
        const res = await fetch(TEAM_API_ENDPOINTS.invitations, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            email: normalizedEmail,
            role: targetRole,
          }),
        })
        const payload = await safeReadJsonObject(res)

        if (res.status === 409) {
          const errCode = String(payload?.code ?? '')
          const conflictMessage =
            errCode === 'SEAT_LIMIT_REACHED'
              ? copy.feedback.conflict409SeatLimit
              : errCode === 'MEMBER_REMOVED'
                ? copy.feedback.conflict409Removed
                : copy.feedback.conflict409DuplicateInvite
          setFeedback({
            kind: 'conflict-409',
            message: conflictMessage,
            showReload: false,
          })
          return
        }

        if (res.status === 403) {
          setForbidden403(true)
          return
        }

        if (res.status === 404 || res.status === 501) {
          setFeedback({ kind: 'unconnected', message: copy.feedback.unconnectedAction })
          return
        }

        if (res.status === 429) {
          setCooldownSeconds(parseRetryAfterSeconds(res, payload))
          return
        }

        if (!res.ok) {
          retryTaskRef.current = async () => {
            await submitInvitationRequest(normalizedEmail, targetRole)
          }
          setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
          return
        }

        const effectiveEmailConfigured = typeof payload?.emailConfigured === 'boolean' ? payload.emailConfigured : emailConfigured
        setEmailConfigured(effectiveEmailConfigured)

        const rawInvitation =
          payload?.invitation && typeof payload.invitation === 'object'
            ? (payload.invitation as TeamInvitationInput)
            : ({
                id: `inv-${Date.now()}`,
                email: normalizedEmail,
                role: targetRole,
                status: 'pending',
                expiresAtIso: new Date(effectiveNowMs + 7 * 24 * 60 * 60 * 1000).toISOString(),
                manualInviteUrl: !effectiveEmailConfigured ? `/invite/accept?email=${encodeURIComponent(normalizedEmail)}` : null,
                sentCount: 1,
              } satisfies TeamInvitationInput)

        const created = normalizeTeamInvitation(rawInvitation, invitations.length)
        const fallbackManualUrl =
          created.manualInviteUrl ?? (!effectiveEmailConfigured ? sanitizeManualInvitePath(`/invite/accept?ref=${created.shortRef}`) : null)
        const enrichedInvitation: NormalizedTeamInvitation = {
          ...created,
          manualInviteUrl: fallbackManualUrl,
        }

        setInvitations((prev) => [enrichedInvitation, ...prev.filter((item) => item.id !== enrichedInvitation.id)])
        setInviteEmail('')
        setInviteValidationCode(null)
        retryTaskRef.current = null

        if (!effectiveEmailConfigured) {
          setLatestManualInviteUrl(enrichedInvitation.manualInviteUrl)
          setFeedback({
            kind: 'email-unconfigured',
            message: copy.feedback.inviteManualLinkReady,
          })
        } else {
          setLatestManualInviteUrl(null)
          setFeedback({
            kind: 'success',
            message: formatTemplate(copy.feedback.inviteEmailSent, { email: enrichedInvitation.email }),
          })
        }
      } catch {
        retryTaskRef.current = async () => {
          await submitInvitationRequest(normalizedEmail, targetRole)
        }
        setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
      } finally {
        setSubmittingInvite(false)
      }
    },
    [copy.feedback, effectiveNowMs, emailConfigured, invitations.length],
  )

  const handleInviteSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (cooldownSeconds > 0 || submittingInvite) return

      const check = validateInvitationDraft({
        rawEmail: inviteEmail,
        role: normalizeTeamRole(inviteRole),
        actorRole,
        members,
        invitations,
        seatLimit,
        nowMs: effectiveNowMs,
      })

      if (!check.ok) {
        setInviteValidationCode(check.code)
        inviteEmailRef.current?.focus()
        return
      }

      setInviteValidationCode(null)
      void submitInvitationRequest(check.normalizedEmail, inviteRole)
    },
    [actorRole, cooldownSeconds, effectiveNowMs, invitations, inviteEmail, inviteRole, members, seatLimit, submitInvitationRequest, submittingInvite],
  )

  const handleResendInvitation = useCallback(
    async (invitation: NormalizedTeamInvitation) => {
      if (!access.canInvite || typeof fetch !== 'function' || cooldownSeconds > 0) return
      setBusyInvitationId(invitation.id)
      try {
        const res = await fetch(TEAM_API_ENDPOINTS.invitationResend(invitation.id), {
          method: 'POST',
          headers: { accept: 'application/json' },
        })
        const payload = await safeReadJsonObject(res)

        if (res.status === 404 || res.status === 501) {
          setFeedback({ kind: 'unconnected', message: copy.feedback.unconnectedAction })
          return
        }
        if (res.status === 429) {
          setCooldownSeconds(parseRetryAfterSeconds(res, payload))
          return
        }
        if (res.status === 409 && payload?.code === 'SEAT_LIMIT_REACHED') {
          setFeedback({ kind: 'conflict-409', message: copy.feedback.conflict409SeatLimit, showReload: false })
          return
        }
        if (!res.ok) {
          retryTaskRef.current = async () => {
            await handleResendInvitation(invitation)
          }
          setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
          return
        }

        const effectiveEmailConfigured = typeof payload?.emailConfigured === 'boolean' ? payload.emailConfigured : emailConfigured
        setEmailConfigured(effectiveEmailConfigured)

        const updatedInvite =
          payload?.invitation && typeof payload.invitation === 'object'
            ? normalizeTeamInvitation(payload.invitation as TeamInvitationInput)
            : {
                ...invitation,
                expiresAtIso: new Date(effectiveNowMs + 7 * 24 * 60 * 60 * 1000).toISOString(),
                sentCount: invitation.sentCount + 1,
              }

        setInvitations((prev) => prev.map((item) => (item.id === invitation.id ? updatedInvite : item)))
        retryTaskRef.current = null

        if (!effectiveEmailConfigured) {
          setLatestManualInviteUrl(updatedInvite.manualInviteUrl ?? invitation.manualInviteUrl)
          setFeedback({
            kind: 'email-unconfigured',
            message: formatTemplate(copy.feedback.inviteResentManual, { email: invitation.email }),
          })
        } else {
          setFeedback({
            kind: 'success',
            message: formatTemplate(copy.feedback.inviteResentEmail, { email: invitation.email }),
          })
        }
      } catch {
        retryTaskRef.current = async () => {
          await handleResendInvitation(invitation)
        }
        setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
      } finally {
        setBusyInvitationId(null)
      }
    },
    [access.canInvite, cooldownSeconds, copy.feedback, effectiveNowMs, emailConfigured],
  )

  const handleRevokeInvitation = useCallback(
    async (invitation: NormalizedTeamInvitation) => {
      if (!access.canInvite || typeof fetch !== 'function' || cooldownSeconds > 0) return
      setBusyInvitationId(invitation.id)
      try {
        const res = await fetch(TEAM_API_ENDPOINTS.invitationRevoke(invitation.id), {
          method: 'DELETE',
          headers: { accept: 'application/json' },
        })
        const payload = await safeReadJsonObject(res)

        if (res.status === 404 || res.status === 501) {
          setFeedback({ kind: 'unconnected', message: copy.feedback.unconnectedAction })
          return
        }
        if (res.status === 429) {
          setCooldownSeconds(parseRetryAfterSeconds(res, payload))
          return
        }
        if (!res.ok) {
          retryTaskRef.current = async () => {
            await handleRevokeInvitation(invitation)
          }
          setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
          return
        }

        setInvitations((prev) => prev.filter((item) => item.id !== invitation.id))
        retryTaskRef.current = null
        setFeedback({
          kind: 'success',
          message: formatTemplate(copy.feedback.inviteRevoked, { email: invitation.email }),
        })
      } catch {
        retryTaskRef.current = async () => {
          await handleRevokeInvitation(invitation)
        }
        setFeedback({ kind: 'error-500', message: copy.feedback.error500Action, canRetry: true })
      } finally {
        setBusyInvitationId(null)
      }
    },
    [access.canInvite, cooldownSeconds, copy.feedback],
  )

  const handleCopyInviteLink = useCallback(
    async (linkPath: string | null) => {
      if (!linkPath) return
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(new URL(linkPath, window.location.origin).href)
        }
      } catch {
        // 剪贴板权限受限时仍保留可见链接文本框供手动复制
      }
      setFeedback({ kind: 'success', message: copy.feedback.linkCopied })
    },
    [copy.feedback.linkCopied],
  )

  if (fetchPhase === 'loading') {
    return (
      <section
        data-team-workbench=""
        data-viewport-mode={viewportMode}
        data-workbench-state="loading"
        aria-busy="true"
        aria-label={copy.states.loadingTitle}
        className="w-full min-w-0 space-y-6"
      >
        <p role="status" className="sr-only">
          {copy.states.loadingTitle}
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <SkeletonTable rows={4} columns={4} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonLine className="h-11 w-48 max-w-full rounded-[var(--radius-control)] motion-reduce:animate-none" />
      </section>
    )
  }

  if (fetchPhase === 'error') {
    return (
      <section data-team-workbench="" data-viewport-mode={viewportMode} data-workbench-state="error" className="w-full min-w-0">
        <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
              <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
              <h2 className="type-h2 text-ink">{copy.states.errorTitle}</h2>
              <p className="type-body text-ink-muted">{copy.states.errorDescription}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <Button
              type="button"
              variant="default"
              data-workbench-action="retry-load"
              onClick={() => {
                void fetchWorkspaceSnapshot()
              }}
              className="ui-press-primary min-h-11"
            >
              {copy.states.retryLoad}
            </Button>
          </div>
        </div>
      </section>
    )
  }

  if (fetchPhase === 'unconnected') {
    return (
      <section data-team-workbench="" data-viewport-mode={viewportMode} data-workbench-state="unconnected" className="w-full min-w-0">
        <div role="status" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
          <span className="inline-flex items-center rounded-full bg-warn-soft px-2.5 py-1 text-xs font-medium text-warn">{copy.states.unconnectedBadge}</span>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.unconnectedTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.unconnectedDescription}</p>
        </div>
      </section>
    )
  }

  const searchInputId = `${baseId}-member-search`
  const inviteHeadingId = `${baseId}-invite-heading`
  const inviteEmailId = `${baseId}-invite-email`
  const inviteEmailHintId = `${baseId}-invite-email-hint`
  const inviteEmailErrorId = `${baseId}-invite-email-error`
  const inviteRoleId = `${baseId}-invite-role`

  // ownership moves by transfer only, as on /settings/members
  const assignableRoles = resolveAssignableInviteRoles(access.actorRole === 'owner' ? 'OWNER' : access.actorRole === 'admin' ? 'ADMIN' : null).map(
    (role) => role.toLowerCase() as TeamRoleChoice,
  )
  const activeMembersTotal = members.filter((m) => m.status === 'active').length
  const seatText =
    typeof seatLimit === 'number'
      ? formatTemplate(copy.directory.seatUsage, {
          used: activeMembersTotal + invitations.length,
          limit: seatLimit,
        })
      : ''

  const directorySubtitle = formatTemplate(copy.directory.subtitle, {
    total: activeMembersTotal,
    owners: activeOwnerCount,
    seatText,
  })

  const isOwnerPromotion = ownerRoleDialog.nextRole === 'owner'
  const ownerRoleDialogTitle = isOwnerPromotion ? copy.dialogs.ownerRoleChange.promoteTitle : copy.dialogs.ownerRoleChange.demoteTitle
  const ownerRoleDialogDesc = ownerRoleDialog.member
    ? formatTemplate(isOwnerPromotion ? copy.dialogs.ownerRoleChange.promoteDescription : copy.dialogs.ownerRoleChange.demoteDescription, {
        name: ownerRoleDialog.member.displayName,
        email: ownerRoleDialog.member.email,
        targetRole: roleName(ownerRoleDialog.nextRole),
      })
    : ''

  return (
    <div data-team-workbench="" data-viewport-mode={viewportMode} data-workbench-state="ready" className="w-full min-w-0 space-y-6">
      {/* 只读权限视图横幅（member / viewer / 403） */}
      {access.isReadOnlyView ? (
        <div
          data-readonly-banner=""
          role="status"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4 text-ink"
        >
          <span aria-hidden="true" className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface text-info">
            <Icon name="clock" size={14} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-body-strong text-ink">{copy.banners.readonlyTitle}</p>
            <p className="type-caption text-ink-muted">{copy.banners.readonlyDescription}</p>
          </div>
        </div>
      ) : null}

      {/* 最后一位所有者防锁定保护常驻说明 */}
      {!access.isReadOnlyView && activeOwnerCount <= 1 ? (
        <div
          data-last-owner-guard=""
          role="status"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-ink"
        >
          <span aria-hidden="true" className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface text-warn">
            <Icon name="alertTriangle" size={14} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-body-strong text-ink">{copy.banners.lastOwnerTitle}</p>
            <p className="type-caption text-ink-muted">{copy.banners.lastOwnerDescription}</p>
          </div>
        </div>
      ) : null}

      {/* 429 频率保护冷却横幅 */}
      {cooldownSeconds > 0 ? (
        <div data-cooldown-banner="" role="alert" className="rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4">
          <p className="type-body-strong text-warn">{copy.banners.cooldownTitle}</p>
          <p className="type-caption mt-1 text-ink-muted">{formatTemplate(copy.banners.cooldownDescription, { seconds: cooldownSeconds })}</p>
        </div>
      ) : null}

      {/* 写操作回执与异常横幅（409 冲突 / 500 可重试 / 404·501 未接入 / 发信通道未接入诚实态） */}
      {feedback.kind !== 'none' ? (
        <div
          data-action-feedback={feedback.kind}
          role={['conflict-409', 'error-500', 'ownership-transfer'].includes(feedback.kind) ? 'alert' : 'status'}
          className={cn(
            'space-y-3 rounded-[var(--radius-card)] border p-4 shadow-[var(--shadow-card)]',
            feedback.kind === 'conflict-409' || feedback.kind === 'error-500'
              ? 'border-danger/30 bg-danger-soft text-ink'
              : ['email-unconfigured', 'unconnected', 'ownership-transfer'].includes(feedback.kind)
                ? 'border-warn/30 bg-warn-soft text-ink'
                : 'border-ok/30 bg-ok-soft text-ink',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 type-body-strong [overflow-wrap:anywhere]">{redactRawUuids(feedback.message)}</p>
            {feedback.kind === 'ownership-transfer' ? (
              <a href="/settings/ownership" className="inline-flex min-h-11 items-center type-body-strong underline">
                {copy.feedback.openOwnershipPage}
              </a>
            ) : null}
            {feedback.kind === 'conflict-409' && feedback.showReload ? (
              <Button
                type="button"
                variant="outline"
                data-action-reload="true"
                onClick={() => {
                  void reloadRosterAfterConflict()
                }}
                className="min-h-11 bg-surface"
              >
                {copy.feedback.reloadRoster}
              </Button>
            ) : null}
            {feedback.kind === 'error-500' && feedback.canRetry ? (
              <Button
                type="button"
                variant="default"
                data-action-retry="true"
                onClick={() => {
                  const task = retryTaskRef.current
                  if (task) void task()
                }}
                className="min-h-11"
              >
                {copy.feedback.retryAction}
              </Button>
            ) : null}
          </div>

          {feedback.kind === 'email-unconfigured' && latestManualInviteUrl ? (
            <div data-manual-invite-box="true" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3">
              <p className="type-caption font-medium text-ink">{copy.invite.manualLinkTitle}</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <code className="min-w-0 flex-1 rounded-[var(--radius-control)] bg-surface-muted px-3 py-2 font-mono text-xs text-ink [overflow-wrap:anywhere]">
                  {new URL(latestManualInviteUrl, window.location.origin).href}
                </code>
                <Button
                  type="button"
                  variant="outline"
                  data-copy-invite-link="true"
                  onClick={() => {
                    void handleCopyInviteLink(latestManualInviteUrl)
                  }}
                  className="min-h-11"
                >
                  {copy.feedback.copyOneTimeLink}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 1. 角色能力边界矩阵（4 类角色 × 4 大业务能力域） */}
      <section
        data-capability-matrix="true"
        aria-labelledby={`${baseId}-matrix-title`}
        className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={`${baseId}-matrix-title`} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.matrix.title}
          </h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.matrix.subtitle}</p>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visibleMatrixRoles.map((role) => (
            <div key={role} data-matrix-role={role} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold', roleBadgeStyle(role))}>
                  {copy.roles[role]}
                </span>
              </div>
              <p className="type-caption mt-2 text-ink-muted [overflow-wrap:anywhere]">{copy.roleSummaries[role]}</p>
            </div>
          ))}
        </div>

        <div className="mt-4 overflow-x-auto rounded-[var(--radius-control)] border border-line">
          <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
            <thead className="bg-surface-muted text-ink">
              <tr>
                <th scope="col" className="border-b border-line px-4 py-3 font-semibold">
                  {copy.matrix.roleColumn}
                </th>
                {visibleMatrixRoles.map((role) => (
                  <th key={role} scope="col" className="border-b border-line px-4 py-3 font-semibold">
                    {copy.roles[role]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line bg-surface">
              {TEAM_CAPABILITY_DOMAINS.map((domain: TeamCapabilityDomain) => (
                <tr key={domain}>
                  <th scope="row" className="align-top px-4 py-3.5 font-medium text-ink">
                    <div className="space-y-0.5">
                      <p className="type-body-strong text-ink">{copy.matrix.domains[domain].label}</p>
                      <p className="type-caption text-ink-muted">{copy.matrix.domains[domain].hint}</p>
                    </div>
                  </th>
                  {visibleMatrixRoles.map((role) => {
                    const level = ROLE_CAPABILITY_MATRIX[role][domain]
                    return (
                      <td key={`${role}-${domain}`} data-matrix-cell={`${role}:${domain}`} className="align-top px-4 py-3.5">
                        <div className="space-y-1">
                          <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium', levelBadgeStyle(level))}>
                            {copy.matrix.levels[level]}
                          </span>
                          <p className="type-caption text-ink-muted">{copy.matrix.cellNotes[domain][role]}</p>
                        </div>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. 成员名录、按角色筛选与关键词搜索 + 角色乐观锁更新与防锁定保护 */}
      <section
        aria-labelledby={`${baseId}-directory-title`}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={`${baseId}-directory-title`} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.directory.title}
            </h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{directorySubtitle}</p>
          </div>
        </div>

        <search className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <fieldset className="min-w-0 space-y-1.5">
              <legend className="type-caption font-medium text-ink-muted">{copy.directory.roleFilterLegend}</legend>
              <div className="flex flex-wrap items-center gap-2">
                {(['all', ...visibleMatrixRoles] as const).map((roleOption) => {
                  const active = roleFilter === roleOption
                  return (
                    <button
                      key={roleOption}
                      type="button"
                      data-role-filter={roleOption}
                      aria-pressed={active}
                      onClick={() => setRoleFilter(roleOption)}
                      className={cn(
                        'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium',
                        active ? 'border-brand bg-brand text-on-brand' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
                      )}
                    >
                      {copy.roles[roleOption]}
                    </button>
                  )
                })}
              </div>
            </fieldset>

            <div className="flex min-w-0 flex-1 flex-col gap-1.5 lg:max-w-sm">
              <label htmlFor={searchInputId} className="type-caption font-medium text-ink">
                {copy.directory.searchLabel}
              </label>
              <div className="flex min-w-0 items-center gap-2">
                <input
                  id={searchInputId}
                  name="memberSearch"
                  type="search"
                  data-member-search="true"
                  value={searchQuery}
                  placeholder={copy.directory.searchPlaceholder}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(e) => setSearchQuery(e.currentTarget.value)}
                  className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus-visible:border-brand"
                />
                {roleFilter !== 'all' || searchQuery.trim().length > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setRoleFilter('all')
                      setSearchQuery('')
                    }}
                    className="min-h-11"
                  >
                    {copy.directory.clearFilters}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </search>

        {visibleMembers.length === 0 ? (
          <div className="rounded-[var(--radius-control)] border border-dashed border-line p-6 text-center">
            <p className="type-body-strong text-ink">{copy.states.emptyMembersTitle}</p>
            <p className="type-caption mt-1 text-ink-muted">{copy.states.emptyMembersDescription}</p>
          </div>
        ) : (
          <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
            {visibleMembers.map((member) => {
              const soleOwnerLocked = member.role === 'owner' && member.status === 'active' && activeOwnerCount <= 1
              const adminBlockedOnOwner = access.actorRole === 'admin' && member.role === 'owner'
              const isRowMutating = mutatingMemberId === member.id
              const roleSelectId = `${baseId}-role-${member.shortRef}`
              const shownRole: TeamRoleChoice = member.assignedRole ?? member.role
              const offered: readonly TeamRoleChoice[] = access.canAssignOwner || member.role === 'owner' ? ['owner', ...assignableRoles] : assignableRoles
              const selectableRoles = offered.includes(shownRole) ? offered : [...offered, shownRole]

              return (
                <li key={member.shortRef} data-member-row={member.shortRef} className="space-y-2.5 p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="type-body-strong text-ink">{member.displayName}</span>
                        <span className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', roleBadgeStyle(member.role))}>
                          {roleName(shownRole)}
                        </span>
                        {member.isCurrentUser ? (
                          <span className="inline-flex items-center rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted">
                            {copy.directory.currentUserBadge}
                          </span>
                        ) : null}
                        <span className="font-mono text-xs text-ink-subtle">{member.shortRef}</span>
                        <span className="text-xs text-ink-subtle">{formatTemplate(copy.directory.versionBadge, { version: member.version })}</span>
                      </div>
                      <p className="type-caption text-ink-muted">{member.email}</p>
                    </div>

                    {!access.isReadOnlyView ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor={roleSelectId} className="sr-only">
                          {formatTemplate(copy.directory.roleSelectLabel, { name: member.displayName })}
                        </label>
                        <select
                          id={roleSelectId}
                          name={`role-${member.shortRef}`}
                          data-member-role-select={member.shortRef}
                          value={shownRole}
                          disabled={
                            soleOwnerLocked ||
                            adminBlockedOnOwner ||
                            (member.isCurrentUser && access.actorRole !== 'owner') ||
                            isRowMutating ||
                            cooldownSeconds > 0
                          }
                          onChange={(e) => handleMemberRoleSelectChange(member, e)}
                          className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:border-brand disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted"
                        >
                          {selectableRoles.map((roleOpt) => (
                            <option key={roleOpt} value={roleOpt}>
                              {roleName(roleOpt)}
                            </option>
                          ))}
                        </select>

                        <Button
                          type="button"
                          variant="outline"
                          data-member-remove={member.shortRef}
                          disabled={soleOwnerLocked || adminBlockedOnOwner || isRowMutating || cooldownSeconds > 0}
                          onClick={() => handleRequestRemoveMember(member)}
                          className="min-h-11"
                        >
                          {copy.directory.removeButton}
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {!access.isReadOnlyView && soleOwnerLocked ? (
                    <p data-member-lock-note={member.shortRef} className="type-caption text-warn [overflow-wrap:anywhere]">
                      {copy.directory.soleOwnerLockNote}
                    </p>
                  ) : null}

                  {!access.isReadOnlyView && !soleOwnerLocked && adminBlockedOnOwner ? (
                    <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">{copy.directory.adminCannotEditOwnerNote}</p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* 3. 邮箱邀请表单（仅可写角色可见；member / viewer / 403 下 0 写入口） */}
      {access.canInvite ? (
        <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id={inviteHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
                {copy.invite.title}
              </h2>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.invite.subtitle}</p>
            </div>
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium',
                emailConfigured ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
              )}
            >
              <Icon name="mail" size={14} />
              {emailConfigured ? copy.banners.emailConfiguredBadge : copy.banners.emailUnconfiguredBadge}
            </span>
          </div>

          <form
            method="post"
            action={TEAM_API_ENDPOINTS.invitations}
            noValidate
            data-invite-form="true"
            aria-labelledby={inviteHeadingId}
            onSubmit={handleInviteSubmit}
            className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] md:items-start"
          >
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={inviteEmailId} className="type-body-strong text-ink">
                {copy.invite.emailLabel} <span aria-hidden="true">*</span>
              </label>
              <input
                ref={inviteEmailRef}
                id={inviteEmailId}
                name="email"
                type="email"
                required
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-invite-email="true"
                value={inviteEmail}
                placeholder={copy.invite.emailPlaceholder}
                aria-invalid={inviteValidationCode ? 'true' : 'false'}
                aria-describedby={inviteValidationCode ? inviteEmailErrorId : inviteEmailHintId}
                onChange={(e) => {
                  const nextVal = e.currentTarget.value
                  setInviteEmail(nextVal)
                  if (inviteValidationCode) {
                    const recheck = validateInvitationDraft({
                      rawEmail: nextVal,
                      role: normalizeTeamRole(inviteRole),
                      actorRole,
                      members,
                      invitations,
                      seatLimit,
                      nowMs: effectiveNowMs,
                    })
                    if (recheck.ok) {
                      setInviteValidationCode(null)
                    }
                  }
                }}
                onBlur={() => {
                  if (!inviteEmail.trim()) return
                  const blurCheck = validateInvitationDraft({
                    rawEmail: inviteEmail,
                    role: normalizeTeamRole(inviteRole),
                    actorRole,
                    members,
                    invitations,
                    seatLimit,
                    nowMs: effectiveNowMs,
                  })
                  if (!blurCheck.ok) {
                    setInviteValidationCode(blurCheck.code)
                  }
                }}
                className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus-visible:border-brand aria-[invalid=true]:border-danger"
              />
              {inviteValidationCode ? (
                <p id={inviteEmailErrorId} role="alert" className="type-caption text-danger [overflow-wrap:anywhere]">
                  {copy.invite.validation[inviteValidationCode]}
                </p>
              ) : (
                <p id={inviteEmailHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.invite.emailHint}
                </p>
              )}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={inviteRoleId} className="type-body-strong text-ink">
                {copy.invite.roleLabel}
              </label>
              <select
                id={inviteRoleId}
                name="role"
                data-invite-role="true"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.currentTarget.value as TeamRoleChoice)}
                className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:border-brand"
              >
                {assignableRoles.map((roleOpt) => (
                  <option key={roleOpt} value={roleOpt}>
                    {roleName(roleOpt)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col justify-end md:pt-7">
              <Button
                type="submit"
                variant="default"
                data-invite-submit="true"
                disabled={submittingInvite || cooldownSeconds > 0}
                aria-busy={submittingInvite ? 'true' : undefined}
                className="ui-press-primary min-h-11 w-full md:w-auto"
              >
                {submittingInvite ? copy.invite.submittingButton : copy.invite.submitButton}
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      {/* 4. 待接受邀请队列（目标邮箱、预设角色、过期倒计时、重发与撤销） */}
      <section
        data-invitations-queue="true"
        aria-labelledby={`${baseId}-queue-title`}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={`${baseId}-queue-title`} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.queue.title}
          </h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.queue.subtitle}</p>
        </div>

        {invitations.length === 0 ? (
          <div data-invitations-empty="true" className="rounded-[var(--radius-control)] border border-dashed border-line p-6 text-center">
            <p className="type-body-strong text-ink">{copy.states.emptyInvitationsTitle}</p>
            <p className="type-caption mt-1 text-ink-muted">{copy.states.emptyInvitationsDescription}</p>
          </div>
        ) : (
          <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
            {invitations.map((inv) => {
              const countdown = computeInviteCountdown(inv.expiresAtIso, effectiveNowMs)
              const countdownText = countdown.expired
                ? copy.queue.countdownExpired
                : countdown.remainingDays > 0
                  ? formatTemplate(copy.queue.countdownRemaining, {
                      days: countdown.remainingDays,
                      hours: countdown.remainingHours,
                    })
                  : formatTemplate(copy.queue.countdownHoursOnly, {
                      hours: countdown.remainingHours,
                      minutes: countdown.remainingMinutes,
                    })
              const isBusy = busyInvitationId === inv.id
              const manualMode = !emailConfigured || Boolean(inv.manualInviteUrl)

              return (
                <li key={inv.shortRef} data-invitation-row={inv.shortRef} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="type-body-strong text-ink">{inv.email}</span>
                      <span className={cn('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', roleBadgeStyle(inv.role))}>
                        {copy.queue.presetRoleLabel}: {roleName(inv.assignedRole ?? inv.role)}
                      </span>
                      <span
                        data-invitation-countdown={inv.shortRef}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium',
                          countdown.urgency === 'expired'
                            ? 'bg-danger-soft text-danger'
                            : countdown.urgency === 'critical'
                              ? 'bg-warn-soft text-warn'
                              : 'bg-surface-muted text-ink-muted',
                        )}
                      >
                        <Icon name="clock" size={12} />
                        {countdownText}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-subtle">
                      <span className="font-mono">{inv.shortRef}</span>
                      <span>·</span>
                      <span>{manualMode ? copy.queue.manualDeliveryTag : copy.queue.emailDeliveryTag}</span>
                      <span>·</span>
                      <span>{formatTemplate(copy.queue.sentCountLabel, { count: inv.sentCount })}</span>
                    </div>
                  </div>

                  {access.canInvite ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {inv.manualInviteUrl ? (
                        <Button
                          type="button"
                          variant="outline"
                          data-invite-copy={inv.shortRef}
                          disabled={isBusy}
                          onClick={() => {
                            void handleCopyInviteLink(inv.manualInviteUrl)
                          }}
                          className="min-h-11"
                        >
                          {copy.queue.copyLinkButton}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        data-invite-resend={inv.shortRef}
                        disabled={isBusy || cooldownSeconds > 0}
                        onClick={() => {
                          void handleResendInvitation(inv)
                        }}
                        className="min-h-11"
                      >
                        {copy.queue.resendButton}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        data-invite-revoke={inv.shortRef}
                        disabled={isBusy || cooldownSeconds > 0}
                        onClick={() => {
                          void handleRevokeInvitation(inv)
                        }}
                        className="min-h-11 text-danger hover:text-danger"
                      >
                        {copy.queue.revokeButton}
                      </Button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* 原生 <dialog>：移除成员二次确认 */}
      <TeamConfirmDialog
        id={`${baseId}-remove-dialog`}
        dialogKind="confirm-remove-member"
        open={removeDialog.open}
        onOpenChange={(open) => {
          if (!open) setRemoveDialog({ open: false, member: null })
        }}
        title={copy.dialogs.removeMember.title}
        description={
          removeDialog.member
            ? formatTemplate(copy.dialogs.removeMember.description, {
                name: removeDialog.member.displayName,
                email: removeDialog.member.email,
              })
            : ''
        }
        closeLabel={copy.dialogs.closeAriaLabel}
        cancelLabel={copy.dialogs.cancelButton}
        confirmLabel={copy.dialogs.removeMember.confirmButton}
        processingLabel={copy.dialogs.processingButton}
        confirmVariant="danger"
        busy={Boolean(removeDialog.member && mutatingMemberId === removeDialog.member.id)}
        viewportMode={viewportMode}
        onConfirm={() => {
          if (removeDialog.member) {
            void executeRemoveMember(removeDialog.member)
          }
        }}
      >
        {stepUpRequired && removeDialog.open ? (
          <StepUpCodeField
            locale={locale}
            value={stepUpCode}
            error={stepUpError}
            disabled={mutatingMemberId !== null}
            onChange={(next) => {
              setStepUpCode(next)
              setStepUpError(null)
            }}
          />
        ) : null}
      </TeamConfirmDialog>

      {/* 原生 <dialog>：所有者角色委任或降权二次确认 */}
      <TeamConfirmDialog
        id={`${baseId}-owner-role-dialog`}
        dialogKind="confirm-owner-role"
        open={ownerRoleDialog.open}
        onOpenChange={(open) => {
          if (!open) setOwnerRoleDialog((prev) => ({ ...prev, open: false, member: null }))
        }}
        title={ownerRoleDialogTitle}
        description={ownerRoleDialogDesc}
        closeLabel={copy.dialogs.closeAriaLabel}
        cancelLabel={copy.dialogs.cancelButton}
        confirmLabel={copy.dialogs.ownerRoleChange.confirmButton}
        processingLabel={copy.dialogs.processingButton}
        confirmVariant={isOwnerPromotion ? 'default' : 'danger'}
        busy={Boolean(ownerRoleDialog.member && mutatingMemberId === ownerRoleDialog.member.id)}
        viewportMode={viewportMode}
        onConfirm={() => {
          if (ownerRoleDialog.member) {
            void executeRolePatch(ownerRoleDialog.member, ownerRoleDialog.nextRole)
          }
        }}
      />
    </div>
  )
}
