'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine, SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { MemberOffboardConfirmDialog } from './member-offboard-confirm-dialog'
import {
  buildOffboardSubmissionPayload,
  canActorOffboardMembers,
  filterEligibleAssignees,
  filterOffboardDirectoryMembers,
  formatDeadlineDisplay,
  MEMBER_OFFBOARD_ENDPOINTS,
  type NormalizedOffboardMember,
  type NormalizedOffboardReceipt,
  type NormalizedOffboardWorkspaceSnapshot,
  type NormalizedOpenWorkItem,
  normalizeOffboardReceipt,
  normalizeOffboardWorkspaceSnapshot,
  normalizeOpenWorkSnapshot,
  type OffboardMemberRole,
  type OffboardMemberStatus,
  type OffboardWorkflowState,
  type OffboardWorkspaceSnapshotInput,
  type OpenWorkSnapshotInput,
} from './member-offboard-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface MemberOffboardWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: OffboardWorkspaceSnapshotInput | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowMs?: number
  /** False for an account without two-factor: there is no code it could enter */
  readonly stepUpRequired?: boolean
  /** The member picked on the members page; the flow opens on them */
  readonly initialMemberId?: string
}

function formatTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

async function safeReadJsonObject(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await res.json()
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return data as Record<string, unknown>
    }
    if (Array.isArray(data)) {
      return { items: data }
    }
  } catch {
    return null
  }
  return null
}

function extractWorkspaceSnapshot(payload: Record<string, unknown> | null): OffboardWorkspaceSnapshotInput {
  if (!payload) return {}
  if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    return payload.data as OffboardWorkspaceSnapshotInput
  }
  if (Array.isArray(payload.items) && !Array.isArray(payload.members)) {
    return { members: payload.items as OffboardWorkspaceSnapshotInput['members'] }
  }
  return payload as OffboardWorkspaceSnapshotInput
}

function extractOpenWorkSnapshot(payload: Record<string, unknown> | null): OpenWorkSnapshotInput {
  if (!payload) return {}
  if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    return payload.data as OpenWorkSnapshotInput
  }
  if (Array.isArray(payload.openWork) && !Array.isArray(payload.items)) {
    return {
      expectedVersion: typeof payload.expectedVersion === 'number' ? payload.expectedVersion : null,
      items: payload.openWork as OpenWorkSnapshotInput['items'],
    }
  }
  return payload as OpenWorkSnapshotInput
}

function roleBadgeClass(role: OffboardMemberRole): string {
  if (role === 'owner') return 'border-brand/30 bg-brand-soft text-brand'
  if (role === 'admin') return 'border-info/30 bg-info-soft text-info'
  if (role === 'sales' || role === 'member') return 'border-ok/30 bg-ok-soft text-ok'
  return 'border-line bg-surface-muted text-ink-muted'
}

export function MemberOffboardWorkbench({
  initialMemberId,
  locale,
  initialSnapshot,
  autoFetch,
  viewportMode = 'auto',
  nowMs,
  stepUpRequired = true,
}: MemberOffboardWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const searchInputId = `${baseId}-search`
  const handoffHeadingId = `${baseId}-handoff-heading`
  const assigneeSelectId = `${baseId}-assignee`
  const assigneeHintId = `${baseId}-assignee-hint`
  const assigneeErrorId = `${baseId}-assignee-error`

  const assigneeSelectRef = useRef<HTMLSelectElement>(null)
  const retryOffboardTaskRef = useRef<(() => Promise<void>) | null>(null)

  const shouldAutoFetch = autoFetch ?? !initialSnapshot
  const initialNormalized = useMemo<NormalizedOffboardWorkspaceSnapshot | null>(
    () => (initialSnapshot ? normalizeOffboardWorkspaceSnapshot(initialSnapshot) : null),
    [initialSnapshot],
  )

  const [fetchPhase, setFetchPhase] = useState<'loading' | 'ready' | 'error' | 'unconnected'>(
    initialNormalized ? 'ready' : shouldAutoFetch ? 'loading' : 'unconnected',
  )
  const [forbidden403, setForbidden403] = useState(false)
  const [codeRejected, setCodeRejected] = useState(false)
  const [actorRole, setActorRole] = useState<OffboardMemberRole>(() => initialNormalized?.actorRole ?? 'viewer')
  const [workspaceId, setWorkspaceId] = useState<string | null>(() => initialNormalized?.workspaceId ?? null)
  const [members, setMembers] = useState<readonly NormalizedOffboardMember[]>(() => initialNormalized?.members ?? [])

  const [workflowState, setWorkflowState] = useState<OffboardWorkflowState>(() => {
    if (initialNormalized && !initialNormalized.canOffboardMembers) {
      return 'forbidden_deny'
    }
    return 'start'
  })

  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | OffboardMemberStatus>('all')

  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null)
  const [loadingOpenWork, setLoadingOpenWork] = useState(false)
  const [openWorkItems, setOpenWorkItems] = useState<readonly NormalizedOpenWorkItem[]>([])
  const [expectedVersion, setExpectedVersion] = useState<number>(1)

  const [selectedAssigneeShortRef, setSelectedAssigneeShortRef] = useState('')
  const [assigneeInvalid, setAssigneeInvalid] = useState(false)
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false)
  const [submittingOffboard, setSubmittingOffboard] = useState(false)
  const [latestReceipt, setLatestReceipt] = useState<NormalizedOffboardReceipt | null>(null)

  const effectiveNowMs = nowMs ?? Date.now()
  const canOffboard = useMemo(() => canActorOffboardMembers(actorRole, forbidden403), [actorRole, forbidden403])

  const effectiveWorkflowState: OffboardWorkflowState = !canOffboard && fetchPhase === 'ready' ? 'forbidden_deny' : workflowState

  useEffect(() => {
    if (initialSnapshot) {
      const normalized = normalizeOffboardWorkspaceSnapshot(initialSnapshot)
      setActorRole(normalized.actorRole)
      setWorkspaceId(normalized.workspaceId)
      setMembers(normalized.members)
      setForbidden403(false)
      setFetchPhase('ready')
      setWorkflowState(normalized.canOffboardMembers ? 'start' : 'forbidden_deny')
    }
  }, [initialSnapshot])

  const hydrateWorkspace = useCallback((raw: OffboardWorkspaceSnapshotInput) => {
    const normalized = normalizeOffboardWorkspaceSnapshot(raw)
    setActorRole(normalized.actorRole)
    setWorkspaceId(normalized.workspaceId)
    setMembers(normalized.members)
    return normalized
  }, [])

  const fetchMembersDirectory = useCallback(async () => {
    if (typeof fetch !== 'function') {
      setFetchPhase('unconnected')
      return
    }
    setFetchPhase('loading')
    try {
      const res = await fetch(MEMBER_OFFBOARD_ENDPOINTS.members, {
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
        setWorkflowState('forbidden_deny')
        setFetchPhase('ready')
        return
      }
      if (!res.ok) {
        setFetchPhase('error')
        return
      }
      const normalized = hydrateWorkspace(extractWorkspaceSnapshot(payload))
      setForbidden403(false)
      setWorkflowState(normalized.canOffboardMembers ? 'start' : 'forbidden_deny')
      setFetchPhase('ready')
    } catch {
      setFetchPhase('error')
    }
  }, [hydrateWorkspace])

  useEffect(() => {
    if (shouldAutoFetch && !initialNormalized) {
      void fetchMembersDirectory()
    }
  }, [fetchMembersDirectory, initialNormalized, shouldAutoFetch])

  const visibleMembers = useMemo(
    () => filterOffboardDirectoryMembers(members, { statusFilter, query: searchQuery, workspaceId }),
    [members, searchQuery, statusFilter, workspaceId],
  )

  const workspaceScopedMembers = useMemo(() => filterOffboardDirectoryMembers(members, { statusFilter: 'all', query: '', workspaceId }), [members, workspaceId])

  const activeCount = useMemo(() => workspaceScopedMembers.filter((m) => m.status === 'active').length, [workspaceScopedMembers])
  const offboardedCount = useMemo(() => workspaceScopedMembers.filter((m) => m.status === 'offboarded').length, [workspaceScopedMembers])

  const selectedMember = useMemo(() => members.find((m) => m.id === selectedMemberId || m.shortRef === selectedMemberId) ?? null, [members, selectedMemberId])

  const eligibleAssignees = useMemo(
    () =>
      selectedMember
        ? filterEligibleAssignees({
            members,
            departingMemberId: selectedMember.id,
            workspaceId,
          })
        : [],
    [members, selectedMember, workspaceId],
  )

  const selectedAssignee = useMemo(
    () => eligibleAssignees.find((m) => m.shortRef === selectedAssigneeShortRef) ?? null,
    [eligibleAssignees, selectedAssigneeShortRef],
  )

  const fetchOpenWorkForMember = useCallback(
    async (member: NormalizedOffboardMember, options?: { readonly preserveWorkflowState?: OffboardWorkflowState; readonly fallbackVersion?: number }) => {
      if (typeof fetch !== 'function') {
        setWorkflowState('degraded_501')
        return
      }
      setLoadingOpenWork(true)
      retryOffboardTaskRef.current = () => fetchOpenWorkForMember(member, options)
      try {
        const res = await fetch(MEMBER_OFFBOARD_ENDPOINTS.openWork(member.id), {
          method: 'GET',
          headers: { accept: 'application/json' },
        })
        const payload = await safeReadJsonObject(res)
        if (res.status === 403) {
          setForbidden403(true)
          setWorkflowState('forbidden_deny')
          return
        }
        if (res.status === 404 || res.status === 501) {
          setOpenWorkItems([])
          setExpectedVersion(options?.fallbackVersion ?? member.version)
          setWorkflowState('degraded_501')
          return
        }
        if (!res.ok) {
          setWorkflowState('error_500')
          return
        }
        const normalizedWork = normalizeOpenWorkSnapshot(extractOpenWorkSnapshot(payload))
        setOpenWorkItems(normalizedWork.items)
        setExpectedVersion(normalizedWork.expectedVersion ?? options?.fallbackVersion ?? member.version)
        setWorkflowState(options?.preserveWorkflowState ?? 'check_open_work')
      } catch {
        setWorkflowState('error_500')
      } finally {
        setLoadingOpenWork(false)
      }
    },
    [],
  )

  const handleSelectDeparting = useCallback(
    (member: NormalizedOffboardMember) => {
      if (!canOffboard || member.status !== 'active' || member.role === 'owner') return
      setSelectedMemberId(member.id)
      setSelectedAssigneeShortRef('')
      setAssigneeInvalid(false)
      setConfirmDialogOpen(false)
      setLatestReceipt(null)
      setOpenWorkItems([])
      setExpectedVersion(member.version)
      setWorkflowState('check_open_work')
      void fetchOpenWorkForMember(member)
    },
    [canOffboard, fetchOpenWorkForMember],
  )

  const preselectedRef = useRef(false)
  useEffect(() => {
    if (preselectedRef.current || !initialMemberId) return
    const picked = members.find((member) => member.shortRef === initialMemberId)
    if (!picked) return
    preselectedRef.current = true
    handleSelectDeparting(picked)
  }, [handleSelectDeparting, initialMemberId, members])

  const handleViewArchived = useCallback(
    (member: NormalizedOffboardMember) => {
      if (!canOffboard || member.status !== 'offboarded') return
      setSelectedMemberId(member.id)
      setConfirmDialogOpen(false)
      setAssigneeInvalid(false)
      setWorkflowState('already_offboarded_readonly')
    },
    [canOffboard],
  )

  const handleOpenConfirmDialog = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canOffboard || !selectedMember || submittingOffboard || loadingOpenWork) return

    if (!selectedAssignee) {
      setAssigneeInvalid(true)
      assigneeSelectRef.current?.focus()
      return
    }

    setAssigneeInvalid(false)
    setConfirmDialogOpen(true)
  }

  const handleCancelOffboard = useCallback(() => {
    setConfirmDialogOpen(false)
    setAssigneeInvalid(false)
    setWorkflowState('cancelled_kept')
  }, [])

  const executeOffboardSubmission = useCallback(
    async (params: {
      readonly departing: NormalizedOffboardMember
      readonly assignee: NormalizedOffboardMember
      readonly verificationCode: string
      readonly version: number
      readonly workItems: readonly NormalizedOpenWorkItem[]
    }) => {
      if (!canOffboard || typeof fetch !== 'function') return

      retryOffboardTaskRef.current = () => executeOffboardSubmission(params)
      setSubmittingOffboard(true)
      setCodeRejected(false)
      try {
        const bodyPayload = buildOffboardSubmissionPayload({
          assigneeMemberId: params.assignee.id,
          expectedVersion: params.version,
          verificationCode: params.verificationCode,
          openWorkItems: params.workItems,
        })

        const res = await fetch(MEMBER_OFFBOARD_ENDPOINTS.offboard(params.departing.id), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(bodyPayload),
        })
        const payload = await safeReadJsonObject(res)

        if (res.status === 409) {
          setConfirmDialogOpen(false)
          const serverVerRaw = payload?.currentVersion ?? payload?.expectedVersion
          const serverVer = typeof serverVerRaw === 'number' && Number.isInteger(serverVerRaw) && serverVerRaw >= 1 ? serverVerRaw : params.version + 1
          setWorkflowState('stale_conflict')
          await fetchOpenWorkForMember(params.departing, {
            preserveWorkflowState: 'stale_conflict',
            fallbackVersion: serverVer,
          })
          return
        }

        if (res.status === 403) {
          setConfirmDialogOpen(false)
          setForbidden403(true)
          setWorkflowState('forbidden_deny')
          return
        }

        if (res.status === 404 || res.status === 501) {
          setConfirmDialogOpen(false)
          setWorkflowState('degraded_501')
          return
        }

        // The dialog stays open so the code can be entered again
        if (res.status === 401 || res.status === 429) {
          setCodeRejected(true)
          return
        }

        if (!res.ok) {
          setConfirmDialogOpen(false)
          setWorkflowState('error_500')
          return
        }

        const receipt = normalizeOffboardReceipt({
          response: payload,
          departingMember: params.departing,
          assignee: params.assignee,
          originalOpenWorkItems: params.workItems,
          nowIso: new Date(effectiveNowMs).toISOString(),
        })

        const nextVersionRaw = payload?.newVersion
        const nextVersion = typeof nextVersionRaw === 'number' && Number.isInteger(nextVersionRaw) && nextVersionRaw >= 1 ? nextVersionRaw : params.version + 1

        setMembers((prev) =>
          prev.map((m) =>
            m.id === params.departing.id
              ? {
                  ...m,
                  status: 'offboarded',
                  version: nextVersion,
                  openInquiryCount: 0,
                  offboardedAtIso: receipt.offboardedAtIso,
                  handoffAssigneeName: params.assignee.displayName,
                  handoffAssigneeEmail: params.assignee.email,
                  archivedTransferredCount: receipt.transferredItems.length,
                  sessionsRevoked: true,
                }
              : m,
          ),
        )

        setConfirmDialogOpen(false)
        setLatestReceipt(receipt)
        setWorkflowState('completed_receipt')
      } catch {
        setConfirmDialogOpen(false)
        setWorkflowState('error_500')
      } finally {
        setSubmittingOffboard(false)
      }
    },
    [canOffboard, effectiveNowMs, fetchOpenWorkForMember],
  )

  const showDesktopLayout = viewportMode !== 'mobile'
  const showMobileLayout = viewportMode !== 'desktop'
  const responsiveDesktopClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const responsiveMobileClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

  const isHandoffPanelActive =
    selectedMember !== null &&
    (effectiveWorkflowState === 'check_open_work' ||
      effectiveWorkflowState === 'stale_conflict' ||
      effectiveWorkflowState === 'degraded_501' ||
      effectiveWorkflowState === 'error_500')

  if (fetchPhase === 'loading') {
    return (
      <section
        data-workbench-root="member-offboard"
        data-workbench-state="loading"
        data-offboard-state={effectiveWorkflowState}
        data-viewport-mode={viewportMode}
        aria-busy="true"
        aria-label={copy.states.loadingTitle}
        className="min-w-0 space-y-6"
      >
        <p role="status" className="sr-only">
          {copy.states.loadingTitle}
        </p>
        <SkeletonTable rows={4} columns={5} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={4} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
      </section>
    )
  }

  if (fetchPhase === 'error') {
    return (
      <section
        data-workbench-root="member-offboard"
        data-workbench-state="error"
        data-offboard-state="error_500"
        data-viewport-mode={viewportMode}
        className="min-w-0"
      >
        <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
              <h2 className="type-h2 text-ink">{copy.states.errorTitle}</h2>
              <p className="type-body text-ink-muted">{copy.states.errorDescription}</p>
            </div>
          </div>
          <div>
            <Button
              type="button"
              variant="default"
              data-workbench-action="retry-load"
              onClick={() => void fetchMembersDirectory()}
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
      <section
        data-workbench-root="member-offboard"
        data-workbench-state="unconnected"
        data-offboard-state="degraded_501"
        data-viewport-mode={viewportMode}
        className="min-w-0"
      >
        <div
          role="status"
          data-unconnected-card="true"
          className="space-y-4 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-warn-soft px-2.5 py-0.5 type-caption font-medium text-warn">
              {copy.states.unconnectedBadge}
            </span>
            <h2 className="type-h2 text-ink">{copy.states.unconnectedTitle}</h2>
            <p className="type-body text-ink-muted">{copy.states.unconnectedDescription}</p>
          </div>
          <div>
            <Button
              type="button"
              variant="outline"
              data-workbench-action="retry-load"
              onClick={() => void fetchMembersDirectory()}
              className="ui-press-outline min-h-11"
            >
              {copy.states.retryLoad}
            </Button>
          </div>
        </div>
      </section>
    )
  }

  if (effectiveWorkflowState === 'forbidden_deny') {
    return (
      <section
        data-workbench-root="member-offboard"
        data-workbench-state="ready"
        data-offboard-state="forbidden_deny"
        data-viewport-mode={viewportMode}
        className="min-w-0"
      >
        <div
          role="status"
          data-forbidden-deny-card="true"
          className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-danger/30 bg-danger-soft px-2.5 py-0.5 type-caption font-medium text-danger">
            {copy.forbidden.badge}
          </span>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.forbidden.title}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.forbidden.description}</p>
        </div>
      </section>
    )
  }

  return (
    <div
      data-workbench-root="member-offboard"
      data-workbench-state="ready"
      data-offboard-state={effectiveWorkflowState}
      data-viewport-mode={viewportMode}
      className="min-w-0 space-y-6"
    >
      {effectiveWorkflowState === 'completed_receipt' && latestReceipt ? (
        <section
          role="status"
          aria-live="polite"
          data-completed-receipt-card="true"
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-ok/30 bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
              <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok">
                <Icon name="check" size={14} />
                {copy.receipt.badge}
              </span>
              <h2 className="type-h2 text-ink">{copy.receipt.title}</h2>
              <p className="type-caption font-mono text-ink-muted">
                {formatTemplate(copy.receipt.subtitle, {
                  receiptRef: latestReceipt.receiptShortRef,
                  completedAt: formatDeadlineDisplay(latestReceipt.offboardedAtIso, locale),
                })}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              data-action="back-to-start"
              onClick={() => {
                setSelectedMemberId(null)
                setWorkflowState('start')
              }}
              className="ui-press-outline min-h-11"
            >
              {copy.receipt.backToStartButton}
            </Button>
          </div>

          <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <dt className="type-caption text-ink-muted">{copy.receipt.departingTitle}</dt>
              <dd className="type-body-strong text-ink [overflow-wrap:anywhere]">
                {latestReceipt.departingMemberName} ({latestReceipt.departingMemberEmail})
              </dd>
              <dd className="type-caption font-mono text-ink-subtle">{latestReceipt.departingMemberShortRef}</dd>
            </div>
            <div className="min-w-0 space-y-1">
              <dt className="type-caption text-ink-muted">{copy.receipt.assigneeTitle}</dt>
              <dd className="type-body-strong text-ink [overflow-wrap:anywhere]">
                {latestReceipt.assigneeName} ({latestReceipt.assigneeEmail})
              </dd>
              <dd className="type-caption font-mono text-ink-subtle">{latestReceipt.assigneeShortRef}</dd>
            </div>
            <div data-sessions-revoked={String(latestReceipt.sessionsRevoked)} className="min-w-0 space-y-1">
              <dt className="type-caption text-ink-muted">{copy.receipt.sessionStatusTitle}</dt>
              <dd className="type-body-strong text-danger [overflow-wrap:anywhere]">
                {latestReceipt.revokedSessionCount > 0
                  ? formatTemplate(copy.receipt.sessionRevokedValue, { count: latestReceipt.revokedSessionCount })
                  : copy.receipt.sessionRevokedImmediate}
              </dd>
            </div>
          </dl>

          <div className="min-w-0 space-y-3">
            <h3 className="type-h3 text-ink">{formatTemplate(copy.receipt.deadlineAuditHeading, { count: latestReceipt.transferredItems.length })}</h3>

            {latestReceipt.transferredItems.length === 0 ? (
              <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 type-body text-ink-muted">
                {copy.receipt.deadlineAuditEmpty}
              </p>
            ) : (
              <>
                {showDesktopLayout ? (
                  <div className={cn('min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line', responsiveDesktopClass)}>
                    <table className="w-full min-w-0 border-collapse text-left">
                      <thead className="border-b border-line bg-canvas">
                        <tr>
                          <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                            {copy.receipt.auditColumns.item}
                          </th>
                          <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                            {copy.receipt.auditColumns.originalDeadline}
                          </th>
                          <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                            {copy.receipt.auditColumns.transferredDeadline}
                          </th>
                          <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                            {copy.receipt.auditColumns.verification}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line bg-surface">
                        {latestReceipt.transferredItems.map((item) => (
                          <tr
                            key={item.shortRef}
                            data-receipt-item={item.shortRef}
                            data-receipt-original-deadline={item.originalFirstResponseDeadlineIso}
                            data-receipt-transferred-deadline={item.transferredFirstResponseDeadlineIso}
                            data-deadline-preserved={String(item.deadlinePreservedExact)}
                          >
                            <td className="px-4 py-3 align-top">
                              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{item.buyerName}</p>
                              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                                <span className="font-mono">{item.shortRef}</span> · {item.subject}
                              </p>
                            </td>
                            <td className="px-4 py-3 align-top font-mono type-caption text-ink">
                              {formatDeadlineDisplay(item.originalFirstResponseDeadlineIso, locale)}
                            </td>
                            <td className="px-4 py-3 align-top font-mono type-caption text-ink">
                              {formatDeadlineDisplay(item.transferredFirstResponseDeadlineIso, locale)}
                            </td>
                            <td className="px-4 py-3 align-top">
                              <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok">
                                <Icon name="check" size={12} />
                                {copy.receipt.deadlineExactMatchBadge}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {showMobileLayout ? (
                  <div className={cn('min-w-0 space-y-3', responsiveMobileClass)}>
                    {latestReceipt.transferredItems.map((item) => (
                      <article
                        key={item.shortRef}
                        data-receipt-item={viewportMode === 'mobile' ? item.shortRef : undefined}
                        data-receipt-original-deadline={viewportMode === 'mobile' ? item.originalFirstResponseDeadlineIso : undefined}
                        data-receipt-transferred-deadline={viewportMode === 'mobile' ? item.transferredFirstResponseDeadlineIso : undefined}
                        data-deadline-preserved={viewportMode === 'mobile' ? String(item.deadlinePreservedExact) : undefined}
                        className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono type-caption text-ink-muted">{item.shortRef}</span>
                          <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2 py-0.5 type-caption font-medium text-ok">
                            <Icon name="check" size={12} />
                            {copy.receipt.deadlineExactMatchBadge}
                          </span>
                        </div>
                        <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{item.buyerName}</p>
                        <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{item.subject}</p>
                        <dl className="grid grid-cols-1 gap-1.5 border-t border-line pt-2 type-caption">
                          <div className="min-w-0">
                            <dt className="text-ink-muted">{copy.receipt.auditColumns.originalDeadline}</dt>
                            <dd className="font-mono text-ink">{formatDeadlineDisplay(item.originalFirstResponseDeadlineIso, locale)}</dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-ink-muted">{copy.receipt.auditColumns.transferredDeadline}</dt>
                            <dd className="font-mono text-ink">{formatDeadlineDisplay(item.transferredFirstResponseDeadlineIso, locale)}</dd>
                          </div>
                        </dl>
                      </article>
                    ))}
                  </div>
                ) : null}
              </>
            )}
          </div>

          {latestReceipt.replyToAddress ? (
            <p data-still-open="reply-to" className="type-body text-ink [overflow-wrap:anywhere]">
              {formatTemplate(copy.receipt.replyToNotice, { email: latestReceipt.replyToAddress })}{' '}
              <Link href="/settings" className="inline-flex min-h-11 items-center text-brand underline">
                {copy.receipt.replyToLink}
              </Link>
            </p>
          ) : null}

          {(
            [
              ['open-quotes', copy.receipt.openQuotesHeading, latestReceipt.openQuotes],
              ['waiting-approvals', copy.receipt.waitingApprovalsHeading, latestReceipt.waitingApprovals],
            ] as const
          ).map(([key, heading, quotes]) =>
            quotes.length === 0 ? null : (
              <div key={key} data-still-open={key} className="min-w-0 space-y-2">
                <h3 className="type-h3 text-ink">{formatTemplate(heading, { count: quotes.length })}</h3>
                <ul className="flex flex-wrap gap-x-4">
                  {quotes.map((q) => (
                    <li key={q.id}>
                      <Link href={`/quotes/editor/${q.id}`} className="inline-flex min-h-11 items-center type-body text-brand underline">
                        {[q.number ?? copy.receipt.draftQuote, q.buyer, q.total].filter(Boolean).join(' · ')}
                      </Link>
                    </li>
                  ))}
                </ul>
                {key === 'waiting-approvals' ? (
                  <Link href="/automation/approvals" className="inline-flex min-h-11 items-center type-body text-brand underline">
                    {copy.receipt.approvalsLink}
                  </Link>
                ) : null}
              </div>
            ),
          )}
        </section>
      ) : null}

      {effectiveWorkflowState === 'cancelled_kept' && selectedMember ? (
        <section
          role="status"
          data-cancelled-kept-card="true"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-info/30 bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-info/30 bg-info-soft px-2.5 py-0.5 type-caption font-medium text-info">
              {copy.cancelled.badge}
            </span>
            <h2 className="type-h2 text-ink">{copy.cancelled.title}</h2>
            <p className="type-body text-ink-muted">
              {formatTemplate(copy.cancelled.description, {
                name: selectedMember.displayName,
                email: selectedMember.email,
              })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="default"
              data-action="reopen-check"
              onClick={() => setWorkflowState('check_open_work')}
              className="ui-press-primary min-h-11"
            >
              {copy.cancelled.reopenButton}
            </Button>
            <Button
              type="button"
              variant="outline"
              data-action="back-to-start"
              onClick={() => {
                setSelectedMemberId(null)
                setWorkflowState('start')
              }}
              className="ui-press-outline min-h-11"
            >
              {copy.cancelled.backToStartButton}
            </Button>
          </div>
        </section>
      ) : null}

      {effectiveWorkflowState === 'already_offboarded_readonly' && selectedMember ? (
        <section
          role="status"
          data-already-offboarded-card="true"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 type-caption font-medium text-ink-muted">
                {copy.archived.badge}
              </span>
              <h2 className="type-h2 text-ink">{copy.archived.title}</h2>
              <p className="type-body text-ink-muted">{copy.archived.description}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              data-action="back-to-start"
              onClick={() => {
                setSelectedMemberId(null)
                setWorkflowState('start')
              }}
              className="ui-press-outline min-h-11"
            >
              {copy.archived.backToStartButton}
            </Button>
          </div>

          <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <dt className="type-caption text-ink-muted">{copy.archived.memberLabel}</dt>
              <dd className="type-body-strong text-ink [overflow-wrap:anywhere]">
                {selectedMember.displayName} ({selectedMember.email})
              </dd>
              <dd className="font-mono type-caption text-ink-subtle">{selectedMember.shortRef}</dd>
            </div>
            <div className="min-w-0 space-y-1">
              <dt className="type-caption text-ink-muted">{copy.archived.offboardedAtLabel}</dt>
              <dd className="font-mono type-body text-ink">
                {selectedMember.offboardedAtIso ? formatDeadlineDisplay(selectedMember.offboardedAtIso, locale) : copy.archived.offboardedAtFallback}
              </dd>
            </div>
            <div className="min-w-0 space-y-1">
              <dt className="type-caption text-ink-muted">{copy.archived.assigneeLabel}</dt>
              <dd className="type-body-strong text-ink [overflow-wrap:anywhere]">
                {selectedMember.handoffAssigneeName
                  ? `${selectedMember.handoffAssigneeName}${selectedMember.handoffAssigneeEmail ? ` (${selectedMember.handoffAssigneeEmail})` : ''}`
                  : copy.archived.assigneeFallback}
              </dd>
            </div>
            <div className="min-w-0 space-y-1">
              <dt className="type-caption text-ink-muted">{copy.archived.transferredCountLabel}</dt>
              <dd className="type-body text-ink [overflow-wrap:anywhere]">
                {formatTemplate(copy.archived.transferredCountValue, { count: selectedMember.archivedTransferredCount })}
              </dd>
            </div>
            <div className="min-w-0 space-y-1 sm:col-span-2">
              <dt className="type-caption text-ink-muted">{copy.archived.sessionArchiveLabel}</dt>
              <dd className="type-body-strong text-ink">{copy.archived.sessionArchiveValue}</dd>
            </div>
          </dl>
        </section>
      ) : null}

      {isHandoffPanelActive && selectedMember ? (
        <section
          aria-labelledby={handoffHeadingId}
          data-handoff-panel="true"
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <h2 id={handoffHeadingId} className="type-h2 text-ink">
                {copy.handoff.title}
              </h2>
              <p className="type-body text-ink-muted">
                {copy.handoff.departingLabel}: <span className="font-semibold text-ink">{selectedMember.displayName}</span> ({selectedMember.email}) ·{' '}
                <span className="font-mono">{selectedMember.shortRef}</span>
              </p>
            </div>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-3 py-1 font-mono type-caption text-ink-muted">
              {formatTemplate(copy.handoff.versionBadge, { version: expectedVersion })}
            </span>
          </div>

          {effectiveWorkflowState === 'stale_conflict' ? (
            <div
              role="alert"
              data-stale-conflict-alert="true"
              className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft p-4"
            >
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-caption font-semibold text-warn">{copy.stale.badge}</p>
                <p className="type-body-strong text-ink">{copy.stale.alertMessage}</p>
                <p className="type-caption text-ink-muted">{copy.stale.helperText}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                data-action="refresh-open-work"
                disabled={loadingOpenWork}
                onClick={() =>
                  void fetchOpenWorkForMember(selectedMember, {
                    preserveWorkflowState: 'stale_conflict',
                    fallbackVersion: expectedVersion,
                  })
                }
                className="ui-press-outline min-h-11"
              >
                {copy.stale.refreshButton}
              </Button>
            </div>
          ) : null}

          {effectiveWorkflowState === 'degraded_501' ? (
            <div
              role="status"
              data-degraded-501-notice="true"
              className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
            >
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-body-strong text-warn">{copy.degraded.unconnected501Title}</p>
                <p className="type-caption text-ink-muted">{copy.degraded.unconnected501Body}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                data-action="retry-offboard"
                disabled={submittingOffboard || loadingOpenWork}
                onClick={() => {
                  if (retryOffboardTaskRef.current) {
                    void retryOffboardTaskRef.current()
                  }
                }}
                className="ui-press-outline min-h-11"
              >
                {copy.degraded.retryButton}
              </Button>
            </div>
          ) : null}

          {effectiveWorkflowState === 'error_500' ? (
            <div
              role="alert"
              data-error-500-alert="true"
              className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
            >
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-body-strong text-danger">{copy.degraded.error500Title}</p>
                <p className="type-caption text-ink-muted">{copy.degraded.error500Body}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                data-action="retry-offboard"
                disabled={submittingOffboard || loadingOpenWork}
                onClick={() => {
                  if (retryOffboardTaskRef.current) {
                    void retryOffboardTaskRef.current()
                  }
                }}
                className="ui-press-outline min-h-11"
              >
                {copy.degraded.retryButton}
              </Button>
            </div>
          ) : null}

          <div data-sla-preservation-banner="true" className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4">
            <div className="flex items-start gap-3">
              <span aria-hidden="true" className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-surface text-info">
                <Icon name="clock" size={16} />
              </span>
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-body-strong text-ink">{copy.handoff.slaCommitmentTitle}</p>
                <p className="type-body text-ink">{copy.handoff.slaCommitmentBody}</p>
                <p className="type-caption text-ink-muted">{stepUpRequired ? copy.handoff.sessionRevokeNotice : copy.handoff.sessionRevokeNoticeNoCode}</p>
              </div>
            </div>
          </div>

          <div className="min-w-0 space-y-3">
            <h3 className="type-h3 text-ink">{formatTemplate(copy.handoff.openWorkHeading, { count: openWorkItems.length })}</h3>

            {loadingOpenWork ? (
              <div aria-busy="true" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p role="status" className="sr-only">
                  {copy.states.openWorkLoading}
                </p>
                <SkeletonLine className="h-5 w-64 max-w-full motion-reduce:animate-none" />
                <SkeletonLine className="h-5 w-full motion-reduce:animate-none" />
              </div>
            ) : openWorkItems.length === 0 ? (
              <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p className="type-body-strong text-ink">{copy.handoff.emptyOpenWorkTitle}</p>
                <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.handoff.emptyOpenWorkBody}</p>
              </div>
            ) : (
              <>
                {showDesktopLayout ? (
                  <div
                    data-open-work-desktop-table="true"
                    className={cn('min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line', responsiveDesktopClass)}
                  >
                    <table className="w-full min-w-0 border-collapse text-left">
                      <thead className="border-b border-line bg-canvas">
                        <tr>
                          <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                            {copy.handoff.workColumns.refAndKind}
                          </th>
                          <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                            {copy.handoff.workColumns.buyerAndSubject}
                          </th>
                          <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                            {copy.handoff.workColumns.originalDeadline}
                          </th>
                          <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                            {copy.handoff.workColumns.slaRule}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line bg-surface">
                        {openWorkItems.map((item) => (
                          <tr key={item.shortRef} data-open-work-item={item.shortRef} data-original-deadline={item.firstResponseDeadlineIso}>
                            <td className="px-4 py-3 align-top">
                              <p className="font-mono type-caption text-ink">{item.shortRef}</p>
                              <span className="mt-1 inline-flex rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2 py-0.5 type-caption text-ink-muted">
                                {copy.handoff.workKinds[item.kind]}
                              </span>
                            </td>
                            <td className="px-4 py-3 align-top">
                              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{item.buyerName}</p>
                              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{item.subject}</p>
                            </td>
                            <td className="px-4 py-3 align-top font-mono type-caption text-ink">
                              {formatDeadlineDisplay(item.firstResponseDeadlineIso, locale)}
                            </td>
                            <td className="px-4 py-3 align-top">
                              <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-info/30 bg-info-soft px-2.5 py-0.5 type-caption font-medium text-info">
                                {copy.handoff.deadlinePreservedTag}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {showMobileLayout ? (
                  <div data-open-work-mobile-cards="true" className={cn('min-w-0 space-y-3', responsiveMobileClass)}>
                    {openWorkItems.map((item) => (
                      <article
                        key={item.shortRef}
                        data-open-work-item={item.shortRef}
                        data-original-deadline={item.firstResponseDeadlineIso}
                        className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono type-caption text-ink">{item.shortRef}</span>
                          <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 type-caption text-ink-muted">
                            {copy.handoff.workKinds[item.kind]}
                          </span>
                        </div>
                        <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{item.buyerName}</p>
                        <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{item.subject}</p>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
                          <span className="font-mono type-caption text-ink">{formatDeadlineDisplay(item.firstResponseDeadlineIso, locale)}</span>
                          <span className="inline-flex rounded-[var(--radius-pill)] border border-info/30 bg-info-soft px-2 py-0.5 type-caption font-medium text-info">
                            {copy.handoff.deadlinePreservedTag}
                          </span>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : null}
              </>
            )}
          </div>

          <form
            data-offboard-form="true"
            method="POST"
            action={`/api/members/${selectedMember.shortRef}/offboard`}
            aria-labelledby={handoffHeadingId}
            noValidate
            onSubmit={handleOpenConfirmDialog}
            className="min-w-0 space-y-4 border-t border-line pt-4"
          >
            <div className="min-w-0 space-y-1.5">
              <label htmlFor={assigneeSelectId} className="block type-body-strong text-ink">
                {copy.handoff.assigneeLabel}
              </label>
              <p id={assigneeHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {copy.handoff.assigneeHint}
              </p>
              <select
                ref={assigneeSelectRef}
                id={assigneeSelectId}
                name="assigneeMemberRef"
                data-assignee-select="true"
                value={selectedAssigneeShortRef}
                disabled={submittingOffboard || loadingOpenWork}
                aria-invalid={assigneeInvalid ? 'true' : 'false'}
                aria-describedby={assigneeInvalid ? `${assigneeHintId} ${assigneeErrorId}` : assigneeHintId}
                onChange={(event) => {
                  setSelectedAssigneeShortRef(event.target.value)
                  if (event.target.value) {
                    setAssigneeInvalid(false)
                  }
                }}
                className={cn(
                  'block min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3 py-2 type-body text-ink',
                  assigneeInvalid ? 'border-danger bg-danger-soft/40' : 'border-line-strong',
                )}
              >
                <option value="">{copy.handoff.assigneePlaceholder}</option>
                {eligibleAssignees.map((candidate) => (
                  <option key={candidate.shortRef} value={candidate.shortRef}>
                    {`${candidate.displayName} (${candidate.email}) · ${copy.roles[candidate.role]}`}
                  </option>
                ))}
              </select>
              {eligibleAssignees.length === 0 ? <p className="type-caption text-warn [overflow-wrap:anywhere]">{copy.handoff.noEligibleAssignees}</p> : null}
              {assigneeInvalid ? (
                <p
                  id={assigneeErrorId}
                  role="alert"
                  data-assignee-error="true"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 type-caption font-medium text-danger"
                >
                  {copy.handoff.assigneeRequiredError}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
              <Button
                type="button"
                variant="outline"
                data-action="cancel-offboard"
                disabled={submittingOffboard}
                onClick={handleCancelOffboard}
                className="ui-press-outline min-h-11"
              >
                {copy.handoff.cancelButton}
              </Button>
              <Button
                type="submit"
                variant="danger"
                data-offboard-submit="true"
                disabled={submittingOffboard || loadingOpenWork}
                aria-busy={submittingOffboard ? 'true' : undefined}
                className="min-h-11"
              >
                {submittingOffboard ? copy.handoff.submittingButton : stepUpRequired ? copy.handoff.submitButton : copy.handoff.submitButtonNoCode}
              </Button>
            </div>
          </form>

          <MemberOffboardConfirmDialog
            open={confirmDialogOpen}
            busy={submittingOffboard}
            viewportMode={viewportMode}
            actionPath={`/api/members/${selectedMember.shortRef}/offboard`}
            badge={copy.dialog.badge}
            title={copy.dialog.title}
            description={formatTemplate(copy.dialog.description, {
              departingName: selectedMember.displayName,
              departingEmail: selectedMember.email,
              count: openWorkItems.length,
              assigneeName: selectedAssignee?.displayName ?? '—',
              assigneeEmail: selectedAssignee?.email ?? '—',
            })}
            closeAriaLabel={copy.dialog.closeAriaLabel}
            slaSummary={copy.dialog.slaSummary}
            sessionSummary={copy.dialog.sessionSummary}
            codeLabel={copy.dialog.codeLabel}
            codeHint={copy.dialog.codeHint}
            codePlaceholder={copy.dialog.codePlaceholder}
            codeInvalidError={copy.dialog.codeInvalidError}
            codeRequired={stepUpRequired}
            noCodeHint={copy.dialog.noCodeHint}
            rejectedError={codeRejected ? copy.dialog.codeRejectedError : null}
            cancelLabel={copy.dialog.cancelButton}
            confirmLabel={copy.dialog.confirmButton}
            processingLabel={copy.dialog.processingButton}
            onCancel={handleCancelOffboard}
            onConfirmWithCode={(verificationCode) => {
              if (!selectedMember || !selectedAssignee) return
              void executeOffboardSubmission({
                departing: selectedMember,
                assignee: selectedAssignee,
                verificationCode,
                version: expectedVersion,
                workItems: openWorkItems,
              })
            }}
          />
        </section>
      ) : null}

      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6">
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.directory.title}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">
            {formatTemplate(copy.directory.subtitle, {
              total: workspaceScopedMembers.length,
              active: activeCount,
              offboarded: offboardedCount,
            })}
          </p>
        </div>

        <search className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto]">
            <div className="min-w-0 space-y-1">
              <label htmlFor={searchInputId} className="block type-caption font-medium text-ink">
                {copy.directory.searchLabel}
              </label>
              <input
                id={searchInputId}
                name="memberQuery"
                type="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={copy.directory.searchPlaceholder}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 type-body text-ink"
              />
            </div>

            <fieldset className="min-w-0 space-y-1">
              <legend className="type-caption font-medium text-ink">{copy.directory.statusFilterLegend}</legend>
              <div className="flex flex-wrap items-center gap-2">
                {(['all', 'active', 'offboarded'] as const).map((st) => (
                  <Button
                    key={st}
                    type="button"
                    variant={statusFilter === st ? 'default' : 'outline'}
                    aria-pressed={statusFilter === st}
                    onClick={() => setStatusFilter(st)}
                    className="min-h-11"
                  >
                    {copy.statuses[st]}
                  </Button>
                ))}
                {searchQuery.trim() || statusFilter !== 'all' ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setSearchQuery('')
                      setStatusFilter('all')
                    }}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.directory.clearFilters}
                  </Button>
                ) : null}
              </div>
            </fieldset>
          </div>
        </search>

        {visibleMembers.length === 0 ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-center">
            <p className="type-body-strong text-ink">{copy.states.emptyMembersTitle}</p>
            <p className="mt-1 type-caption text-ink-muted">{copy.states.emptyMembersDescription}</p>
          </div>
        ) : (
          <>
            {showDesktopLayout ? (
              <div
                data-members-desktop-table="true"
                className={cn('min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line', responsiveDesktopClass)}
              >
                <table className="w-full min-w-0 border-collapse text-left">
                  <thead className="border-b border-line bg-canvas">
                    <tr>
                      <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                        {copy.directory.columns.member}
                      </th>
                      <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                        {copy.directory.columns.role}
                      </th>
                      <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                        {copy.directory.columns.status}
                      </th>
                      <th scope="col" className="px-4 py-3 type-caption font-medium text-ink-muted">
                        {copy.directory.columns.openWork}
                      </th>
                      <th scope="col" className="px-4 py-3 text-right type-caption font-medium text-ink-muted">
                        {copy.directory.columns.actions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line bg-surface">
                    {visibleMembers.map((member) => {
                      const isReviewingThis = isHandoffPanelActive && selectedMember?.id === member.id
                      return (
                        <tr key={member.shortRef} data-member-item={member.shortRef}>
                          <td className="px-4 py-3 align-top">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{member.displayName}</span>
                              {member.isCurrentUser ? (
                                <span className="inline-flex rounded-[var(--radius-pill)] border border-brand/30 bg-brand-soft px-2 py-0.5 type-caption font-medium text-brand">
                                  {copy.directory.currentUserTag}
                                </span>
                              ) : null}
                            </div>
                            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{member.email}</p>
                            <p className="font-mono type-caption text-ink-subtle">
                              {member.shortRef} · {formatTemplate(copy.directory.versionTag, { version: member.version })}
                            </p>
                          </td>
                          <td className="px-4 py-3 align-top">
                            <span
                              className={cn(
                                'inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium',
                                roleBadgeClass(member.role),
                              )}
                            >
                              {copy.roles[member.role]}
                            </span>
                            <p className="mt-1 type-caption text-ink-muted">
                              {member.canHandleInquiries ? copy.capabilities.inquiryEligible : copy.capabilities.inquiryIneligible}
                            </p>
                          </td>
                          <td className="px-4 py-3 align-top">
                            <span
                              data-member-status={member.shortRef}
                              data-status-value={member.status}
                              className={cn(
                                'inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium',
                                member.status === 'active' ? 'border-ok/30 bg-ok-soft text-ok' : 'border-line bg-surface-muted text-ink-muted',
                              )}
                            >
                              {copy.statuses[member.status]}
                            </span>
                          </td>
                          <td className="px-4 py-3 align-top type-caption text-ink-muted">
                            {member.status === 'offboarded'
                              ? formatTemplate(copy.archived.transferredCountValue, { count: member.archivedTransferredCount })
                              : member.openInquiryCount !== null
                                ? formatTemplate(copy.directory.openCountTag, { count: member.openInquiryCount })
                                : copy.directory.openCountUnknown}
                          </td>
                          <td className="px-4 py-3 text-right align-top">
                            {member.status === 'offboarded' ? (
                              <Button
                                type="button"
                                variant="outline"
                                data-view-archived={member.shortRef}
                                onClick={() => handleViewArchived(member)}
                                className="ui-press-outline min-h-11"
                              >
                                {copy.directory.viewArchiveButton}
                              </Button>
                            ) : member.role === 'owner' ? (
                              <div className="inline-flex max-w-xs flex-col items-end gap-1.5 text-right">
                                <span className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.directory.ownerProtectedNote}</span>
                                <Button asChild variant="outline" className="ui-press-outline min-h-11">
                                  <Link href="/settings/ownership" className="min-h-11">
                                    {copy.nav.openOwnership}
                                  </Link>
                                </Button>
                              </div>
                            ) : (
                              <Button
                                type="button"
                                variant={isReviewingThis ? 'default' : 'outline'}
                                data-select-departing={member.shortRef}
                                onClick={() => handleSelectDeparting(member)}
                                className="min-h-11"
                              >
                                {isReviewingThis ? copy.directory.reviewSelectedButton : copy.directory.startOffboardButton}
                              </Button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}

            {showMobileLayout ? (
              <div data-members-mobile-cards="true" className={cn('min-w-0 space-y-3', responsiveMobileClass)}>
                {visibleMembers.map((member) => {
                  const isReviewingThis = isHandoffPanelActive && selectedMember?.id === member.id
                  return (
                    <article
                      key={member.shortRef}
                      data-member-item={member.shortRef}
                      className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="type-body-strong text-ink">{member.displayName}</p>
                            {member.isCurrentUser ? (
                              <span className="inline-flex rounded-[var(--radius-pill)] border border-brand/30 bg-brand-soft px-2 py-0.5 type-caption font-medium text-brand">
                                {copy.directory.currentUserTag}
                              </span>
                            ) : null}
                          </div>
                          <p className="type-caption text-ink-muted">{member.email}</p>
                          <p className="font-mono type-caption text-ink-subtle">
                            {member.shortRef} · {formatTemplate(copy.directory.versionTag, { version: member.version })}
                          </p>
                        </div>
                        <span
                          data-member-status={member.shortRef}
                          data-status-value={member.status}
                          className={cn(
                            'inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium',
                            member.status === 'active' ? 'border-ok/30 bg-ok-soft text-ok' : 'border-line bg-surface px-2.5 text-ink-muted',
                          )}
                        >
                          {copy.statuses[member.status]}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn('inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium', roleBadgeClass(member.role))}
                        >
                          {copy.roles[member.role]}
                        </span>
                        <span className="type-caption text-ink-muted">
                          {member.canHandleInquiries ? copy.capabilities.inquiryEligible : copy.capabilities.inquiryIneligible}
                        </span>
                      </div>

                      <div className="border-t border-line pt-3">
                        {member.status === 'offboarded' ? (
                          <Button
                            type="button"
                            variant="outline"
                            data-view-archived={member.shortRef}
                            onClick={() => handleViewArchived(member)}
                            className="ui-press-outline min-h-11 w-full"
                          >
                            {copy.directory.viewArchiveButton}
                          </Button>
                        ) : member.role === 'owner' ? (
                          <div className="min-w-0 space-y-2">
                            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.directory.ownerProtectedNote}</p>
                            <Button asChild variant="outline" className="ui-press-outline min-h-11 w-full">
                              <Link href="/settings/ownership" className="min-h-11">
                                {copy.nav.openOwnership}
                              </Link>
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant={isReviewingThis ? 'default' : 'outline'}
                            data-select-departing={member.shortRef}
                            onClick={() => handleSelectDeparting(member)}
                            className="min-h-11 w-full"
                          >
                            {isReviewingThis ? copy.directory.reviewSelectedButton : copy.directory.startOffboardButton}
                          </Button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  )
}
