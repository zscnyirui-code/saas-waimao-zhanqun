'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApprovalDecisionDialog, type DecisionDialogMode } from './approval-decision-dialog'
import { type ApprovalDecisionReceipt, ApprovalQueueSection, type QueueViewState } from './approval-queue-section'
import {
  type ApprovalQueueItem,
  type ApprovalsWorkspaceSnapshot,
  buildApprovalDecisionUrl,
  buildStandbyApprovalsWorkspace,
  type CategoryFilterValue,
  filterPendingApprovals,
  formatUtcTimestamp,
  parseApprovalsWorkspacePayload,
  type RiskFilterValue,
  scrubUuidText,
} from './automation-approvals-model'
import { AutonomyGrantsSummarySection } from './autonomy-grants-summary-section'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export interface AutomationApprovalsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly referenceNowIso?: string
  readonly initialSnapshot?: unknown
}

export function AutomationApprovalsWorkbench({ locale, referenceNowIso, initialSnapshot }: AutomationApprovalsWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN

  const initialParsed = useMemo(() => {
    if (!initialSnapshot) return null
    return parseApprovalsWorkspacePayload({
      workflowsPayload: initialSnapshot,
      grantsPayload: initialSnapshot,
    })
  }, [initialSnapshot])

  const fallbackWorkspace = useMemo(() => buildStandbyApprovalsWorkspace(locale), [locale])

  const [snapshot, setSnapshot] = useState<ApprovalsWorkspaceSnapshot>(() =>
    initialParsed ? initialParsed.snapshot : parseApprovalsWorkspacePayload({ workflowsPayload: {}, grantsPayload: {} }).snapshot,
  )
  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'error'>(initialParsed ? 'ready' : 'loading')
  const [backendMode, setBackendMode] = useState<'live' | 'standby'>('live')
  const [riskFilter, setRiskFilter] = useState<RiskFilterValue>('ALL')
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilterValue>('ALL')

  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<DecisionDialogMode | null>(null)
  const [dialogTarget, setDialogTarget] = useState<ApprovalQueueItem | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  // 批准报价后买家链接只返回这一次
  const [buyerLink, setBuyerLink] = useState<string | null>(null)
  const [receipts, setReceipts] = useState<readonly ApprovalDecisionReceipt[]>([])
  const [statusBanner, setStatusBanner] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)

  const targetIdMapRef = useRef<Readonly<Record<string, string>>>(initialParsed ? initialParsed.targetIdByRef : fallbackWorkspace.targetIdByRef)
  const requestSeqRef = useRef(0)

  // the countdowns' clock: fixed by referenceNowIso, otherwise the browser's, moved on each minute
  const fixedNowMs = referenceNowIso ? Date.parse(referenceNowIso) : Number.NaN
  const [clockMs, setClockMs] = useState(() => Date.now())
  const referenceNowMs = Number.isNaN(fixedNowMs) ? clockMs : fixedNowMs
  useEffect(() => {
    const timer = window.setInterval(() => setClockMs(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const loadWorkspace = useCallback(async () => {
    const seq = ++requestSeqRef.current
    setLoadStatus('loading')

    try {
      const [wfRes, grRes] = await Promise.all([
        fetch('/api/merchant/workflows/runs', { cache: 'no-store' }),
        fetch('/api/merchant/automation/grants', { cache: 'no-store' }),
      ])

      if (seq !== requestSeqRef.current) return

      // 两个接口均返回 404 时，后端尚未挂载该路由：进入诚实待接入兜底态，零伪造上线运行状态
      if (wfRes.status === 404 && grRes.status === 404) {
        const standby = buildStandbyApprovalsWorkspace(locale)
        targetIdMapRef.current = standby.targetIdByRef
        setSnapshot(standby.snapshot)
        setBackendMode('standby')
        setLoadStatus('ready')
        return
      }

      if (!wfRes.ok) {
        setLoadStatus('error')
        return
      }

      const wfPayload = (await wfRes.json()) as unknown
      const grPayload = grRes.ok ? ((await grRes.json()) as unknown) : {}

      if (seq !== requestSeqRef.current) return

      const parsed = parseApprovalsWorkspacePayload({
        workflowsPayload: wfPayload,
        grantsPayload: grPayload,
      })
      targetIdMapRef.current = parsed.targetIdByRef
      setSnapshot(parsed.snapshot)
      setBackendMode(grRes.status === 404 ? 'standby' : 'live')
      setLoadStatus('ready')
    } catch {
      if (seq !== requestSeqRef.current) return
      setLoadStatus('error')
    }
  }, [locale])

  useEffect(() => {
    if (initialParsed) return
    void loadWorkspace()
  }, [initialParsed, loadWorkspace])

  const pendingApprovals = useMemo(() => snapshot.approvals.filter((item) => item.status === 'PENDING'), [snapshot.approvals])

  const visibleApprovals = useMemo(
    () => filterPendingApprovals(snapshot.approvals, { risk: riskFilter, category: categoryFilter }),
    [snapshot.approvals, riskFilter, categoryFilter],
  )

  const queueState: QueueViewState = useMemo(() => {
    if (loadStatus === 'loading') return 'loading'
    if (loadStatus === 'error') return 'error'
    if (pendingApprovals.length === 0) return 'empty'
    if (visibleApprovals.length === 0) return 'filtered-empty'
    return 'ready'
  }, [loadStatus, pendingApprovals.length, visibleApprovals.length])

  function handleOpenDialog(mode: DecisionDialogMode, item: ApprovalQueueItem) {
    setSubmitError(null)
    setRefusal(null)
    setDialogMode(mode)
    setDialogTarget(item)
    setDialogOpen(true)
  }

  function handleCancelDialog() {
    if (submitting) return
    setDialogOpen(false)
    setSubmitError(null)
  }

  async function handleConfirmDecision(payload: { readonly decision: DecisionDialogMode; readonly reason: string; readonly scopeAcknowledged: boolean }) {
    if (!dialogTarget || submitting) return
    const targetRef = dialogTarget.refCode
    const rawId = targetIdMapRef.current[targetRef] ?? targetRef
    const endpoint = buildApprovalDecisionUrl(rawId)

    if (!endpoint) {
      setSubmitError(copy.dialog.submitFailedError)
      return
    }

    setSubmitting(true)
    setSubmitError(null)

    const requestBody =
      payload.decision === 'REJECT'
        ? { decision: 'REJECT' as const, reason: payload.reason }
        : { decision: 'APPROVE' as const, scopeAcknowledged: payload.scopeAcknowledged }

    try {
      let persisted = true
      if (backendMode === 'standby') {
        persisted = false
      } else {
        const res = await fetch(endpoint, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        })
        if (res.status === 404) {
          persisted = false
          setBackendMode('standby')
        } else if (!res.ok) {
          const refused = (await res.json().catch(() => null)) as { reason?: unknown } | null
          if (res.status === 409 && dialogTarget.quote) {
            // what was shown is no longer what waits
            setDialogOpen(false)
            setRefusal(copy.dialog.changed)
            void loadWorkspace()
          } else {
            setSubmitError(refused?.reason === 'expired_validity' ? copy.dialog.expiredValidity : copy.dialog.submitFailedError)
          }
          return
        }
        const url = res.ok ? ((await res.json().catch(() => null)) as { buyerViewUrl?: unknown } | null)?.buyerViewUrl : null
        setBuyerLink(typeof url === 'string' ? url : null)
      }

      const nextStatus = payload.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED'
      const safeReason = payload.decision === 'REJECT' ? scrubUuidText(payload.reason) : null
      // the server's answer carries no decision time
      const nowUtc = formatUtcTimestamp(new Date(Number.isNaN(fixedNowMs) ? Date.now() : fixedNowMs).toISOString()) ?? 'UTC'

      setSnapshot((prev) => ({
        ...prev,
        approvals: prev.approvals.map((item) => (item.refCode === targetRef ? { ...item, status: nextStatus } : item)),
      }))

      setReceipts((prev) => [
        {
          key: `${targetRef}-${prev.length + 1}`,
          refCode: targetRef,
          title: dialogTarget.title,
          decision: nextStatus,
          reason: safeReason,
          persisted,
          decidedAtUtc: nowUtc,
        },
        ...prev,
      ])

      setStatusBanner(
        `${nextStatus === 'APPROVED' ? copy.receipts.statusBannerApproved : copy.receipts.statusBannerRejected}${targetRef} · ${dialogTarget.title}`,
      )
      setDialogOpen(false)
    } catch {
      setSubmitError(copy.dialog.submitFailedError)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      {backendMode === 'standby' ? (
        <div role="note" data-backend-connection="standby" className="space-y-1.5 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4">
          <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 font-semibold text-info">
            {copy.standbyBanner.badge}
          </span>
          <p className="type-body-strong text-ink">{copy.standbyBanner.title}</p>
          <p className="type-caption text-ink-muted">{copy.standbyBanner.description}</p>
        </div>
      ) : null}

      {statusBanner ? (
        <p
          role="status"
          data-approvals-live-status=""
          className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
        >
          {statusBanner}
        </p>
      ) : null}

      {refusal ? (
        <p
          role="alert"
          data-approvals-refusal=""
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          {refusal}
        </p>
      ) : null}

      {buyerLink ? (
        <p role="status" data-buyer-link="" className="type-body text-ink [overflow-wrap:anywhere]">
          {copy.receipts.buyerLink}{' '}
          <a href={buyerLink} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center underline">
            {buyerLink}
          </a>
          <span className="block text-ink-muted">{copy.receipts.buyerLinkPassOn}</span>
        </p>
      ) : null}

      <ApprovalQueueSection
        copy={copy}
        queueState={queueState}
        visibleApprovals={visibleApprovals}
        totalPendingCount={pendingApprovals.length}
        riskFilter={riskFilter}
        categoryFilter={categoryFilter}
        referenceNowMs={referenceNowMs}
        runs={snapshot.runs}
        receipts={receipts}
        onRiskFilterChange={setRiskFilter}
        onCategoryFilterChange={setCategoryFilter}
        onResetFilters={() => {
          setRiskFilter('ALL')
          setCategoryFilter('ALL')
        }}
        onRetryLoad={() => {
          void loadWorkspace()
        }}
        onOpenApprove={(item) => handleOpenDialog('APPROVE', item)}
        onOpenReject={(item) => handleOpenDialog('REJECT', item)}
      />

      <AutonomyGrantsSummarySection copy={copy} autonomy={snapshot.autonomy} grants={snapshot.grants} />

      <ApprovalDecisionDialog
        copy={copy}
        open={dialogOpen}
        mode={dialogMode}
        target={dialogTarget}
        submitting={submitting}
        submitError={submitError}
        onCancel={handleCancelDialog}
        onConfirm={(payload) => {
          void handleConfirmDecision(payload)
        }}
      />
    </div>
  )
}
