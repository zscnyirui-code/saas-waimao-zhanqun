'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import { AuditExportStepUpDialog, RemoveMemberStepUpDialog } from './members-audit-dialogs'
import {
  AUDIT_ACTION_CATEGORIES,
  AUDIT_TIME_RANGES,
  type AuditActionCategory,
  type AuditExportPhase,
  type AuditTimeRange,
  buildWorkspaceContextSummary,
  CANONICAL_INVITABLE_ROLES,
  CANONICAL_MEMBER_ROLES,
  countActiveOwners,
  evaluateActorPermissions,
  evaluateMemberRemovalGuard,
  evaluateRoleChangeGuard,
  filterAndPaginateAuditLogs,
  formatUtcDisplay,
  isRoleSelectLocked,
  isValidStepUpCode,
  type KybDraftInput,
  type KybStatus,
  type MemberRole,
  type MembersAuditSnapshotInput,
  type NormalizedAuditExportReceipt,
  type NormalizedKybRecord,
  type NormalizedMembersAuditSnapshot,
  normalizeAuditExportReceipt,
  normalizeKybRecord,
  normalizeMemberRole,
  normalizeMembersAuditSnapshot,
  normalizeSingleMember,
  type SpecificAuditCategory,
  validateFullKybDraft,
  validateKybStep,
  validateMemberInviteInput,
  type WorkspaceContextSummary,
} from './members-audit-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface MembersAuditWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceContext?: WorkspaceContextSummary
  readonly initialSnapshot?: MembersAuditSnapshotInput
  readonly autoFetch?: boolean
  readonly fetchImpl?: typeof fetch
  readonly nowIso?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly auditPageSize?: number
}

type ServiceState = 'loading' | 'ready' | 'degraded' | 'error'

const KYB_BADGE_STYLE: Readonly<Record<KybStatus, string>> = {
  unsubmitted: 'border-line bg-surface-muted text-ink-muted',
  pending_review: 'border-info/30 bg-info-soft text-info',
  approved: 'border-ok/30 bg-ok-soft text-ok',
  rejected: 'border-danger/30 bg-danger-soft text-danger',
}

const AUDIT_CATEGORY_STYLE: Readonly<Record<SpecificAuditCategory, string>> = {
  member_access: 'border-brand/25 bg-brand-soft text-brand',
  role_permission: 'border-warn/25 bg-warn-soft text-warn',
  kyb_verification: 'border-ok/25 bg-ok-soft text-ok',
  security_export: 'border-info/25 bg-info-soft text-info',
}

function buildKybDraftFromRecord(kyb: NormalizedKybRecord): KybDraftInput {
  return {
    entityName: kyb.entityName,
    registrationNumber: kyb.registrationNumber,
    documentNumber: kyb.documentNumber,
    contactName: kyb.contactName,
    contactEmail: kyb.contactEmail,
  }
}

export function MembersAuditWorkbench({
  locale,
  workspaceContext,
  initialSnapshot,
  autoFetch = true,
  fetchImpl,
  nowIso,
  viewportMode = 'auto',
  auditPageSize = 5,
}: MembersAuditWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const activeFetch = fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
  const uid = useId()

  const safeContext = useMemo(() => workspaceContext ?? buildWorkspaceContextSummary(), [workspaceContext])

  const referenceNowMs = useMemo(() => {
    if (nowIso) {
      const parsed = Date.parse(nowIso)
      if (Number.isFinite(parsed)) return parsed
    }
    return Date.now()
  }, [nowIso])

  const [snapshot, setSnapshot] = useState<NormalizedMembersAuditSnapshot>(() => normalizeMembersAuditSnapshot(initialSnapshot, safeContext))
  const [serviceState, setServiceState] = useState<ServiceState>(() => (autoFetch ? 'loading' : 'ready'))
  const [forcedReadOnly, setForcedReadOnly] = useState(false)

  // 成员邀请与操作状态
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<MemberRole>('sales')
  const [inviteError, setInviteError] = useState<string | null>(null)
  const [inviteEmailInvalid, setInviteEmailInvalid] = useState(false)
  const [inviteNotice, setInviteNotice] = useState<string | null>(null)
  const [inviteSubmitting, setInviteSubmitting] = useState(false)

  const [roleDrafts, setRoleDrafts] = useState<Record<string, MemberRole>>({})
  const [roleUpdatingId, setRoleUpdatingId] = useState<string | null>(null)
  const [memberActionNotice, setMemberActionNotice] = useState<string | null>(null)
  const [memberActionError, setMemberActionError] = useState<string | null>(null)

  const [removeTargetId, setRemoveTargetId] = useState<string | null>(null)
  const [removeStepUpCode, setRemoveStepUpCode] = useState('')
  const [removeDialogError, setRemoveDialogError] = useState<string | null>(null)
  const [removeSubmitting, setRemoveSubmitting] = useState(false)

  // 企业验证分步表单状态
  const [kybStep, setKybStep] = useState<1 | 2 | 3>(1)
  const [kybDraft, setKybDraft] = useState<KybDraftInput>(() => buildKybDraftFromRecord(normalizeMembersAuditSnapshot(initialSnapshot, safeContext).kyb))
  const [kybFieldErrors, setKybFieldErrors] = useState<Partial<Record<keyof KybDraftInput, string>>>({})
  const [kybSubmitting, setKybSubmitting] = useState(false)
  const [kybSubmitError, setKybSubmitError] = useState<string | null>(null)

  // 审计日志筛选、分页与受控四步导出状态
  const [auditTimeRange, setAuditTimeRange] = useState<AuditTimeRange>('30d')
  const [auditActionType, setAuditActionType] = useState<AuditActionCategory>('all')
  const [auditActorQuery, setAuditActorQuery] = useState('')
  const [auditPage, setAuditPage] = useState(1)

  const [exportRange, setExportRange] = useState<AuditTimeRange>('30d')
  const [exportPhase, setExportPhase] = useState<AuditExportPhase>('select_range')
  const [exportPreviewCount, setExportPreviewCount] = useState<number | null>(null)
  const [exportStepUpCode, setExportStepUpCode] = useState('')
  const [exportStepUpError, setExportStepUpError] = useState<string | null>(null)
  const [exportSubmitting, setExportSubmitting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportReceipt, setExportReceipt] = useState<NormalizedAuditExportReceipt | null>(null)

  // 同步外部切换的新快照（支持同一根节点重渲染切换场景）
  const [prevInitialSnapshot, setPrevInitialSnapshot] = useState(initialSnapshot)
  if (initialSnapshot !== prevInitialSnapshot) {
    setPrevInitialSnapshot(initialSnapshot)
    if (!autoFetch && initialSnapshot) {
      const nextNorm = normalizeMembersAuditSnapshot(initialSnapshot, safeContext)
      setSnapshot(nextNorm)
      setServiceState('ready')
      setForcedReadOnly(false)
      setInviteEmail('')
      setInviteRole('sales')
      setInviteError(null)
      setInviteEmailInvalid(false)
      setInviteNotice(null)
      setRoleDrafts({})
      setMemberActionError(null)
      setMemberActionNotice(null)
      setRemoveTargetId(null)
      setKybStep(1)
      setKybDraft(buildKybDraftFromRecord(nextNorm.kyb))
      setKybFieldErrors({})
      setKybSubmitError(null)
      setAuditTimeRange('30d')
      setAuditActionType('all')
      setAuditActorQuery('')
      setAuditPage(1)
      setExportRange('30d')
      setExportPhase('select_range')
      setExportPreviewCount(null)
      setExportStepUpCode('')
      setExportStepUpError(null)
      setExportError(null)
      setExportReceipt(null)
    }
  }

  const reqSeqRef = useRef(0)
  const inviteInFlightRef = useRef(false)
  const roleChangeInFlightRef = useRef(false)
  const removeInFlightRef = useRef(false)
  const kybInFlightRef = useRef(false)
  const exportInFlightRef = useRef(false)

  const loadSnapshot = useCallback(async () => {
    if (!activeFetch) return
    reqSeqRef.current += 1
    const seq = reqSeqRef.current
    setServiceState('loading')
    setForcedReadOnly(false)

    try {
      const res = await activeFetch('/api/settings/members-audit', { method: 'GET', cache: 'no-store' })
      if (seq !== reqSeqRef.current) return

      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setSnapshot(
          normalizeMembersAuditSnapshot(
            {
              actorRole: 'viewer',
              members: [],
              kyb: { status: 'unsubmitted' },
              auditEvents: [],
            },
            safeContext,
          ),
        )
        setForcedReadOnly(false)
        setServiceState('degraded')
        return
      }

      if (res.status === 403) {
        let parsedBody: unknown = null
        try {
          parsedBody = await res.json()
        } catch {
          parsedBody = null
        }
        if (seq !== reqSeqRef.current) return
        const nextNorm = normalizeMembersAuditSnapshot(parsedBody ?? { actorRole: 'viewer', members: [], auditEvents: [] }, safeContext)
        setSnapshot(nextNorm)
        setKybDraft(buildKybDraftFromRecord(nextNorm.kyb))
        setForcedReadOnly(true)
        setServiceState('ready')
        return
      }

      if (!res.ok) {
        setServiceState('error')
        return
      }

      const jsonBody: unknown = await res.json()
      if (seq !== reqSeqRef.current) return
      const nextNorm = normalizeMembersAuditSnapshot(jsonBody, safeContext)
      setSnapshot(nextNorm)
      setKybDraft(buildKybDraftFromRecord(nextNorm.kyb))
      setForcedReadOnly(false)
      setServiceState('ready')
    } catch {
      if (seq !== reqSeqRef.current) return
      setServiceState('error')
    }
  }, [activeFetch, safeContext])

  useEffect(() => {
    if (!autoFetch) return
    void loadSnapshot()
  }, [autoFetch, loadSnapshot])

  const permissions = useMemo(() => evaluateActorPermissions(snapshot.actorRole, forcedReadOnly), [snapshot.actorRole, forcedReadOnly])
  const activeOwnerCount = useMemo(() => countActiveOwners(snapshot.members), [snapshot.members])

  const assignableInviteRoles = useMemo<readonly MemberRole[]>(
    () => (snapshot.actorRole === 'owner' ? ['owner', ...CANONICAL_INVITABLE_ROLES] : CANONICAL_INVITABLE_ROLES),
    [snapshot.actorRole],
  )

  const removeTargetMember = useMemo(() => snapshot.members.find((m) => m.id === removeTargetId) ?? null, [snapshot.members, removeTargetId])

  const paginatedAudit = useMemo(
    () =>
      filterAndPaginateAuditLogs(
        snapshot.auditEvents,
        {
          timeRange: auditTimeRange,
          actionType: auditActionType,
          actorQuery: auditActorQuery,
          page: auditPage,
          pageSize: auditPageSize,
        },
        referenceNowMs,
      ),
    [snapshot.auditEvents, auditTimeRange, auditActionType, auditActorQuery, auditPage, auditPageSize, referenceNowMs],
  )

  const handleInviteSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (inviteInFlightRef.current) return

    const check = validateMemberInviteInput({
      email: inviteEmail,
      role: inviteRole,
      existingMembers: snapshot.members,
      actorRole: snapshot.actorRole,
      forcedReadOnly,
    })

    if (!check.ok) {
      setInviteEmailInvalid(check.code === 'EMAIL_REQUIRED' || check.code === 'INVALID_EMAIL' || check.code === 'ALREADY_MEMBER')
      setInviteError(copy.members.inviteErrors[check.code])
      setInviteNotice(null)
      return
    }

    if (!activeFetch) return
    inviteInFlightRef.current = true
    setInviteSubmitting(true)
    setInviteEmailInvalid(false)
    setInviteError(null)
    setInviteNotice(null)

    try {
      const res = await activeFetch('/api/settings/members-audit/members', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: check.normalizedEmail, role: check.role }),
      })

      if (res.status === 403) {
        setForcedReadOnly(true)
        return
      }
      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setInviteError(copy.banners.degradedBody)
        return
      }
      if (!res.ok) {
        setInviteError(copy.members.inviteErrors.REQUEST_FAILED)
        return
      }

      const payload = (await res.json()) as { member?: unknown; invite?: unknown; mailSent?: boolean; inviteUrl?: string }
      const added = normalizeSingleMember(
        payload?.member ??
          payload?.invite ?? {
            id: `invited-${Date.now()}`,
            name: check.normalizedEmail.split('@')[0] ?? 'Invited Member',
            email: check.normalizedEmail,
            role: check.role,
            status: 'invited',
          },
        snapshot.currentOperatorId,
        snapshot.members.length,
      )
      setSnapshot((prev) => ({
        ...prev,
        members: [...prev.members, added],
      }))
      setInviteEmail('')
      setInviteRole('sales')
      setInviteNotice(
        payload?.mailSent === false && payload.inviteUrl
          ? `${copy.members.inviteNotEmailed} ${new URL(payload.inviteUrl, window.location.origin).href}`
          : copy.members.inviteSuccessNotice,
      )
    } catch {
      setInviteError(copy.members.inviteErrors.REQUEST_FAILED)
    } finally {
      inviteInFlightRef.current = false
      setInviteSubmitting(false)
    }
  }

  const handleMemberRoleChange = async (memberId: string, rawNextRole: string) => {
    if (roleChangeInFlightRef.current) return
    const target = snapshot.members.find((m) => m.id === memberId)
    if (!target) return

    const nextRole: MemberRole = normalizeMemberRole(rawNextRole, target.role)

    const guard = evaluateRoleChangeGuard({
      actorRole: snapshot.actorRole,
      forcedReadOnly,
      target,
      nextRole,
      activeOwnerCount,
    })

    if (!guard.allowed) {
      return
    }

    if (!activeFetch) return
    roleChangeInFlightRef.current = true
    setRoleUpdatingId(memberId)
    setRoleDrafts((prev) => ({ ...prev, [memberId]: nextRole }))
    setMemberActionError(null)
    setMemberActionNotice(null)

    try {
      const res = await activeFetch(`/api/settings/members-audit/members/${encodeURIComponent(memberId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: nextRole }),
      })

      if (res.status === 403) {
        setForcedReadOnly(true)
        return
      }
      if (!res.ok) {
        const refusal = res.status === 409 ? ((await res.json().catch(() => null)) as { code?: string } | null) : null
        if (refusal?.code === 'OWNERSHIP_TRANSFER_REQUIRED') {
          setRoleDrafts(({ [memberId]: _refused, ...rest }) => rest)
          setMemberActionError(copy.members.ownershipTransferRequired)
        } else setMemberActionError(copy.members.roleUpdateFailed)
        return
      }

      setSnapshot((prev) => ({
        ...prev,
        members: prev.members.map((m) => (m.id === memberId ? { ...m, role: nextRole } : m)),
      }))
      setRoleDrafts((prev) => {
        const nextMap = { ...prev }
        delete nextMap[memberId]
        return nextMap
      })
      setMemberActionNotice(copy.members.roleUpdatedToast)
    } catch {
      setMemberActionError(copy.members.roleUpdateFailed)
    } finally {
      roleChangeInFlightRef.current = false
      setRoleUpdatingId(null)
    }
  }

  const handleOpenRemoveDialog = (memberId: string) => {
    const target = snapshot.members.find((m) => m.id === memberId)
    if (!target) return
    const guard = evaluateMemberRemovalGuard({
      actorRole: snapshot.actorRole,
      forcedReadOnly,
      target,
      activeOwnerCount,
    })
    if (!guard.allowed) return
    setRemoveTargetId(memberId)
    setRemoveStepUpCode('')
    setRemoveDialogError(null)
  }

  const handleConfirmRemoveMember = async () => {
    if (removeInFlightRef.current) return
    if (!removeTargetMember) return

    const guard = evaluateMemberRemovalGuard({
      actorRole: snapshot.actorRole,
      forcedReadOnly,
      target: removeTargetMember,
      activeOwnerCount,
    })
    if (!guard.allowed) return

    const trimmedCode = removeStepUpCode.trim()
    if (snapshot.stepUpRequired && !isValidStepUpCode(trimmedCode)) {
      setRemoveDialogError(copy.removeDialog.invalidCodeError)
      return
    }

    if (!activeFetch) return
    removeInFlightRef.current = true
    setRemoveSubmitting(true)
    setRemoveDialogError(null)

    try {
      const res = await activeFetch(`/api/settings/members-audit/members/${encodeURIComponent(removeTargetMember.id)}`, {
        method: 'DELETE',
        headers: {
          'content-type': 'application/json',
          'x-step-up-code': trimmedCode,
        },
        body: JSON.stringify({ stepUpCode: trimmedCode }),
      })

      if (res.status === 403) {
        setRemoveTargetId(null)
        setForcedReadOnly(true)
        return
      }
      if (!res.ok) {
        setRemoveDialogError(copy.removeDialog.requestFailedError)
        return
      }

      const removedId = removeTargetMember.id
      setSnapshot((prev) => ({
        ...prev,
        members: prev.members.filter((m) => m.id !== removedId),
      }))
      setRemoveTargetId(null)
      setRemoveStepUpCode('')
      setMemberActionNotice(copy.members.memberRemovedToast)
    } catch {
      setRemoveDialogError(copy.removeDialog.requestFailedError)
    } finally {
      removeInFlightRef.current = false
      setRemoveSubmitting(false)
    }
  }

  const updateKybField = (field: keyof KybDraftInput, value: string) => {
    setKybDraft((prev) => ({ ...prev, [field]: value }))
    setKybSubmitError(null)
    if (kybFieldErrors[field]) {
      setKybFieldErrors((prev) => {
        const next = { ...prev }
        delete next[field]
        return next
      })
    }
  }

  const handleKybNextStep = () => {
    if (kybStep === 1) {
      const check = validateKybStep(1, kybDraft)
      if (!check.ok) {
        setKybFieldErrors(check.errors)
        return
      }
      setKybFieldErrors({})
      setKybStep(2)
      return
    }
    if (kybStep === 2) {
      const check = validateKybStep(2, kybDraft)
      if (!check.ok) {
        setKybFieldErrors(check.errors)
        return
      }
      setKybFieldErrors({})
      setKybStep(3)
    }
  }

  const handleKybSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (kybInFlightRef.current) return
    if (permissions.isReadOnly) return

    const fullCheck = validateFullKybDraft(kybDraft)
    if (!fullCheck.ok) {
      setKybFieldErrors(fullCheck.errors)
      if (fullCheck.firstInvalidStep && fullCheck.firstInvalidStep !== kybStep) {
        setKybStep(fullCheck.firstInvalidStep)
      }
      return
    }

    if (!activeFetch) return
    kybInFlightRef.current = true
    setKybSubmitting(true)
    setKybFieldErrors({})
    setKybSubmitError(null)

    const isResubmission = snapshot.kyb.status === 'rejected'

    try {
      const res = await activeFetch('/api/settings/members-audit/kyb', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          entityName: kybDraft.entityName.trim(),
          registrationNumber: kybDraft.registrationNumber.trim(),
          documentNumber: kybDraft.documentNumber.trim(),
          contactName: kybDraft.contactName.trim(),
          contactEmail: kybDraft.contactEmail.trim(),
          isResubmission,
        }),
      })

      if (res.status === 403) {
        setForcedReadOnly(true)
        return
      }
      if (!res.ok) {
        setKybSubmitError(copy.kyb.submitFailedError)
        return
      }

      const payload = (await res.json()) as { kyb?: unknown }
      const nextKyb = normalizeKybRecord(
        payload?.kyb ?? {
          status: 'pending_review',
          ...kybDraft,
          submissionReceiptRef: 'VER-QUEUED01',
        },
      )
      const normalizedPending: NormalizedKybRecord = {
        ...nextKyb,
        status: 'pending_review',
        submissionReceiptRef: nextKyb.submissionReceiptRef ?? 'VER-QUEUED01',
        rejectionReason: null,
      }
      setSnapshot((prev) => ({
        ...prev,
        kyb: normalizedPending,
      }))
    } catch {
      setKybSubmitError(copy.kyb.submitFailedError)
    } finally {
      kybInFlightRef.current = false
      setKybSubmitting(false)
    }
  }

  /** Asked again at preview time, so actions taken on this page since it loaded are counted */
  const readExportCount = async (): Promise<number | undefined> => {
    if (!snapshot.exportCounts || !activeFetch) return undefined
    try {
      const res = await activeFetch('/api/settings/members-audit')
      return res.ok ? normalizeMembersAuditSnapshot(await res.json()).exportCounts?.[exportRange] : undefined
    } catch {
      return undefined
    }
  }

  const handlePreviewAuditExport = async () => {
    if (permissions.isReadOnly) return
    const counted = (await readExportCount()) ?? snapshot.exportCounts?.[exportRange]
    const previewResult = filterAndPaginateAuditLogs(
      snapshot.auditEvents,
      {
        timeRange: exportRange,
        actionType: 'all',
        actorQuery: '',
        page: 1,
        pageSize: 1,
      },
      referenceNowMs,
    )
    setExportPreviewCount(counted ?? previewResult.totalMatched)
    setExportPhase('preview_ready')
    setExportError(null)
    setExportReceipt(null)
  }

  const handleOpenExportStepUp = () => {
    if (permissions.isReadOnly) return
    if (exportPreviewCount === null || exportPreviewCount <= 0) return
    setExportStepUpCode('')
    setExportStepUpError(null)
    setExportPhase('step_up_verify')
  }

  const handleConfirmAuditExport = async () => {
    if (exportInFlightRef.current) return
    if (permissions.isReadOnly) return
    if (exportPreviewCount === null || exportPreviewCount <= 0) return

    const trimmedCode = exportStepUpCode.trim()
    if (!isValidStepUpCode(trimmedCode)) {
      setExportStepUpError(copy.audit.exportDialog.invalidCodeError)
      return
    }

    if (!activeFetch) return
    exportInFlightRef.current = true
    setExportSubmitting(true)
    setExportStepUpError(null)
    setExportError(null)
    setExportPhase('generating')

    try {
      const res = await activeFetch('/api/settings/members-audit/audit-exports', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-step-up-code': trimmedCode,
        },
        body: JSON.stringify({
          timeRange: exportRange,
          expectedCount: exportPreviewCount,
          stepUpCode: trimmedCode,
        }),
      })

      if (res.status === 403) {
        setForcedReadOnly(true)
        setExportPhase('select_range')
        return
      }
      if (!res.ok) {
        setExportPhase('preview_ready')
        setExportError(copy.audit.exportFlow.exportFailedError)
        return
      }

      const payload: unknown = await res.json()
      const receipt = normalizeAuditExportReceipt(payload, exportRange, exportPreviewCount)
      setExportReceipt(receipt)
      setExportPhase('completed')
    } catch {
      setExportPhase('preview_ready')
      setExportError(copy.audit.exportFlow.exportFailedError)
    } finally {
      exportInFlightRef.current = false
      setExportSubmitting(false)
    }
  }

  const showKybWizard =
    !permissions.isReadOnly &&
    serviceState === 'ready' &&
    snapshot.kybSubmissionAvailable &&
    (snapshot.kyb.status === 'unsubmitted' || snapshot.kyb.status === 'rejected')

  const inviteEmailId = `${uid}-invite-email`
  const inviteRoleId = `${uid}-invite-role`
  const inviteErrId = `${uid}-invite-err`
  const entityNameId = `${uid}-kyb-entity`
  const regNumId = `${uid}-kyb-reg`
  const docNumId = `${uid}-kyb-doc`
  const contactNameId = `${uid}-kyb-cname`
  const contactEmailId = `${uid}-kyb-cemail`
  const filterRangeId = `${uid}-audit-range`
  const filterCategoryId = `${uid}-audit-cat`
  const filterActorId = `${uid}-audit-actor`
  const exportRangeId = `${uid}-export-range`

  return (
    <div data-workbench="members-audit" data-service-state={serviceState} data-viewport-mode={viewportMode} className="w-full min-w-0 space-y-6">
      {/* 工作区与操作者脱敏上下文栏 */}
      <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 text-xs text-ink-muted">
        <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-1 font-mono text-ink">
          {copy.workspaceBadgeLabel}: {snapshot.workspaceContext.workspaceRef}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-1 font-mono text-ink">
          {copy.operatorBadgeLabel}: {snapshot.workspaceContext.operatorRef}
        </span>
      </div>

      {/* 状态横幅：加载中 / 500 加载异常 / 404·501·503 诚实降级 / 403 只读提示 */}
      {serviceState === 'loading' ? (
        <section
          aria-busy="true"
          data-slot="workbench-loading"
          className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <p role="status" className="text-sm font-medium text-ink-muted">
            {copy.banners.loadingTitle}
          </p>
          <SkeletonLine className="h-6 w-56 max-w-full motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.banners.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        </section>
      ) : null}

      {serviceState === 'error' ? (
        <section
          role="alert"
          data-slot="snapshot-error-banner"
          className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-5 text-ink"
        >
          <div className="space-y-1">
            <h2 className="type-h2 text-danger">{copy.banners.loadErrorTitle}</h2>
            <p className="type-body text-ink-muted">{copy.banners.loadErrorBody}</p>
          </div>
          <Button type="button" variant="default" data-action="retry-load-snapshot" onClick={() => void loadSnapshot()} className="ui-press-primary min-h-11">
            {copy.banners.retryLoadButton}
          </Button>
        </section>
      ) : null}

      {serviceState === 'degraded' ? (
        <section
          role="status"
          data-slot="service-degraded-notice"
          className="space-y-1.5 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-5 text-ink"
        >
          <h2 className="type-h2 text-warn">{copy.banners.degradedTitle}</h2>
          <p className="type-body text-ink-muted">{copy.banners.degradedBody}</p>
        </section>
      ) : null}

      {serviceState === 'ready' && permissions.isReadOnly ? (
        <section
          role="status"
          data-slot="readonly-permission-notice"
          className="space-y-1.5 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-5 text-ink"
        >
          <h2 className="type-h2 text-info">{copy.banners.readOnlyTitle}</h2>
          <p className="type-body text-ink-muted">{copy.banners.readOnlyBody}</p>
        </section>
      ) : null}

      {/* 模块 1：工作区成员与权限管理 */}
      {serviceState !== 'loading' && serviceState !== 'error' ? (
        <section className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink">{copy.members.sectionTitle}</h2>
            <p className="type-body text-ink-muted">{copy.members.sectionDescription}</p>
          </div>

          {memberActionNotice ? (
            <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm text-ok">
              {memberActionNotice}
            </p>
          ) : null}
          {memberActionError ? (
            <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
              {memberActionError}
            </p>
          ) : null}

          {snapshot.members.length === 0 ? (
            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-6 text-center text-sm text-ink-muted">
              {copy.members.emptyTitle}
            </div>
          ) : (
            <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
              {snapshot.members.map((member) => {
                const roleLock = isRoleSelectLocked({
                  actorRole: snapshot.actorRole,
                  forcedReadOnly,
                  target: member,
                  activeOwnerCount,
                })
                const removalGuard = evaluateMemberRemovalGuard({
                  actorRole: snapshot.actorRole,
                  forcedReadOnly,
                  target: member,
                  activeOwnerCount,
                })
                const currentRoleVal = roleDrafts[member.id] ?? member.role
                const baseRoleOptions: readonly MemberRole[] =
                  snapshot.actorRole === 'owner' || member.role === 'owner' ? CANONICAL_MEMBER_ROLES : CANONICAL_INVITABLE_ROLES
                const roleOptions: readonly MemberRole[] = baseRoleOptions.includes(currentRoleVal) ? baseRoleOptions : [...baseRoleOptions, currentRoleVal]

                const disabledRemovalText =
                  removalGuard.reason === 'CANNOT_REMOVE_SELF'
                    ? copy.members.cannotRemoveSelfReason
                    : removalGuard.reason === 'LAST_OWNER_PROTECTED'
                      ? copy.members.lastOwnerProtectedReason
                      : removalGuard.reason === 'ADMIN_CANNOT_REMOVE_OWNER'
                        ? copy.members.adminCannotMutateOwnerReason
                        : null

                return (
                  <li key={member.id} data-member-row={member.shortRef} className="min-w-0 space-y-3 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm text-ink [overflow-wrap:anywhere]">{member.name}</span>
                          {member.isCurrentUser ? (
                            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-brand/25 bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">
                              {copy.members.currentUserBadge}
                            </span>
                          ) : null}
                          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 text-xs text-ink-muted">
                            {copy.memberStatuses[member.status]}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                          <span data-slot="member-masked-email" className="font-mono [overflow-wrap:anywhere]">
                            {member.maskedEmail}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{member.shortRef}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {copy.members.colLastActive}:{' '}
                            <ReaderTime
                              value={formatUtcDisplay(
                                member.lastActiveAtIso,
                                member.lastActiveHidden ? copy.members.lastActiveHidden : copy.members.neverActive,
                              )}
                            />
                          </span>
                        </div>
                      </div>

                      {permissions.isReadOnly ? (
                        <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-3 py-1 text-xs font-medium text-ink">
                          {copy.roles[member.role]}
                        </span>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            data-member-role-select={member.shortRef}
                            aria-label={`${copy.members.roleSelectAria}: ${member.name}`}
                            value={currentRoleVal}
                            disabled={roleLock.locked || roleUpdatingId === member.id}
                            onChange={(event) => void handleMemberRoleChange(member.id, event.target.value)}
                            className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:opacity-50"
                          >
                            {roleOptions.map((roleOpt) => (
                              <option key={roleOpt} value={roleOpt}>
                                {copy.roles[roleOpt]}
                              </option>
                            ))}
                          </select>

                          <Button
                            type="button"
                            variant="outline"
                            data-action="open-remove-member"
                            data-member-ref={member.shortRef}
                            disabled={!removalGuard.allowed}
                            onClick={() => handleOpenRemoveDialog(member.id)}
                            className="ui-press-outline min-h-11"
                          >
                            {copy.members.removeButton}
                          </Button>
                        </div>
                      )}
                    </div>

                    {!permissions.isReadOnly && disabledRemovalText ? (
                      <p data-slot="remove-disabled-reason" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                        {disabledRemovalText}
                      </p>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}

          {/* 邀请新成员表单 */}
          {!permissions.isReadOnly && serviceState === 'ready' ? (
            <form onSubmit={(event) => void handleInviteSubmit(event)} noValidate className="space-y-3 border-t border-line pt-4">
              <h3 className="text-sm font-semibold text-ink">{copy.members.inviteTitle}</h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
                <div className="min-w-0 space-y-1">
                  <label htmlFor={inviteEmailId} className="block text-xs font-medium text-ink-muted">
                    {copy.members.inviteEmailLabel}
                  </label>
                  <input
                    id={inviteEmailId}
                    name="inviteEmail"
                    type="email"
                    autoComplete="email"
                    disabled={inviteSubmitting}
                    value={inviteEmail}
                    placeholder={copy.members.inviteEmailPlaceholder}
                    aria-invalid={inviteEmailInvalid ? 'true' : 'false'}
                    aria-describedby={inviteError ? inviteErrId : undefined}
                    onChange={(event) => {
                      setInviteEmail(event.target.value)
                      if (inviteEmailInvalid) setInviteEmailInvalid(false)
                      if (inviteError) setInviteError(null)
                    }}
                    className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  />
                </div>

                <div className="min-w-0 space-y-1">
                  <label htmlFor={inviteRoleId} className="block text-xs font-medium text-ink-muted">
                    {copy.members.inviteRoleLabel}
                  </label>
                  <select
                    id={inviteRoleId}
                    name="inviteRole"
                    disabled={inviteSubmitting}
                    value={inviteRole}
                    onChange={(event) => setInviteRole(event.target.value as MemberRole)}
                    className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {assignableInviteRoles.map((roleOpt) => (
                      <option key={roleOpt} value={roleOpt}>
                        {copy.roles[roleOpt]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-end">
                  <Button
                    type="submit"
                    variant="default"
                    data-action="submit-invite"
                    disabled={inviteSubmitting}
                    aria-busy={inviteSubmitting ? 'true' : undefined}
                    className="ui-press-primary min-h-11 w-full md:w-auto"
                  >
                    {inviteSubmitting ? copy.members.inviteSubmittingButton : copy.members.inviteSubmitButton}
                  </Button>
                </div>
              </div>

              {inviteError ? (
                <p
                  id={inviteErrId}
                  role="alert"
                  data-slot="invite-error"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
                >
                  {inviteError}
                </p>
              ) : null}

              {inviteNotice ? (
                <p
                  role="status"
                  className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm text-ok [overflow-wrap:anywhere]"
                >
                  {inviteNotice}
                </p>
              ) : null}
            </form>
          ) : null}
        </section>
      ) : null}

      {/* 模块 2：企业主体资质验证（分步提交与驳回重提） */}
      {serviceState !== 'loading' && serviceState !== 'error' ? (
        <section className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h2 text-ink">{copy.kyb.sectionTitle}</h2>
              <p className="type-body text-ink-muted">{copy.kyb.sectionDescription}</p>
            </div>
            {snapshot.kybVisible ? (
              <span
                data-slot="kyb-status-badge"
                data-kyb-status={snapshot.kyb.status}
                className={`inline-flex items-center rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-semibold ${KYB_BADGE_STYLE[snapshot.kyb.status]}`}
              >
                {copy.kyb.statuses[snapshot.kyb.status]}
              </span>
            ) : null}
          </div>

          {snapshot.kyb.status === 'rejected' && snapshot.kyb.rejectionReason ? (
            <div
              role="status"
              data-slot="kyb-rejection-reason"
              className="space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
            >
              <p className="font-semibold">{copy.kyb.rejectionTitle}</p>
              <p className="[overflow-wrap:anywhere]">{snapshot.kyb.rejectionReason}</p>
            </div>
          ) : null}

          {snapshot.kyb.status === 'pending_review' ? (
            <div
              role="status"
              data-slot="kyb-submission-receipt"
              className="space-y-2 rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-4 py-3.5 text-sm text-ink"
            >
              <p className="font-semibold text-info">{copy.kyb.receiptTitle}</p>
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                {snapshot.kyb.submissionReceiptRef ? (
                  <span className="font-mono">
                    {copy.kyb.receiptLabel}: {snapshot.kyb.submissionReceiptRef}
                  </span>
                ) : null}
                {snapshot.kyb.entityName ? <span>{snapshot.kyb.entityName}</span> : null}
                {snapshot.kyb.maskedContactEmail !== '—' ? <span className="font-mono">{snapshot.kyb.maskedContactEmail}</span> : null}
              </div>
            </div>
          ) : null}

          {snapshot.kyb.status === 'approved' ? (
            <div role="status" className="space-y-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3.5 text-sm text-ink">
              <p className="font-semibold text-ok">{copy.kyb.approvedNotice}</p>
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                {snapshot.kyb.entityName ? <span>{snapshot.kyb.entityName}</span> : null}
                {snapshot.kyb.registrationNumber ? <span className="font-mono">{snapshot.kyb.registrationNumber}</span> : null}
                {snapshot.kyb.submissionReceiptRef ? (
                  <span className="font-mono">
                    {copy.kyb.receiptLabel}: {snapshot.kyb.submissionReceiptRef}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          {!snapshot.kybSubmissionAvailable ? (
            <a href="/settings/verification" data-slot="kyb-page-link" className="inline-flex min-h-11 items-center text-sm font-medium text-ink underline">
              {copy.kyb.openPage}
            </a>
          ) : null}

          {showKybWizard ? (
            <form
              data-slot="kyb-step-form"
              data-kyb-step={String(kybStep)}
              onSubmit={(event) => void handleKybSubmit(event)}
              noValidate
              className="space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
            >
              <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {([1, 2, 3] as const).map((stepNum) => {
                  const label = stepNum === 1 ? copy.kyb.steps.step1 : stepNum === 2 ? copy.kyb.steps.step2 : copy.kyb.steps.step3
                  const active = kybStep === stepNum
                  return (
                    <li
                      key={stepNum}
                      aria-current={active ? 'step' : undefined}
                      className={`rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                        active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted'
                      }`}
                    >
                      {label}
                    </li>
                  )
                })}
              </ol>

              {kybStep === 1 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <label htmlFor={entityNameId} className="block text-sm font-medium text-ink">
                      {copy.kyb.fields.entityNameLabel}
                    </label>
                    <input
                      id={entityNameId}
                      name="entityName"
                      type="text"
                      disabled={kybSubmitting}
                      value={kybDraft.entityName}
                      placeholder={copy.kyb.fields.entityNamePlaceholder}
                      aria-invalid={kybFieldErrors.entityName ? 'true' : 'false'}
                      onChange={(event) => updateKybField('entityName', event.target.value)}
                      className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                    />
                    {kybFieldErrors.entityName ? <p className="text-xs text-danger">{copy.kyb.validation.entityName}</p> : null}
                  </div>

                  <div className="min-w-0 space-y-1.5">
                    <label htmlFor={regNumId} className="block text-sm font-medium text-ink">
                      {copy.kyb.fields.registrationNumberLabel}
                    </label>
                    <input
                      id={regNumId}
                      name="registrationNumber"
                      type="text"
                      disabled={kybSubmitting}
                      value={kybDraft.registrationNumber}
                      placeholder={copy.kyb.fields.registrationNumberPlaceholder}
                      aria-invalid={kybFieldErrors.registrationNumber ? 'true' : 'false'}
                      onChange={(event) => updateKybField('registrationNumber', event.target.value)}
                      className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                    />
                    {kybFieldErrors.registrationNumber ? <p className="text-xs text-danger">{copy.kyb.validation.registrationNumber}</p> : null}
                  </div>
                </div>
              ) : null}

              {kybStep === 2 ? (
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={docNumId} className="block text-sm font-medium text-ink">
                    {copy.kyb.fields.documentNumberLabel}
                  </label>
                  <input
                    id={docNumId}
                    name="documentNumber"
                    type="text"
                    disabled={kybSubmitting}
                    value={kybDraft.documentNumber}
                    placeholder={copy.kyb.fields.documentNumberPlaceholder}
                    aria-invalid={kybFieldErrors.documentNumber ? 'true' : 'false'}
                    onChange={(event) => updateKybField('documentNumber', event.target.value)}
                    className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  />
                  {kybFieldErrors.documentNumber ? <p className="text-xs text-danger">{copy.kyb.validation.documentNumber}</p> : null}
                </div>
              ) : null}

              {kybStep === 3 ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="min-w-0 space-y-1.5">
                      <label htmlFor={contactNameId} className="block text-sm font-medium text-ink">
                        {copy.kyb.fields.contactNameLabel}
                      </label>
                      <input
                        id={contactNameId}
                        name="contactName"
                        type="text"
                        disabled={kybSubmitting}
                        value={kybDraft.contactName}
                        placeholder={copy.kyb.fields.contactNamePlaceholder}
                        aria-invalid={kybFieldErrors.contactName ? 'true' : 'false'}
                        onChange={(event) => updateKybField('contactName', event.target.value)}
                        className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                      />
                      {kybFieldErrors.contactName ? <p className="text-xs text-danger">{copy.kyb.validation.contactName}</p> : null}
                    </div>

                    <div className="min-w-0 space-y-1.5">
                      <label htmlFor={contactEmailId} className="block text-sm font-medium text-ink">
                        {copy.kyb.fields.contactEmailLabel}
                      </label>
                      <input
                        id={contactEmailId}
                        name="contactEmail"
                        type="email"
                        disabled={kybSubmitting}
                        value={kybDraft.contactEmail}
                        placeholder={copy.kyb.fields.contactEmailPlaceholder}
                        aria-invalid={kybFieldErrors.contactEmail ? 'true' : 'false'}
                        onChange={(event) => updateKybField('contactEmail', event.target.value)}
                        className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                      />
                      {kybFieldErrors.contactEmail ? <p className="text-xs text-danger">{copy.kyb.validation.contactEmail}</p> : null}
                    </div>
                  </div>

                  <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 text-xs text-ink-muted">
                    <p className="font-semibold text-ink">{copy.kyb.reviewSummaryTitle}</p>
                    <p className="mt-1 [overflow-wrap:anywhere]">
                      {kybDraft.entityName} · {kybDraft.registrationNumber} · {kybDraft.documentNumber}
                    </p>
                  </div>
                </div>
              ) : null}

              {kybSubmitError ? (
                <p
                  role="alert"
                  data-slot="kyb-error"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
                >
                  {kybSubmitError}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                <div>
                  {kybStep > 1 ? (
                    <Button
                      type="button"
                      variant="outline"
                      data-action="kyb-prev-step"
                      disabled={kybSubmitting}
                      onClick={() => setKybStep(kybStep === 3 ? 2 : 1)}
                      className="ui-press-outline min-h-11"
                    >
                      {copy.kyb.prevStepButton}
                    </Button>
                  ) : null}
                </div>
                <div>
                  {kybStep < 3 ? (
                    <Button type="button" variant="default" data-action="kyb-next-step" onClick={handleKybNextStep} className="ui-press-primary min-h-11">
                      {copy.kyb.nextStepButton}
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      variant="default"
                      data-action="submit-kyb"
                      disabled={kybSubmitting}
                      aria-busy={kybSubmitting ? 'true' : undefined}
                      className="ui-press-primary min-h-11"
                    >
                      {kybSubmitting ? copy.kyb.submittingButton : snapshot.kyb.status === 'rejected' ? copy.kyb.resubmitButton : copy.kyb.submitButton}
                    </Button>
                  )}
                </div>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      {/* 模块 3：合规审计日志筛选分页与受控四步导出 */}
      {serviceState !== 'loading' && serviceState !== 'error' ? (
        <section className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink">{copy.audit.sectionTitle}</h2>
            <p className="type-body text-ink-muted">{copy.audit.sectionDescription}</p>
          </div>

          {/* 审计筛选器 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto]">
            <div className="min-w-0 space-y-1">
              <label htmlFor={filterRangeId} className="block text-xs font-medium text-ink-muted">
                {copy.audit.filters.timeRangeLabel}
              </label>
              <select
                id={filterRangeId}
                name="auditTimeRange"
                value={auditTimeRange}
                onChange={(event) => {
                  setAuditTimeRange(event.target.value as AuditTimeRange)
                  setAuditPage(1)
                }}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                {AUDIT_TIME_RANGES.map((rangeKey) => (
                  <option key={rangeKey} value={rangeKey}>
                    {copy.audit.timeRanges[rangeKey]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={filterCategoryId} className="block text-xs font-medium text-ink-muted">
                {copy.audit.filters.actionTypeLabel}
              </label>
              <select
                id={filterCategoryId}
                name="auditActionType"
                value={auditActionType}
                onChange={(event) => {
                  setAuditActionType(event.target.value as AuditActionCategory)
                  setAuditPage(1)
                }}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                {AUDIT_ACTION_CATEGORIES.map((catKey) => (
                  <option key={catKey} value={catKey}>
                    {copy.audit.categories[catKey]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={filterActorId} className="block text-xs font-medium text-ink-muted">
                {copy.audit.filters.actorQueryLabel}
              </label>
              <input
                id={filterActorId}
                name="auditActorQuery"
                type="search"
                value={auditActorQuery}
                placeholder={copy.audit.filters.actorQueryPlaceholder}
                onChange={(event) => {
                  setAuditActorQuery(event.target.value)
                  setAuditPage(1)
                }}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="flex items-end">
              <Button
                type="button"
                variant="outline"
                data-action="reset-audit-filters"
                onClick={() => {
                  setAuditTimeRange('30d')
                  setAuditActionType('all')
                  setAuditActorQuery('')
                  setAuditPage(1)
                }}
                className="ui-press-outline min-h-11 w-full lg:w-auto"
              >
                {copy.audit.filters.resetButton}
              </Button>
            </div>
          </div>

          {/* 390px 卡片化列表 & 1440px 语义化表格 */}
          {paginatedAudit.pageItems.length === 0 ? (
            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-6 text-center text-sm text-ink-muted">
              {copy.audit.table.emptyFiltered}
            </div>
          ) : (
            <>
              {viewportMode !== 'desktop' ? (
                <ul data-slot="audit-mobile-cards" className={viewportMode === 'mobile' ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 gap-3 md:hidden'}>
                  {paginatedAudit.pageItems.map((entry) => (
                    <li
                      key={entry.id}
                      data-audit-card={entry.shortRef}
                      className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${AUDIT_CATEGORY_STYLE[entry.category]}`}
                        >
                          {copy.audit.categories[entry.category]}
                        </span>
                        <span className="font-mono text-xs text-ink-muted">{entry.shortRef}</span>
                      </div>
                      <p className="font-medium text-sm text-ink [overflow-wrap:anywhere]">{entry.actionLabel}</p>
                      <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{entry.targetSummary}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-xs text-ink-muted">
                        <span className="[overflow-wrap:anywhere]">
                          {entry.actorName} ({entry.maskedActorEmail})
                        </span>
                        <span className="font-mono">
                          <ReaderTime value={formatUtcDisplay(entry.occurredAtIso, '—')} />
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}

              {viewportMode !== 'mobile' ? (
                <div
                  className={
                    viewportMode === 'desktop'
                      ? 'w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line bg-canvas'
                      : 'hidden w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line bg-canvas md:block'
                  }
                >
                  <table data-slot="audit-desktop-table" className="w-full min-w-0 border-collapse text-left">
                    <caption className="sr-only">{copy.audit.table.caption}</caption>
                    <thead className="border-b border-line bg-surface-muted">
                      <tr>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                          {copy.audit.table.colActor}
                        </th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                          {copy.audit.table.colCategory}
                        </th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                          {copy.audit.table.colAction}
                        </th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                          {copy.audit.table.colTime}
                        </th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                          {copy.audit.table.colRef}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {paginatedAudit.pageItems.map((entry) => (
                        <tr key={entry.id} data-audit-row={entry.shortRef} className="hover:bg-surface-hover">
                          <th scope="row" className="px-4 py-3.5 align-top font-normal">
                            <div className="font-medium text-sm text-ink [overflow-wrap:anywhere]">{entry.actorName}</div>
                            <div className="font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{entry.maskedActorEmail}</div>
                          </th>
                          <td className="px-4 py-3.5 align-top">
                            <span
                              className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${AUDIT_CATEGORY_STYLE[entry.category]}`}
                            >
                              {copy.audit.categories[entry.category]}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 align-top">
                            <div className="text-sm text-ink [overflow-wrap:anywhere]">{entry.actionLabel}</div>
                            <div className="text-xs text-ink-muted [overflow-wrap:anywhere]">{entry.targetSummary}</div>
                          </td>
                          <td className="px-4 py-3.5 align-top font-mono text-xs text-ink">
                            <ReaderTime value={formatUtcDisplay(entry.occurredAtIso, '—')} />
                          </td>
                          <td className="px-4 py-3.5 align-top font-mono text-xs text-ink-muted">{entry.shortRef}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          )}

          {/* 分页栏 */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
            <div data-slot="audit-pagination-summary" className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
              <span>
                {copy.audit.pagination.totalRecordsPrefix} {paginatedAudit.totalMatched}
              </span>
              <span>
                {copy.audit.pagination.pageSummaryPrefix} {paginatedAudit.currentPage} / {paginatedAudit.totalPages}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                data-action="audit-prev-page"
                disabled={paginatedAudit.currentPage <= 1}
                onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                className="ui-press-outline min-h-11"
              >
                {copy.audit.pagination.prevButton}
              </Button>
              <Button
                type="button"
                variant="outline"
                data-action="audit-next-page"
                disabled={paginatedAudit.currentPage >= paginatedAudit.totalPages}
                onClick={() => setAuditPage((p) => Math.min(paginatedAudit.totalPages, p + 1))}
                className="ui-press-outline min-h-11"
              >
                {copy.audit.pagination.nextButton}
              </Button>
            </div>
          </div>

          {/* 受控四步导出面板 */}
          {!permissions.isReadOnly && serviceState === 'ready' ? (
            <div
              data-slot="audit-export-panel"
              data-export-phase={exportPhase}
              className="space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
            >
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-ink">{copy.audit.exportFlow.panelTitle}</h3>
                <p className="text-xs text-ink-muted">{copy.audit.exportFlow.panelSubtitle}</p>
              </div>

              <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { key: 'step1', label: copy.audit.exportFlow.step1Label, active: exportPhase === 'select_range' },
                  { key: 'step2', label: copy.audit.exportFlow.step2Label, active: exportPhase === 'preview_ready' },
                  { key: 'step3', label: copy.audit.exportFlow.step3Label, active: exportPhase === 'step_up_verify' },
                  { key: 'step4', label: copy.audit.exportFlow.step4Label, active: exportPhase === 'generating' || exportPhase === 'completed' },
                ].map((step) => (
                  <li
                    key={step.key}
                    className={`rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                      step.active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted'
                    }`}
                  >
                    {step.label}
                  </li>
                ))}
              </ol>

              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <label htmlFor={exportRangeId} className="block text-xs font-medium text-ink-muted">
                    {copy.audit.exportFlow.rangeSelectLabel}
                  </label>
                  <select
                    id={exportRangeId}
                    name="exportTimeRange"
                    disabled={exportPhase === 'generating'}
                    value={exportRange}
                    onChange={(event) => {
                      setExportRange(event.target.value as AuditTimeRange)
                      setExportPhase('select_range')
                      setExportPreviewCount(null)
                      setExportError(null)
                      setExportReceipt(null)
                    }}
                    className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {AUDIT_TIME_RANGES.map((rangeKey) => (
                      <option key={rangeKey} value={rangeKey}>
                        {copy.audit.timeRanges[rangeKey]}
                      </option>
                    ))}
                  </select>
                </div>

                {!snapshot.stepUpRequired ? (
                  <a href="/settings/two-factor" data-slot="export-needs-two-factor" className="inline-flex min-h-11 items-center text-sm text-ink underline">
                    {copy.audit.exportFlow.needsTwoFactor}
                  </a>
                ) : null}

                <Button
                  type="button"
                  variant="outline"
                  data-action="preview-audit-export"
                  disabled={exportPhase === 'generating' || !snapshot.stepUpRequired}
                  onClick={() => void handlePreviewAuditExport()}
                  className="ui-press-outline min-h-11"
                >
                  {copy.audit.exportFlow.previewButton}
                </Button>
              </div>

              {exportPreviewCount !== null && exportPhase !== 'select_range' ? (
                <div data-slot="export-preview-summary" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                  <p className="text-sm font-medium text-ink">
                    {copy.audit.exportFlow.previewCountLabel} <span className="font-mono font-semibold">{exportPreviewCount}</span>
                  </p>

                  {exportPreviewCount === 0 ? (
                    <p
                      role="status"
                      data-slot="export-zero-blocked"
                      className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn"
                    >
                      {copy.audit.exportFlow.zeroBlockedNotice}
                    </p>
                  ) : null}

                  {exportPhase === 'preview_ready' ? (
                    <Button
                      type="button"
                      variant="default"
                      data-action="open-export-stepup"
                      disabled={exportPreviewCount <= 0}
                      onClick={handleOpenExportStepUp}
                      className="ui-press-primary min-h-11"
                    >
                      {copy.audit.exportFlow.openStepUpButton}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {exportPhase === 'generating' ? (
                <div
                  role="status"
                  aria-busy="true"
                  data-slot="export-generating-status"
                  className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-4 py-3 text-sm font-medium text-info"
                >
                  {copy.audit.exportFlow.generatingNotice}
                </div>
              ) : null}

              {exportPhase === 'completed' && exportReceipt ? (
                <div
                  role="status"
                  data-slot="export-download-receipt"
                  className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 text-sm text-ink"
                >
                  <p className="font-semibold text-ok">{copy.audit.exportFlow.receiptTitle}</p>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
                    <span className="font-mono">
                      {copy.audit.exportFlow.receiptOrderLabel}: {exportReceipt.receiptRef}
                    </span>
                    <span>
                      {copy.audit.exportFlow.receiptCountLabel}: {exportReceipt.recordCount}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button asChild variant="default" className="ui-press-primary min-h-11">
                      <a href={exportReceipt.downloadUrl} download="audit-log.csv" data-action="download-audit-export" className="min-h-11">
                        {copy.audit.exportFlow.downloadButton}
                      </a>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      data-action="reset-audit-export"
                      onClick={() => {
                        setExportPhase('select_range')
                        setExportPreviewCount(null)
                        setExportReceipt(null)
                      }}
                      className="ui-press-outline min-h-11"
                    >
                      {copy.audit.exportFlow.resetExportButton}
                    </Button>
                  </div>
                </div>
              ) : null}

              {exportError ? (
                <p
                  role="alert"
                  data-slot="export-error"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
                >
                  {exportError}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 原生 <dialog> 模态二次验证框 */}
      <RemoveMemberStepUpDialog
        codeRequired={snapshot.stepUpRequired}
        open={removeTargetMember !== null}
        targetMember={removeTargetMember}
        copy={copy.removeDialog}
        code={removeStepUpCode}
        onCodeChange={(val) => {
          setRemoveStepUpCode(val)
          if (removeDialogError) setRemoveDialogError(null)
        }}
        errorMessage={removeDialogError}
        submitting={removeSubmitting}
        onClose={() => {
          if (!removeSubmitting) {
            setRemoveTargetId(null)
            setRemoveDialogError(null)
          }
        }}
        onConfirm={() => void handleConfirmRemoveMember()}
      />

      <AuditExportStepUpDialog
        open={exportPhase === 'step_up_verify'}
        copy={copy.audit.exportDialog}
        code={exportStepUpCode}
        onCodeChange={(val) => {
          setExportStepUpCode(val)
          if (exportStepUpError) setExportStepUpError(null)
        }}
        errorMessage={exportStepUpError}
        submitting={exportSubmitting}
        onClose={() => {
          if (!exportSubmitting) {
            setExportPhase('preview_ready')
            setExportStepUpError(null)
          }
        }}
        onConfirm={() => void handleConfirmAuditExport()}
      />
    </div>
  )
}
