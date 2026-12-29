'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { FaqGrantSignDialog, GrantRevokeStepUpDialog, GrantSignOrRenewDialog, WorkflowRejectDialog } from './automation-grants-dialogs'
import {
  AUTOMATION_GRANTS_API_ENDPOINTS,
  AUTONOMY_UPGRADE_THRESHOLDS,
  type AutonomyTier,
  evaluateStepUpLockout,
  formatUsdAmount,
  formatUtcTimestamp,
  type GrantScopeKey,
  type NormalizedGrantsSnapshot,
  type NormalizedStandingGrant,
  type NormalizedWorkflowApprovalItem,
  type NormalizedWorkflowsSnapshot,
  normalizeStandingGrantRow,
  type OperationReceipt,
  redactRawUuids,
  resolveGrantsSnapshotFromHttp,
  resolveWorkflowsSnapshotFromHttp,
  type StandingGrantStatus,
  toShortAutomationRef,
  type ValidatedGrantSubmission,
  type WorkflowRunStatus,
} from './automation-grants-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface AutomationGrantsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly scopeKey: string
  readonly initialGrantsSnapshot?: NormalizedGrantsSnapshot | null
  readonly initialWorkflowsSnapshot?: NormalizedWorkflowsSnapshot | null
  readonly autoFetch?: boolean
  readonly nowMs?: number
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

function applyTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

function grantStatusBadgeClass(status: StandingGrantStatus): string {
  switch (status) {
    case 'active':
      return 'bg-ok-soft text-ok'
    case 'expiring_soon':
      return 'bg-warn-soft text-warn'
    case 'expired':
      return 'bg-surface-muted text-ink-muted'
    case 'revoked':
      return 'bg-danger-soft text-danger'
  }
}

function workflowStatusBadgeClass(status: WorkflowRunStatus): string {
  switch (status) {
    case 'running':
      return 'bg-info-soft text-info'
    case 'awaiting_approval':
      return 'bg-warn-soft text-warn'
    case 'paused':
      return 'bg-surface-muted text-ink-muted'
    case 'failed':
      return 'bg-danger-soft text-danger'
    case 'completed':
      return 'bg-ok-soft text-ok'
  }
}

const AUTONOMY_TIER_LIST: readonly AutonomyTier[] = [0, 1, 2, 3] as const

export function AutomationGrantsWorkbench({
  locale,
  workspaceShortRef,
  accountShortRef,
  scopeKey,
  initialGrantsSnapshot = null,
  initialWorkflowsSnapshot = null,
  autoFetch = true,
  nowMs,
  viewportMode = 'auto',
}: AutomationGrantsWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const uid = useId()
  const missingMetricsId = `autonomy-missing-${uid}`

  const safeWorkspaceRef = redactRawUuids(workspaceShortRef, 'ORG')
  const safeAccountRef = redactRawUuids(accountShortRef, 'ACT')

  const latestScopeRef = useRef(scopeKey)
  latestScopeRef.current = scopeKey
  const nowRef = useRef<number | undefined>(nowMs)
  nowRef.current = nowMs

  const [isLoading, setIsLoading] = useState<boolean>(() => autoFetch && (!initialGrantsSnapshot || !initialWorkflowsSnapshot))
  const [grantsSnap, setGrantsSnap] = useState<NormalizedGrantsSnapshot | null>(initialGrantsSnapshot)
  const [workflowsSnap, setWorkflowsSnap] = useState<NormalizedWorkflowsSnapshot | null>(initialWorkflowsSnapshot)

  // 操作回执与无障碍播报
  const [receipt, setReceipt] = useState<OperationReceipt | null>(null)
  const [inlineActionError, setInlineActionError] = useState<string | null>(null)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  // 签署 / 续签 <dialog> 状态
  const [signDialogOpen, setSignDialogOpen] = useState(false)
  const [signIntent, setSignIntent] = useState<'sign' | 'renew'>('sign')
  const [signDefaultScope, setSignDefaultScope] = useState<GrantScopeKey>('social_publish')
  const [renewTargetGrant, setRenewTargetGrant] = useState<NormalizedStandingGrant | null>(null)
  const [signBusy, setSignBusy] = useState(false)
  const [signFailedAttempts, setSignFailedAttempts] = useState(0)
  const [signLocked, setSignLocked] = useState(false)
  const [signServerError, setSignServerError] = useState<string | null>(null)

  // 撤销常设授权 <dialog> 状态
  const [revokeTargetGrant, setRevokeTargetGrant] = useState<NormalizedStandingGrant | null>(null)
  const [revokeBusy, setRevokeBusy] = useState(false)
  const [revokeFailedAttempts, setRevokeFailedAttempts] = useState(0)
  const [revokeLocked, setRevokeLocked] = useState(false)
  const [revokeServerError, setRevokeServerError] = useState<string | null>(null)

  // 首封撤回与工作流批准/驳回状态
  const [withdrawingReplyId, setWithdrawingReplyId] = useState<string | null>(null)
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const [rejectTargetApproval, setRejectTargetApproval] = useState<NormalizedWorkflowApprovalItem | null>(null)
  const [rejectBusy, setRejectBusy] = useState(false)
  const [rejectServerError, setRejectServerError] = useState<string | null>(null)
  const [faqSignOpen, setFaqSignOpen] = useState(false)

  const announce = useCallback((text: string) => {
    setLiveAnnouncement(redactRawUuids(text, 'REF'))
  }, [])

  const loadWorkspaceData = useCallback(async (requestedScope: string, signal?: AbortSignal) => {
    setIsLoading(true)
    setInlineActionError(null)
    try {
      const [grantsRes, workflowsRes] = await Promise.all([
        fetch(AUTOMATION_GRANTS_API_ENDPOINTS.grants, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal,
        }),
        fetch(AUTOMATION_GRANTS_API_ENDPOINTS.workflowRuns, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal,
        }),
      ])
      if (signal?.aborted || latestScopeRef.current !== requestedScope) return

      const [grantsJson, workflowsJson] = await Promise.all([grantsRes.json().catch(() => null), workflowsRes.json().catch(() => null)])
      if (signal?.aborted || latestScopeRef.current !== requestedScope) return

      const resolvedNow = nowRef.current ?? Date.now()
      setGrantsSnap(resolveGrantsSnapshotFromHttp(grantsRes.status, grantsJson, resolvedNow))
      setWorkflowsSnap(resolveWorkflowsSnapshotFromHttp(workflowsRes.status, workflowsJson))
    } catch (err) {
      if (signal?.aborted || latestScopeRef.current !== requestedScope || (err instanceof Error && err.name === 'AbortError')) return
      setGrantsSnap(resolveGrantsSnapshotFromHttp(500, null))
      setWorkflowsSnap(resolveWorkflowsSnapshotFromHttp(500, null))
    } finally {
      if (!signal?.aborted && latestScopeRef.current === requestedScope) {
        setIsLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!autoFetch) return
    const controller = new AbortController()
    void loadWorkspaceData(scopeKey, controller.signal)
    return () => {
      controller.abort()
    }
  }, [autoFetch, scopeKey, loadWorkspaceData])

  const handleRetryLoad = () => {
    void loadWorkspaceData(scopeKey)
  }

  const recordReceipt = (kind: OperationReceipt['kind'], rawReceiptId: unknown, targetShortRef: string) => {
    const receiptShortRef =
      typeof rawReceiptId === 'string' && rawReceiptId.trim()
        ? toShortAutomationRef(rawReceiptId.trim(), 'RCP')
        : toShortAutomationRef(`${kind}-${Date.now()}`, 'RCP')
    const timestampIso = new Date(nowRef.current ?? Date.now()).toISOString()
    setReceipt({
      receiptShortRef,
      kind,
      targetShortRef: redactRawUuids(targetShortRef, 'REF'),
      timestampIso,
    })
    announce(copy.receipt.kinds[kind])
  }

  // 打开签署向导
  const handleOpenSignDialog = (preferredScope: GrantScopeKey = 'social_publish') => {
    setSignIntent('sign')
    setRenewTargetGrant(null)
    setSignDefaultScope(preferredScope)
    setSignServerError(null)
    setSignDialogOpen(true)
  }

  // 打开续签向导
  const handleOpenRenewDialog = (grant: NormalizedStandingGrant) => {
    setSignIntent('renew')
    setRenewTargetGrant(grant)
    setSignDefaultScope(grant.scope)
    setSignServerError(null)
    setSignDialogOpen(true)
  }

  const handleSubmitSignOrRenew = async (submission: ValidatedGrantSubmission) => {
    if (signBusy || signLocked) return
    setSignBusy(true)
    setSignServerError(null)
    try {
      const res = await fetch(AUTOMATION_GRANTS_API_ENDPOINTS.grants, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(submission),
      })
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>

      if (res.status === 403) {
        setSignDialogOpen(false)
        setGrantsSnap((prev) =>
          prev
            ? { ...prev, state: 'forbidden', access: { ...prev.access, isReadOnly: true, canManageGrants: false, canApproveWorkflows: false } }
            : resolveGrantsSnapshotFromHttp(403, null),
        )
        return
      }

      if (res.status === 400 || res.status === 401 || res.status === 422 || res.status === 429) {
        const nextAttempts = signFailedAttempts + 1
        setSignFailedAttempts(nextAttempts)
        const lockState = evaluateStepUpLockout(nextAttempts, res.status)
        if (lockState.locked) {
          setSignLocked(true)
          setSignServerError(copy.dialogs.signRenew.errors.locked)
        } else {
          setSignServerError(applyTemplate(copy.dialogs.signRenew.errors.verifyFailed, { remaining: lockState.remainingAttempts }))
        }
        return
      }

      if (!res.ok) {
        setSignServerError(copy.dialogs.signRenew.errors.serverError)
        return
      }

      const resolvedNow = nowRef.current ?? Date.now()
      const returnedGrantRaw = payload.grant ?? {
        id: submission.renewFromId ?? `mnd-${String(resolvedNow)}`,
        scope: submission.scope,
        channels: submission.channels,
        dailyLimit: submission.dailyLimit,
        monthlyBudgetUsd: submission.monthlyBudgetUsd,
        usedBudgetUsd: 0,
        signerName: safeAccountRef,
        signerId: safeAccountRef,
        signedAt: new Date(resolvedNow).toISOString(),
        expiresAt: new Date(resolvedNow + submission.durationDays * 86_400_000).toISOString(),
        status: 'active',
      }
      const normalizedRow = normalizeStandingGrantRow(returnedGrantRaw, 0, resolvedNow)

      setGrantsSnap((prev) => {
        if (!prev || !normalizedRow) return prev
        const existsIdx = prev.grants.findIndex((g) => g.id === normalizedRow.id || (submission.renewFromId && g.id === submission.renewFromId))
        const nextGrants = existsIdx >= 0 ? prev.grants.map((g, idx) => (idx === existsIdx ? normalizedRow : g)) : [normalizedRow, ...prev.grants]
        return { ...prev, grants: nextGrants }
      })

      setSignFailedAttempts(0)
      setSignDialogOpen(false)
      setRenewTargetGrant(null)
      recordReceipt(
        submission.intent === 'renew' ? 'renewed' : 'signed',
        payload.receiptId,
        normalizedRow?.shortRef ?? toShortAutomationRef(submission.scope, 'MND'),
      )
    } catch {
      setSignServerError(copy.dialogs.signRenew.errors.serverError)
    } finally {
      setSignBusy(false)
    }
  }

  // 撤销常设授权
  const handleConfirmRevoke = async (grantId: string, stepUpCode: string) => {
    if (revokeBusy || revokeLocked || !revokeTargetGrant) return
    const targetShortRef = revokeTargetGrant.shortRef
    setRevokeBusy(true)
    setRevokeServerError(null)
    try {
      const res = await fetch(AUTOMATION_GRANTS_API_ENDPOINTS.revokeGrant(grantId), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ stepUpCode }),
      })
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>

      if (res.status === 403) {
        setRevokeTargetGrant(null)
        setGrantsSnap((prev) =>
          prev
            ? { ...prev, state: 'forbidden', access: { ...prev.access, isReadOnly: true, canManageGrants: false, canApproveWorkflows: false } }
            : resolveGrantsSnapshotFromHttp(403, null),
        )
        return
      }

      if (res.status === 400 || res.status === 401 || res.status === 422 || res.status === 429) {
        const nextAttempts = revokeFailedAttempts + 1
        setRevokeFailedAttempts(nextAttempts)
        const lockState = evaluateStepUpLockout(nextAttempts, res.status)
        if (lockState.locked) {
          setRevokeLocked(true)
          setRevokeServerError(copy.dialogs.revoke.errors.locked)
        } else {
          setRevokeServerError(applyTemplate(copy.dialogs.revoke.errors.verifyFailed, { remaining: lockState.remainingAttempts }))
        }
        return
      }

      if (!res.ok) {
        setRevokeServerError(copy.dialogs.revoke.errors.serverError)
        return
      }

      setGrantsSnap((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          grants: prev.grants.map((g) => (g.id === grantId ? { ...g, status: 'revoked', remainingDays: null } : g)),
        }
      })
      setRevokeFailedAttempts(0)
      setRevokeTargetGrant(null)
      recordReceipt('revoked', payload.receiptId, targetShortRef)
      // Revoking the FAQ authorization makes it signable again
      if (revokeTargetGrant.capsNote) void loadWorkspaceData(scopeKey)
    } catch {
      setRevokeServerError(copy.dialogs.revoke.errors.serverError)
    } finally {
      setRevokeBusy(false)
    }
  }

  // 一键撤回缓冲窗内待发询盘首封自动回复
  const handleWithdrawFirstReply = async (replyId: string, replyShortRef: string) => {
    if (withdrawingReplyId) return
    setWithdrawingReplyId(replyId)
    setInlineActionError(null)
    try {
      const res = await fetch(AUTOMATION_GRANTS_API_ENDPOINTS.withdrawFirstReply(replyId), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ action: 'withdraw' }),
      })
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>

      if (!res.ok) {
        setInlineActionError(copy.firstReplySection.withdrawError)
        return
      }

      setGrantsSnap((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          firstReplyPolicy: {
            ...prev.firstReplyPolicy,
            items: prev.firstReplyPolicy.items.map((item) => (item.id === replyId ? { ...item, status: 'withdrawn', remainingSeconds: 0 } : item)),
          },
        }
      })
      recordReceipt('first_reply_withdrawn', payload.receiptId, replyShortRef)
    } catch {
      setInlineActionError(copy.firstReplySection.withdrawError)
    } finally {
      setWithdrawingReplyId(null)
    }
  }

  // 批准待审工作流
  const handleApproveWorkflow = async (approval: NormalizedWorkflowApprovalItem) => {
    if (approvingId) return
    setApprovingId(approval.id)
    setInlineActionError(null)
    try {
      const res = await fetch(AUTOMATION_GRANTS_API_ENDPOINTS.workflowApproval(approval.id), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ decision: 'approve' }),
      })
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>

      if (!res.ok) {
        setInlineActionError(copy.workflowsSection.approveError)
        return
      }

      setWorkflowsSnap((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          approvals: prev.approvals.filter((item) => item.id !== approval.id),
        }
      })
      recordReceipt('approval_approved', payload.receiptId, approval.shortRef)
    } catch {
      setInlineActionError(copy.workflowsSection.approveError)
    } finally {
      setApprovingId(null)
    }
  }

  // 驳回待审工作流（已过前端必填原因 >= 5 字符硬校验）
  const handleConfirmRejectWorkflow = async (approvalId: string, cleanedReason: string) => {
    if (rejectBusy || !rejectTargetApproval) return
    const targetShortRef = rejectTargetApproval.shortRef
    setRejectBusy(true)
    setRejectServerError(null)
    try {
      const res = await fetch(AUTOMATION_GRANTS_API_ENDPOINTS.workflowApproval(approvalId), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ decision: 'reject', reason: cleanedReason }),
      })
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>

      if (!res.ok) {
        setRejectServerError(copy.dialogs.rejectWorkflow.errors.serverError)
        return
      }

      setWorkflowsSnap((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          approvals: prev.approvals.filter((item) => item.id !== approvalId),
        }
      })
      setRejectTargetApproval(null)
      recordReceipt('approval_rejected', payload.receiptId, targetShortRef)
    } catch {
      setRejectServerError(copy.dialogs.rejectWorkflow.errors.serverError)
    } finally {
      setRejectBusy(false)
    }
  }

  // 1. 加载骨架屏态
  if (isLoading) {
    return (
      <section data-workbench-state="loading" aria-busy="true" aria-label={copy.states.loadingTitle} className="min-w-0 space-y-6">
        <p role="status" className="sr-only">
          {copy.states.loadingTitle}
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <SkeletonTable rows={3} columns={6} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
      </section>
    )
  }

  // 2. 500 / 501 / 网络失败诚实重试态
  if (!grantsSnap || !workflowsSnap || grantsSnap.state === 'load_error' || workflowsSnap.state === 'load_error') {
    return (
      <section data-workbench-state="load_error" className="min-w-0">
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
            <Button type="button" variant="default" data-action="retry-load" onClick={handleRetryLoad} className="ui-press-primary min-h-11">
              {copy.states.retryLoad}
            </Button>
          </div>
        </div>
      </section>
    )
  }

  const isReadOnly = grantsSnap.state === 'forbidden' || workflowsSnap.state === 'forbidden' || grantsSnap.access.isReadOnly
  const canManageGrants = !isReadOnly && grantsSnap.access.canManageGrants
  const canSign = canManageGrants && grantsSnap.signingAvailable
  const canApproveWorkflows = !isReadOnly && grantsSnap.access.canApproveWorkflows
  const { autonomy, grants, firstReplyPolicy } = grantsSnap
  // No waiting window exists (D1-08: the receipt leaves at once), so say that instead of describing one.
  const firstReplyCopy =
    firstReplyPolicy.enabled || firstReplyPolicy.items.length ? copy.firstReplySection : { ...copy.firstReplySection, ...copy.firstReplySection.immediate }
  const { runs, approvals } = workflowsSnap

  const showDesktopTables = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopTableWrapperClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileCardsWrapperClass = viewportMode === 'mobile' ? 'space-y-3' : 'space-y-3 md:hidden'

  const formatGrantCountdown = (grant: NormalizedStandingGrant): string => {
    if (grant.status === 'revoked') return copy.grantsSection.countdown.revoked
    if (grant.status === 'expired') return copy.grantsSection.countdown.expired
    if (grant.remainingDays === null) return grant.capsNote ? copy.grantsSection.countdown.untilRevoked : copy.grantsSection.countdown.unknown
    if (grant.status === 'expiring_soon') {
      return applyTemplate(copy.grantsSection.countdown.expiringSoonDays, { days: Math.max(0, grant.remainingDays) })
    }
    return applyTemplate(copy.grantsSection.countdown.remainingDays, { days: Math.max(0, grant.remainingDays) })
  }

  return (
    <div data-workbench-state={isReadOnly ? 'forbidden' : 'ready'} className="min-w-0 space-y-6">
      <p aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </p>

      {/* 工作区脱敏短标识与合规留痕说明 */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
          <span>
            {copy.workspaceMeta.workspaceRefLabel}: <strong className="font-mono text-ink">{safeWorkspaceRef}</strong>
          </span>
          <span>
            {copy.workspaceMeta.operatorRefLabel}: <strong className="font-mono text-ink">{safeAccountRef}</strong>
          </span>
        </div>
        <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.workspaceMeta.auditRuleNotice}</p>
      </section>

      {/* 403 只读无权态提示卡（零写入口） */}
      {isReadOnly ? (
        <section className="rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-5">
          <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
            <span className="inline-flex rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-warn">{copy.states.forbiddenBadge}</span>
            <h2 className="type-h2 text-ink">{copy.states.forbiddenTitle}</h2>
            <p className="type-body text-ink-muted">{copy.states.forbiddenDescription}</p>
          </div>
        </section>
      ) : null}

      {/* 脱敏签署 / 续签 / 撤销 / 撤回 / 审批回执卡 */}
      {receipt ? (
        <section
          role="status"
          data-receipt-kind={receipt.kind}
          className="rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-ok">
                  <Icon name="check" size={14} />
                  <span>{copy.receipt.badge}</span>
                </span>
                <span className="type-caption font-mono text-ink">
                  {copy.receipt.refLabel}: {receipt.receiptShortRef}
                </span>
                <span className="type-caption font-mono text-ink-muted">
                  {copy.receipt.targetLabel}: {receipt.targetShortRef}
                </span>
              </div>
              <p className="type-body-strong text-ink">{copy.receipt.kinds[receipt.kind]}</p>
              <p className="type-caption text-ink-muted">
                {copy.receipt.timeLabel}: <ReaderTime value={formatUtcTimestamp(receipt.timestampIso, locale) ?? receipt.timestampIso} />
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-action="dismiss-receipt"
              onClick={() => setReceipt(null)}
              className="ui-press-outline min-h-11"
            >
              {copy.receipt.dismiss}
            </Button>
          </div>
        </section>
      ) : null}

      {inlineActionError ? (
        <div
          role="alert"
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 type-body text-danger [overflow-wrap:anywhere]"
        >
          {inlineActionError}
        </div>
      ) : null}

      {/* 分区 1：四档自主度分级与升级建议卡 */}
      <section data-section="autonomy-tiers" aria-labelledby="autonomy-section-heading" className="space-y-4">
        <div className="min-w-0 space-y-1">
          <h2 id="autonomy-section-heading" className="type-h2 text-ink">
            {copy.autonomy.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.autonomy.sectionSubtitle}</p>
        </div>

        <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {AUTONOMY_TIER_LIST.map((tier) => {
            const tierKey = `tier${String(tier)}` as keyof typeof copy.autonomy.tiers
            const tierCopy = copy.autonomy.tiers[tierKey]
            const isCurrent = autonomy.currentTier === tier
            return (
              <li
                key={tierKey}
                data-autonomy-tier={String(tier)}
                data-autonomy-current={isCurrent ? 'true' : 'false'}
                aria-current={isCurrent ? 'step' : undefined}
                className={cn(
                  'flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border p-4 shadow-[var(--shadow-card)]',
                  isCurrent ? 'border-brand bg-brand-soft' : 'border-line bg-surface',
                )}
              >
                <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={cn(
                        'inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold',
                        isCurrent ? 'bg-brand text-on-brand' : 'bg-surface-muted text-ink-muted',
                      )}
                    >
                      {tierCopy.badge}
                    </span>
                    {isCurrent ? <span className="type-caption font-medium text-brand">{copy.autonomy.currentBadge}</span> : null}
                  </div>
                  <h3 className="type-h3 text-ink">{tierCopy.title}</h3>
                  <p className="type-caption text-ink-muted">{tierCopy.description}</p>
                </div>
              </li>
            )
          })}
        </ol>

        {/* 自主度升级建议卡（附真实依据指标，未达门槛明确禁用并说明缺失指标） */}
        {grantsSnap.recommendationAvailable === false ? null : (
          <article
            data-testid="autonomy-upgrade-card"
            className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      'inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium',
                      autonomy.eligible ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
                    )}
                  >
                    {copy.autonomy.upgradeCard.badge}
                  </span>
                  {autonomy.recommendedTier !== null ? (
                    <span className="type-caption text-ink-muted">
                      {applyTemplate(copy.autonomy.upgradeCard.targetTierText, { tier: autonomy.recommendedTier })}
                    </span>
                  ) : null}
                </div>
                <h3 className="type-h3 text-ink">
                  {autonomy.recommendedTier === null
                    ? copy.autonomy.upgradeCard.maxTierReached
                    : autonomy.eligible
                      ? copy.autonomy.upgradeCard.titleEligible
                      : copy.autonomy.upgradeCard.titleBlocked}
                </h3>
                <p className="type-caption text-ink-muted">
                  {copy.autonomy.upgradeCard.recommendedScopeLabel}:{' '}
                  <strong className="text-ink">{copy.grantsSection.scopes[autonomy.recommendedScope]}</strong>
                </p>
              </div>

              {canSign && autonomy.recommendedTier !== null ? (
                <Button
                  type="button"
                  variant={autonomy.eligible ? 'default' : 'outline'}
                  disabled={!autonomy.eligible}
                  aria-describedby={!autonomy.eligible ? missingMetricsId : undefined}
                  data-action="upgrade-autonomy"
                  onClick={() => {
                    if (autonomy.eligible) handleOpenSignDialog(autonomy.recommendedScope)
                  }}
                  className={cn('min-h-11', autonomy.eligible ? 'ui-press-primary' : 'ui-press-outline')}
                >
                  {autonomy.eligible ? copy.autonomy.upgradeCard.ctaUpgrade : copy.autonomy.upgradeCard.ctaDisabled}
                </Button>
              ) : null}
            </div>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div data-metric="approval-rate" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
                <dt className="type-caption text-ink-muted">{copy.autonomy.upgradeCard.metrics.approvalRateLabel}</dt>
                <dd className="mt-1 type-h2 text-ink">
                  {autonomy.consecutiveApprovalRatePct !== null ? `${autonomy.consecutiveApprovalRatePct}%` : copy.autonomy.upgradeCard.metrics.pendingMetric}
                </dd>
                <p className="mt-0.5 type-caption text-ink-subtle">
                  {applyTemplate(copy.autonomy.upgradeCard.metrics.approvalRateTarget, { target: AUTONOMY_UPGRADE_THRESHOLDS.minApprovalRatePct })}
                </p>
              </div>

              <div data-metric="zero-interception-days" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
                <dt className="type-caption text-ink-muted">{copy.autonomy.upgradeCard.metrics.zeroInterceptionLabel}</dt>
                <dd className="mt-1 type-h2 text-ink">
                  {autonomy.zeroInterceptionDays !== null
                    ? applyTemplate(copy.autonomy.upgradeCard.metrics.daysValue, { days: autonomy.zeroInterceptionDays })
                    : copy.autonomy.upgradeCard.metrics.pendingMetric}
                </dd>
                <p className="mt-0.5 type-caption text-ink-subtle">
                  {applyTemplate(copy.autonomy.upgradeCard.metrics.zeroInterceptionTarget, { target: AUTONOMY_UPGRADE_THRESHOLDS.minZeroInterceptionDays })}
                </p>
              </div>

              <div data-metric="budget-headroom" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
                <dt className="type-caption text-ink-muted">{copy.autonomy.upgradeCard.metrics.budgetHeadroomLabel}</dt>
                <dd className="mt-1 type-h2 text-ink">
                  {autonomy.budgetHeadroomPct !== null ? `${autonomy.budgetHeadroomPct}%` : copy.autonomy.upgradeCard.metrics.pendingMetric}
                </dd>
                <p className="mt-0.5 type-caption text-ink-subtle">
                  {applyTemplate(copy.autonomy.upgradeCard.metrics.budgetHeadroomTarget, { target: AUTONOMY_UPGRADE_THRESHOLDS.minBudgetHeadroomPct })}
                </p>
              </div>
            </dl>

            {!autonomy.eligible && autonomy.missingMetrics.length > 0 ? (
              <div
                id={missingMetricsId}
                data-testid="autonomy-missing-metrics"
                className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
              >
                <p className="type-caption font-semibold text-warn">{copy.autonomy.upgradeCard.missingTitle}</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs text-ink">
                  {autonomy.missingMetrics.map((code) => (
                    <li key={code} className="[overflow-wrap:anywhere]">
                      {copy.autonomy.upgradeCard.missingReasons[code]}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </article>
        )}
      </section>

      {/* 分区 2：常设授权清单（签署向导、到期续签、撤销二次验证） */}
      <section data-section="standing-grants" aria-labelledby="standing-grants-heading" className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_16rem] space-y-1">
            <h2 id="standing-grants-heading" className="type-h2 text-ink">
              {copy.grantsSection.title}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.grantsSection.subtitle}</p>
          </div>
          {canSign ? (
            <Button
              type="button"
              variant="default"
              data-action="open-sign-grant"
              onClick={() => handleOpenSignDialog('social_publish')}
              className="ui-press-primary min-h-11"
            >
              {copy.grantsSection.signNewCta}
            </Button>
          ) : null}
          {canManageGrants && grantsSnap.faqSignable ? (
            <Button type="button" data-action="open-sign-faq" onClick={() => setFaqSignOpen(true)} className="ui-press-primary min-h-11">
              {copy.faqSign.open}
            </Button>
          ) : null}
        </div>

        {canManageGrants && !canSign ? (
          <p data-signing-unavailable="" className="type-body text-ink-muted [overflow-wrap:anywhere]">
            {copy.grantsSection.signElsewhere}{' '}
            <a href="/marketing/interactions" className="inline-flex min-h-11 items-center font-medium text-ink underline">
              {copy.grantsSection.signElsewhereLink}
            </a>
          </p>
        ) : null}

        {grants.length === 0 ? (
          <div data-empty-state="grants" className="rounded-[var(--radius-card)] border border-line bg-surface p-8 text-center shadow-[var(--shadow-card)]">
            <h3 className="type-h3 text-ink">{copy.grantsSection.emptyTitle}</h3>
            <p className="mx-auto mt-1.5 max-w-xl type-body text-ink-muted [overflow-wrap:anywhere]">{copy.grantsSection.emptyDescription}</p>
          </div>
        ) : (
          <>
            {showDesktopTables ? (
              <div
                className={cn(
                  desktopTableWrapperClass,
                  'overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]',
                )}
              >
                <table className="w-full min-w-0 border-collapse text-left text-sm">
                  <caption className="sr-only">{copy.grantsSection.tableCaption}</caption>
                  <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        {copy.grantsSection.columns.refAndScope}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.grantsSection.columns.channels}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.grantsSection.columns.limits}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.grantsSection.columns.validity}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.grantsSection.columns.signer}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.grantsSection.columns.status}
                      </th>
                      {canManageGrants ? (
                        <th scope="col" className="px-4 py-3 text-right">
                          {copy.grantsSection.columns.actions}
                        </th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {grants.map((grant) => (
                      <tr key={grant.shortRef} data-grant-row={grant.shortRef} className="align-top">
                        <td className="px-4 py-3.5 [overflow-wrap:anywhere]">
                          <p className="font-mono text-xs text-ink-subtle">{grant.shortRef}</p>
                          <p className="mt-0.5 font-medium text-ink">{copy.grantsSection.scopes[grant.scope]}</p>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap gap-1.5">
                            {grant.channels.map((ch) => (
                              <span key={ch} className="inline-flex rounded-full bg-surface-muted px-2.5 py-0.5 text-xs text-ink">
                                {copy.grantsSection.channels[ch]}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-xs text-ink [overflow-wrap:anywhere]">
                          {grant.capsNote ? (
                            <p className="font-medium">{grant.capsNote}</p>
                          ) : (
                            <>
                              <p className="font-medium">{applyTemplate(copy.grantsSection.limitsFormat.dailyCap, { count: grant.dailyLimit })}</p>
                              <p className="mt-0.5 text-ink-muted">
                                {applyTemplate(copy.grantsSection.limitsFormat.monthlyBudget, {
                                  budget: formatUsdAmount(grant.monthlyBudgetUsd, locale),
                                  used: formatUsdAmount(grant.usedBudgetUsd, locale),
                                })}
                              </p>
                            </>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-xs [overflow-wrap:anywhere]">
                          <p className="font-medium text-ink">{formatGrantCountdown(grant)}</p>
                          {grant.expiresAtIso ? (
                            <p className="mt-0.5 font-mono text-ink-muted">
                              <ReaderTime value={formatUtcTimestamp(grant.expiresAtIso, locale)} />
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3.5 text-xs [overflow-wrap:anywhere]">
                          <p className="font-medium text-ink">{grant.signerName}</p>
                          <p className="mt-0.5 font-mono text-ink-subtle">{grant.signerShortRef}</p>
                        </td>
                        <td className="px-4 py-3.5">
                          <span
                            data-grant-status={grant.status}
                            className={cn('inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium', grantStatusBadgeClass(grant.status))}
                          >
                            {copy.grantsSection.status[grant.status]}
                          </span>
                        </td>
                        {canManageGrants ? (
                          <td className="px-4 py-3.5 text-right">
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              {canSign && grant.status !== 'revoked' ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  data-action="open-renew-grant"
                                  onClick={() => handleOpenRenewDialog(grant)}
                                  className="ui-press-outline min-h-11"
                                >
                                  {copy.grantsSection.actions.renew}
                                </Button>
                              ) : null}
                              {grant.status === 'active' || grant.status === 'expiring_soon' ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  data-action="open-revoke-grant"
                                  onClick={() => {
                                    setRevokeServerError(null)
                                    setRevokeTargetGrant(grant)
                                  }}
                                  className="ui-press-outline min-h-11 text-danger"
                                >
                                  {copy.grantsSection.actions.revoke}
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {showMobileCards ? (
              <div className={mobileCardsWrapperClass}>
                {grants.map((grant) => (
                  <article
                    key={`m-${grant.shortRef}`}
                    data-mobile-grant-card={grant.shortRef}
                    className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <p className="font-mono text-xs text-ink-subtle">{grant.shortRef}</p>
                        <h3 className="type-h3 text-ink">{copy.grantsSection.scopes[grant.scope]}</h3>
                      </div>
                      <span
                        data-grant-status={grant.status}
                        className={cn('inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium', grantStatusBadgeClass(grant.status))}
                      >
                        {copy.grantsSection.status[grant.status]}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {grant.channels.map((ch) => (
                        <span key={ch} className="inline-flex rounded-full bg-surface-muted px-2.5 py-0.5 text-xs text-ink">
                          {copy.grantsSection.channels[ch]}
                        </span>
                      ))}
                    </div>

                    <div className="space-y-1 text-xs text-ink-muted [overflow-wrap:anywhere]">
                      <p className="font-medium text-ink">
                        {grant.capsNote ??
                          `${applyTemplate(copy.grantsSection.limitsFormat.dailyCap, { count: grant.dailyLimit })} · ${applyTemplate(
                            copy.grantsSection.limitsFormat.monthlyBudget,
                            { budget: formatUsdAmount(grant.monthlyBudgetUsd, locale), used: formatUsdAmount(grant.usedBudgetUsd, locale) },
                          )}`}
                      </p>
                      <p>
                        {formatGrantCountdown(grant)}
                        <ReaderTime value={grant.expiresAtIso ? ` (${formatUtcTimestamp(grant.expiresAtIso, locale)})` : ''} />
                      </p>
                      <p>
                        {copy.grantsSection.columns.signer}: {grant.signerName} ({grant.signerShortRef})
                      </p>
                    </div>

                    {canManageGrants ? (
                      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                        {canSign && grant.status !== 'revoked' ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-action="open-renew-grant"
                            onClick={() => handleOpenRenewDialog(grant)}
                            className="ui-press-outline min-h-11 flex-1"
                          >
                            {copy.grantsSection.actions.renew}
                          </Button>
                        ) : null}
                        {grant.status === 'active' || grant.status === 'expiring_soon' ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-action="open-revoke-grant"
                            onClick={() => {
                              setRevokeServerError(null)
                              setRevokeTargetGrant(grant)
                            }}
                            className="ui-press-outline min-h-11 flex-1 text-danger"
                          >
                            {copy.grantsSection.actions.revoke}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            ) : null}
          </>
        )}
      </section>

      {/* 分区 3：询盘首封自动回复撤销时间窗核对与一键撤回 */}
      <section data-section="first-reply-window" aria-labelledby="first-reply-window-heading" className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="first-reply-window-heading" className="type-h2 text-ink">
              {firstReplyCopy.title}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{firstReplyCopy.subtitle}</p>
          </div>
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium',
              firstReplyPolicy.enabled ? 'bg-info-soft text-info' : 'bg-surface-muted text-ink-muted',
            )}
          >
            <Icon name="clock" size={14} />
            <span>
              {firstReplyPolicy.enabled
                ? applyTemplate(copy.firstReplySection.policyEnabledBadge, { minutes: firstReplyPolicy.windowMinutes })
                : firstReplyCopy.policyDisabledBadge}
            </span>
          </span>
        </div>

        {firstReplyPolicy.items.length === 0 ? (
          <div
            data-empty-state="first-replies"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-6 text-center shadow-[var(--shadow-card)]"
          >
            <h3 className="type-h3 text-ink">{firstReplyCopy.emptyTitle}</h3>
            <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{firstReplyCopy.emptyDescription}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {firstReplyPolicy.items.map((item) => {
              const canWithdrawNow = item.status === 'buffered' && item.remainingSeconds > 0
              const mins = Math.floor(item.remainingSeconds / 60)
              const secs = item.remainingSeconds % 60
              const isBusy = withdrawingReplyId === item.id

              return (
                <article
                  key={item.shortRef}
                  data-first-reply-status={item.status}
                  className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
                >
                  <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-ink-subtle">
                        {item.shortRef} · {item.inquiryShortRef}
                      </span>
                      <span
                        className={cn(
                          'inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium',
                          item.status === 'withdrawn'
                            ? 'bg-warn-soft text-warn'
                            : canWithdrawNow
                              ? 'bg-info-soft text-info'
                              : 'bg-surface-muted text-ink-muted',
                        )}
                      >
                        {item.status === 'withdrawn'
                          ? copy.firstReplySection.withdrawnText
                          : canWithdrawNow
                            ? applyTemplate(copy.firstReplySection.remainingWindowText, { minutes: mins, seconds: secs })
                            : copy.firstReplySection.windowClosedText}
                      </span>
                    </div>
                    <h3 className="type-h3 text-ink">{item.buyerLabel}</h3>
                    <p className="type-caption text-ink-muted">{item.subjectSummary}</p>
                  </div>

                  {canManageGrants ? (
                    <div className="flex items-center justify-end border-t border-line pt-3">
                      <Button
                        type="button"
                        variant={canWithdrawNow ? 'outline' : 'secondary'}
                        size="sm"
                        disabled={!canWithdrawNow || isBusy}
                        aria-busy={isBusy ? 'true' : undefined}
                        data-action="withdraw-first-reply"
                        onClick={() => {
                          if (canWithdrawNow) void handleWithdrawFirstReply(item.id, item.shortRef)
                        }}
                        className="ui-press-outline min-h-11"
                      >
                        {item.status === 'withdrawn'
                          ? copy.firstReplySection.withdrawnCta
                          : canWithdrawNow
                            ? copy.firstReplySection.withdrawCta
                            : copy.firstReplySection.windowExpiredCta}
                      </Button>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* 分区 4：运行中工作流与人工待审批队列 */}
      <section data-section="workflows-and-approvals" className="space-y-6">
        <div data-subsection="workflow-runs" className="space-y-4">
          <div className="min-w-0 space-y-1">
            <h2 className="type-h2 text-ink">{copy.workflowsSection.runsTitle}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.workflowsSection.runsSubtitle}</p>
          </div>

          {runs.length === 0 ? (
            <div
              data-empty-state="workflow-runs"
              className="rounded-[var(--radius-card)] border border-line bg-surface p-6 text-center shadow-[var(--shadow-card)]"
            >
              <h3 className="type-h3 text-ink">{copy.workflowsSection.runsEmptyTitle}</h3>
              <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{copy.workflowsSection.runsEmptyDescription}</p>
            </div>
          ) : (
            <>
              {showDesktopTables ? (
                <div
                  className={cn(
                    desktopTableWrapperClass,
                    'overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]',
                  )}
                >
                  <table className="w-full min-w-0 border-collapse text-left text-sm">
                    <caption className="sr-only">{copy.workflowsSection.runsTableCaption}</caption>
                    <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                      <tr>
                        <th scope="col" className="px-4 py-3">
                          {copy.workflowsSection.runsColumns.workflow}
                        </th>
                        <th scope="col" className="px-4 py-3">
                          {copy.workflowsSection.runsColumns.grantBasis}
                        </th>
                        <th scope="col" className="px-4 py-3">
                          {copy.workflowsSection.runsColumns.currentStep}
                        </th>
                        <th scope="col" className="px-4 py-3">
                          {copy.workflowsSection.runsColumns.status}
                        </th>
                        <th scope="col" className="px-4 py-3">
                          {copy.workflowsSection.runsColumns.updatedAt}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {runs.map((run) => (
                        <tr key={run.shortRef} data-workflow-run-row={run.shortRef} className="align-top">
                          <td className="px-4 py-3.5 [overflow-wrap:anywhere]">
                            <p className="font-mono text-xs text-ink-subtle">{run.shortRef}</p>
                            <p className="mt-0.5 font-medium text-ink">{run.workflowName}</p>
                          </td>
                          <td className="px-4 py-3.5 text-xs [overflow-wrap:anywhere]">
                            {run.grantShortRef ? (
                              <span className="font-mono font-medium text-ink">{run.grantShortRef}</span>
                            ) : (
                              <span className="text-ink-muted">{copy.workflowsSection.manualTriggerLabel}</span>
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-xs [overflow-wrap:anywhere]">
                            <p className="font-medium text-ink">
                              {applyTemplate(copy.workflowsSection.stepProgress, { current: run.stepIndex, total: run.totalSteps })}
                            </p>
                            <p className="mt-0.5 text-ink-muted">{run.currentStepLabel}</p>
                          </td>
                          <td className="px-4 py-3.5">
                            <span className={cn('inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium', workflowStatusBadgeClass(run.status))}>
                              {copy.workflowsSection.runStatus[run.status]}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 font-mono text-xs text-ink-muted">
                            <ReaderTime value={formatUtcTimestamp(run.updatedAtIso, locale) ?? '—'} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              {showMobileCards ? (
                <div className={mobileCardsWrapperClass}>
                  {runs.map((run) => (
                    <article
                      key={`m-run-${run.shortRef}`}
                      data-mobile-workflow-card={run.shortRef}
                      className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          <p className="font-mono text-xs text-ink-subtle">{run.shortRef}</p>
                          <h3 className="type-h3 text-ink">{run.workflowName}</h3>
                        </div>
                        <span className={cn('inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium', workflowStatusBadgeClass(run.status))}>
                          {copy.workflowsSection.runStatus[run.status]}
                        </span>
                      </div>
                      <p className="text-xs font-medium text-ink [overflow-wrap:anywhere]">
                        {applyTemplate(copy.workflowsSection.stepProgress, { current: run.stepIndex, total: run.totalSteps })} · {run.currentStepLabel}
                      </p>
                      <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                        {copy.workflowsSection.runsColumns.grantBasis}: {run.grantShortRef ?? copy.workflowsSection.manualTriggerLabel}
                      </p>
                    </article>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* 人工待审批队列 */}
        <section data-subsection="approval-queue" aria-labelledby="approval-queue-heading" className="space-y-4">
          <div className="min-w-0 space-y-1">
            <h2 id="approval-queue-heading" className="type-h2 text-ink">
              {copy.workflowsSection.approvalsTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.workflowsSection.approvalsSubtitle}</p>
          </div>

          {approvals.length === 0 ? (
            <div
              data-empty-state="approval-queue"
              className="rounded-[var(--radius-card)] border border-line bg-surface p-8 text-center shadow-[var(--shadow-card)]"
            >
              <h3 className="type-h3 text-ink">{copy.workflowsSection.approvalsEmptyTitle}</h3>
              <p className="mx-auto mt-1.5 max-w-xl type-body text-ink-muted [overflow-wrap:anywhere]">{copy.workflowsSection.approvalsEmptyDescription}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {approvals.map((approval) => {
                const isApproving = approvingId === approval.id
                return (
                  <article
                    key={approval.shortRef}
                    data-approval-card={approval.shortRef}
                    className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                  >
                    <div className="min-w-0 space-y-2.5 [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs text-ink-subtle">
                          {approval.shortRef} · {approval.workflowRunShortRef}
                        </span>
                        {approval.submittedAtIso ? (
                          <span className="font-mono text-xs text-ink-muted">
                            {copy.workflowsSection.submittedAtLabel}: <ReaderTime value={formatUtcTimestamp(approval.submittedAtIso, locale)} />
                          </span>
                        ) : null}
                      </div>

                      <h3 className="type-h3 text-ink">{approval.actionTitle}</h3>

                      <dl className="space-y-1 text-xs">
                        <div>
                          <dt className="inline font-medium text-ink-muted">{copy.workflowsSection.triggerReasonLabel}: </dt>
                          <dd className="inline text-warn">{approval.triggerReason}</dd>
                        </div>
                        <div>
                          <dt className="inline font-medium text-ink-muted">{copy.workflowsSection.impactLabel}: </dt>
                          <dd className="inline text-ink">{approval.impactSummary}</dd>
                        </div>
                        <div>
                          <dt className="inline font-medium text-ink-muted">{copy.workflowsSection.requestedByLabel}: </dt>
                          <dd className="inline text-ink">{approval.requestedByLabel}</dd>
                        </div>
                      </dl>
                    </div>

                    {canApproveWorkflows ? (
                      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3.5">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={isApproving}
                          data-action="open-reject-workflow"
                          onClick={() => {
                            setRejectServerError(null)
                            setRejectTargetApproval(approval)
                          }}
                          className="ui-press-outline min-h-11 text-danger"
                        >
                          {copy.workflowsSection.rejectCta}
                        </Button>
                        <Button
                          type="button"
                          variant="default"
                          disabled={isApproving}
                          aria-busy={isApproving ? 'true' : undefined}
                          data-action="approve-workflow"
                          onClick={() => void handleApproveWorkflow(approval)}
                          className="ui-press-primary min-h-11"
                        >
                          {isApproving ? copy.workflowsSection.approvingCta : copy.workflowsSection.approveCta}
                        </Button>
                      </div>
                    ) : null}
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </section>

      {/* 原生 <dialog> 模态框集合 */}
      <GrantSignOrRenewDialog
        open={signDialogOpen}
        intent={signIntent}
        targetGrant={renewTargetGrant}
        defaultScope={signDefaultScope}
        copy={copy}
        busy={signBusy}
        locked={signLocked}
        serverError={signServerError}
        viewportMode={viewportMode}
        onClose={() => {
          setSignDialogOpen(false)
          setSignServerError(null)
        }}
        onClearServerError={() => setSignServerError(null)}
        onSubmitValidated={handleSubmitSignOrRenew}
      />

      {faqSignOpen ? (
        <FaqGrantSignDialog
          copy={copy.faqSign}
          codeRequired={grantsSnap.stepUpRequired}
          onClose={() => setFaqSignOpen(false)}
          onSigned={() => {
            setFaqSignOpen(false)
            void loadWorkspaceData(scopeKey)
          }}
        />
      ) : null}

      <GrantRevokeStepUpDialog
        open={Boolean(revokeTargetGrant)}
        grant={revokeTargetGrant}
        locale={locale}
        copy={copy}
        busy={revokeBusy}
        locked={revokeLocked}
        codeRequired={grantsSnap.stepUpRequired}
        serverError={revokeServerError}
        viewportMode={viewportMode}
        onClose={() => {
          setRevokeTargetGrant(null)
          setRevokeServerError(null)
        }}
        onClearServerError={() => setRevokeServerError(null)}
        onConfirmRevoke={handleConfirmRevoke}
      />

      <WorkflowRejectDialog
        open={Boolean(rejectTargetApproval)}
        approval={rejectTargetApproval}
        copy={copy}
        busy={rejectBusy}
        serverError={rejectServerError}
        viewportMode={viewportMode}
        onClose={() => {
          setRejectTargetApproval(null)
          setRejectServerError(null)
        }}
        onClearServerError={() => setRejectServerError(null)}
        onConfirmReject={handleConfirmRejectWorkflow}
      />
    </div>
  )
}
