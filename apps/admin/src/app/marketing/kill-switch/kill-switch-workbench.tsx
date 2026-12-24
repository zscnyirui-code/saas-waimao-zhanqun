'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { KillSwitchStatusBanner } from './kill-switch-banner'
import { KillSwitchPauseConfirmDialog, KillSwitchResumeConfirmDialog } from './kill-switch-confirm-dialog'
import { killSwitchCopy } from './kill-switch-copy'
import {
  AUTOMATION_KILL_SWITCH_API_ENDPOINTS,
  canManageKillSwitch,
  computePauseImpactPreview,
  createKillSwitchIdempotencyKey,
  EMPTY_QUEUE_COUNTS,
  formatKillSwitchTimestamp,
  KILL_SWITCH_SCOPES,
  type KillSwitchAccountSummary,
  type KillSwitchScope,
  type KillSwitchStatusSnapshot,
  parseKillSwitchStatusResponse,
  parsePauseMutationResponse,
  parseResumeMutationResponse,
} from './kill-switch-model'

export interface KillSwitchWorkbenchProps {
  /** Server-backed page: name and count only what the switch stops. */
  readonly live?: boolean
  readonly locale: EnabledAdminLocale
  readonly accountSummary: KillSwitchAccountSummary
  readonly initialSnapshot?: KillSwitchStatusSnapshot
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface FailureBannerState {
  readonly reasons: readonly string[]
}

interface ResumedReceiptState {
  readonly resumedAtIso: string
  readonly restoredCount: number
  readonly skippedWithdrawnCount: number
}

function makeDefaultSnapshot(accountSummary: KillSwitchAccountSummary): KillSwitchStatusSnapshot {
  return {
    status: 'ready',
    actorRole: accountSummary.actorRole,
    paused: false,
    activeScope: null,
    queueCounts: EMPTY_QUEUE_COUNTS,
    activeReceipt: null,
  }
}

/** The bare error code is not a reason a merchant can read. */
function readableReasons(reasons: readonly string[], fallback: string): string[] {
  const readable = reasons.filter((reason) => reason !== 'conflict')
  return readable.length > 0 ? readable : [fallback]
}

export function KillSwitchWorkbench({
  locale,
  accountSummary,
  initialSnapshot,
  autoFetch = true,
  viewportMode = 'auto',
  live = false,
}: KillSwitchWorkbenchProps) {
  const copy = killSwitchCopy(locale, live)
  const scopeSectionHeadingId = useId()
  const previewSectionHeadingId = useId()

  const [snapshot, setSnapshot] = useState<KillSwitchStatusSnapshot>(() => initialSnapshot ?? makeDefaultSnapshot(accountSummary))
  const [selectedScope, setSelectedScope] = useState<KillSwitchScope>(() => initialSnapshot?.activeScope ?? 'social_dispatch')
  const [loadingStatus, setLoadingStatus] = useState(false)
  const [pauseDialogOpen, setPauseDialogOpen] = useState(false)
  const [resumeDialogOpen, setResumeDialogOpen] = useState(false)
  const [submittingAction, setSubmittingAction] = useState<'pause' | 'resume' | null>(null)
  const [pauseFailure, setPauseFailure] = useState<FailureBannerState | null>(null)
  const [resumeFailure, setResumeFailure] = useState<FailureBannerState | null>(null)
  const [resumedReceipt, setResumedReceipt] = useState<ResumedReceiptState | null>(null)

  const inFlightRef = useRef(false)
  const requestSeqRef = useRef(0)

  const effectiveRole = snapshot.status === 'forbidden' || accountSummary.actorRole === 'viewer' ? 'viewer' : snapshot.actorRole
  const canManage = snapshot.status !== 'forbidden' && canManageKillSwitch(effectiveRole)
  const isAuthoritativelyPaused = snapshot.paused === true && snapshot.activeScope !== null

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true)
    try {
      const response = await fetch(AUTOMATION_KILL_SWITCH_API_ENDPOINTS.status, {
        method: 'GET',
        headers: { accept: 'application/json' },
      })
      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      const parsed = parseKillSwitchStatusResponse(response.status, payload, accountSummary.actorRole)
      setSnapshot(parsed)
      if (parsed.activeScope) {
        setSelectedScope(parsed.activeScope)
      }
    } catch {
      setSnapshot((prev) => ({
        ...prev,
        status: 'load_error',
        paused: false,
        activeScope: null,
        activeReceipt: null,
      }))
    } finally {
      setLoadingStatus(false)
    }
  }, [accountSummary.actorRole])

  useEffect(() => {
    if (!autoFetch) return
    void loadStatus()
  }, [autoFetch, loadStatus])

  const executePauseRequest = useCallback(
    async (targetScope: KillSwitchScope) => {
      if (!canManage || inFlightRef.current) return
      inFlightRef.current = true
      setSubmittingAction('pause')

      requestSeqRef.current += 1
      const idempotencyKey = createKillSwitchIdempotencyKey('pause', targetScope, `${Date.now()}-${requestSeqRef.current}`)

      try {
        const response = await fetch(AUTOMATION_KILL_SWITCH_API_ENDPOINTS.pause, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            scope: targetScope,
            idempotencyKey,
          }),
        })

        let payload: unknown = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }

        const outcome = parsePauseMutationResponse(response.status, payload, targetScope, snapshot.queueCounts)
        setPauseDialogOpen(false)

        if (outcome.outcome === 'forbidden') {
          setPauseFailure(null)
          setSnapshot((prev) => ({
            ...prev,
            status: 'forbidden',
            actorRole: 'viewer',
          }))
          return
        }

        if (outcome.outcome === 'not_paused') {
          // 硬性验收规则 1：失败或未生效时绝不显示已暂停或顶栏横幅，必须展示「本次未暂停」及服务端具体原因
          setSnapshot((prev) => ({
            ...prev,
            paused: false,
            activeScope: null,
            activeReceipt: null,
          }))
          setPauseFailure({
            reasons: readableReasons(outcome.reasons, copy.pauseFailure.defaultReason),
          })
          return
        }

        setPauseFailure(null)
        setResumeFailure(null)
        setResumedReceipt(null)
        setSelectedScope(outcome.receipt.activeScope)
        setSnapshot((prev) => ({
          ...prev,
          status: 'ready',
          paused: true,
          activeScope: outcome.receipt.activeScope,
          queueCounts: outcome.queueCounts,
          activeReceipt: outcome.receipt,
        }))
      } catch {
        setPauseDialogOpen(false)
        setSnapshot((prev) => ({
          ...prev,
          paused: false,
          activeScope: null,
          activeReceipt: null,
        }))
        setPauseFailure({
          reasons: [copy.pauseFailure.defaultReason],
        })
      } finally {
        inFlightRef.current = false
        setSubmittingAction(null)
      }
    },
    [canManage, copy.pauseFailure.defaultReason, snapshot.queueCounts],
  )

  const executeResumeRequest = useCallback(async () => {
    const activeScope = snapshot.activeScope
    if (!canManage || !activeScope || inFlightRef.current) return
    inFlightRef.current = true
    setSubmittingAction('resume')

    requestSeqRef.current += 1
    const idempotencyKey = createKillSwitchIdempotencyKey('resume', activeScope, `${Date.now()}-${requestSeqRef.current}`)

    try {
      const response = await fetch(AUTOMATION_KILL_SWITCH_API_ENDPOINTS.resume, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          scope: activeScope,
          idempotencyKey,
        }),
      })

      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }

      const outcome = parseResumeMutationResponse(response.status, payload, snapshot.queueCounts)
      setResumeDialogOpen(false)

      if (outcome.outcome === 'forbidden') {
        setResumeFailure(null)
        setSnapshot((prev) => ({
          ...prev,
          status: 'forbidden',
          actorRole: 'viewer',
        }))
        return
      }

      if (outcome.outcome === 'not_resumed') {
        // 恢复失败时严格保留已暂停原状态与顶栏横幅，展示具体失败原因
        setResumeFailure({
          reasons: readableReasons(outcome.reasons, copy.resumeFailure.defaultReason),
        })
        return
      }

      setResumeFailure(null)
      setPauseFailure(null)
      setResumedReceipt({
        resumedAtIso: outcome.resumedAtIso,
        restoredCount: outcome.restoredCount,
        skippedWithdrawnCount: outcome.skippedWithdrawnCount,
      })
      setSnapshot((prev) => ({
        ...prev,
        status: 'ready',
        paused: false,
        activeScope: null,
        queueCounts: outcome.queueCounts,
        activeReceipt: null,
      }))
    } catch {
      setResumeDialogOpen(false)
      setResumeFailure({
        reasons: [copy.resumeFailure.defaultReason],
      })
    } finally {
      inFlightRef.current = false
      setSubmittingAction(null)
    }
  }, [canManage, copy.resumeFailure.defaultReason, snapshot.activeScope, snapshot.queueCounts])

  const impactPreview = computePauseImpactPreview(snapshot.queueCounts, selectedScope)
  const statusBadgeKey = isAuthoritativelyPaused ? 'paused' : snapshot.status === 'ready' ? 'running' : snapshot.status

  const pausedAtFormatted = snapshot.activeReceipt ? formatKillSwitchTimestamp(snapshot.activeReceipt.pausedAtIso, locale) : null

  const resumableCount =
    snapshot.activeReceipt?.resumableCount ??
    (snapshot.activeScope === 'all_automation'
      ? snapshot.queueCounts.socialPendingCount + snapshot.queueCounts.followUpScheduledCount + snapshot.queueCounts.weeklyReportScheduledCount
      : snapshot.queueCounts.socialPendingCount)

  const withdrawnCount = snapshot.activeReceipt?.withdrawnDuringPauseCount ?? snapshot.queueCounts.withdrawnDuringPauseCount

  return (
    <div data-kill-switch-workbench="true" data-viewport-mode={viewportMode} className="w-full min-w-0 space-y-5">
      {/* 顶栏常驻「自动化已暂停」横幅：仅服务端权威已暂停时挂载 */}
      <KillSwitchStatusBanner
        live={live}
        locale={locale}
        paused={isAuthoritativelyPaused}
        activeScope={snapshot.activeScope}
        pausedAtFormatted={pausedAtFormatted}
        frozenTotalCount={snapshot.activeReceipt?.frozenTotalCount}
        canManage={canManage}
        busy={submittingAction !== null}
        onRequestResume={() => {
          if (!canManage || submittingAction !== null) return
          setResumeDialogOpen(true)
        }}
      />

      {/* 工作区身份脱敏摘要与权威运行状态徽标 */}
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-xs text-ink-muted">
            <span
              data-automation-status={statusBadgeKey}
              className={cn(
                'inline-flex items-center rounded-[var(--radius-pill)] px-3 py-1 text-xs font-semibold',
                isAuthoritativelyPaused
                  ? 'bg-warn-soft text-warn'
                  : statusBadgeKey === 'running'
                    ? 'bg-ok-soft text-ok'
                    : statusBadgeKey === 'load_error'
                      ? 'bg-danger-soft text-danger'
                      : 'bg-surface-muted text-ink-muted',
              )}
            >
              {copy.workspaceBar.statusBadges[statusBadgeKey]}
            </span>
            <span className="[overflow-wrap:anywhere]">
              {copy.workspaceBar.workspaceLabel}: <strong className="font-mono text-ink">{accountSummary.workspaceShortRef}</strong>
            </span>
            <span className="[overflow-wrap:anywhere]">
              {copy.workspaceBar.operatorLabel}: <strong className="font-mono text-ink">{accountSummary.accountShortRef}</strong> (
              {copy.workspaceBar.roleLabels[effectiveRole]})
            </span>
          </div>

          <Button
            type="button"
            variant="outline"
            data-action="refresh-kill-switch-status"
            disabled={loadingStatus || submittingAction !== null}
            onClick={() => void loadStatus()}
            className="ui-press-outline min-h-11 w-full sm:w-auto"
          >
            {loadingStatus ? copy.workspaceBar.refreshingBtn : copy.workspaceBar.refreshBtn}
          </Button>
        </div>
      </section>

      {/* 403 / viewer 只读角色权限说明 */}
      {!canManage ? (
        <section
          data-kill-switch-readonly-notice="true"
          className="rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1 [overflow-wrap:anywhere]">
            <h2 className="text-sm font-semibold text-info">{copy.readOnlyGate.title}</h2>
            <p className="text-xs leading-relaxed text-ink">{copy.readOnlyGate.description}</p>
          </div>
        </section>
      ) : null}

      {/* 501/404 未接入诚实提示或 500 状态读取重试 */}
      {snapshot.status === 'unconnected' ? (
        <section data-kill-switch-unconnected="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <h2 className="text-sm font-semibold text-ink">{copy.runtimeNotice.unconnectedTitle}</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">{copy.runtimeNotice.unconnectedDescription}</p>
        </section>
      ) : snapshot.status === 'load_error' ? (
        <section
          role="alert"
          data-kill-switch-load-error="true"
          className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <h2 className="text-sm font-semibold text-danger">{copy.runtimeNotice.loadErrorTitle}</h2>
            <p className="text-xs leading-relaxed text-ink">{copy.runtimeNotice.loadErrorDescription}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-action="retry-load-status"
            disabled={loadingStatus}
            onClick={() => void loadStatus()}
            className="ui-press-outline min-h-11 w-full bg-surface sm:w-auto"
          >
            {copy.runtimeNotice.retryLoadBtn}
          </Button>
        </section>
      ) : null}

      {/* 硬性规则 1：暂停失败防误报告警回执（显式展示「本次未暂停」、具体原因与一键重试按钮） */}
      {pauseFailure ? (
        <section
          role="alert"
          data-pause-failure-alert="true"
          className="space-y-3 rounded-[var(--radius-card)] border border-danger/40 bg-danger-soft p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 text-xs font-semibold text-danger">
              {copy.pauseFailure.badge}
            </span>
            <h2 className="type-h2 text-danger">{copy.pauseFailure.heading}</h2>
          </div>
          <p className="text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.pauseFailure.description}</p>
          <ul className="list-disc space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-surface py-2.5 pr-3.5 pl-7 text-xs font-medium text-ink">
            {pauseFailure.reasons.map((reason) => (
              <li key={reason} className="[overflow-wrap:anywhere]">
                {reason}
              </li>
            ))}
          </ul>
          {canManage ? (
            <div>
              <Button
                type="button"
                variant="danger"
                data-action="retry-pause"
                disabled={submittingAction !== null}
                aria-busy={submittingAction === 'pause' ? 'true' : undefined}
                onClick={() => void executePauseRequest(selectedScope)}
                className="min-h-11 w-full sm:w-auto"
              >
                {submittingAction === 'pause' ? copy.pauseFailure.retryingBtn : copy.pauseFailure.retryBtn}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 恢复失败告警回执（保留已暂停原状态与顶栏横幅） */}
      {resumeFailure ? (
        <section
          role="alert"
          data-resume-failure-alert="true"
          className="space-y-3 rounded-[var(--radius-card)] border border-danger/40 bg-danger-soft p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 text-xs font-semibold text-danger">
              {copy.resumeFailure.badge}
            </span>
            <h2 className="type-h2 text-danger">{copy.resumeFailure.heading}</h2>
          </div>
          <p className="text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.resumeFailure.description}</p>
          <ul className="list-disc space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-surface py-2.5 pr-3.5 pl-7 text-xs font-medium text-ink">
            {resumeFailure.reasons.map((reason) => (
              <li key={reason} className="[overflow-wrap:anywhere]">
                {reason}
              </li>
            ))}
          </ul>
          {canManage ? (
            <div>
              <Button
                type="button"
                variant="outline"
                data-action="retry-resume"
                disabled={submittingAction !== null}
                onClick={() => setResumeDialogOpen(true)}
                className="ui-press-outline min-h-11 w-full bg-surface sm:w-auto"
              >
                {copy.resumeFailure.retryBtn}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 权威「自动化已暂停」回执卡（仅在服务端确认暂停生效时渲染） */}
      {isAuthoritativelyPaused && snapshot.activeReceipt ? (
        <section
          role="status"
          data-pause-receipt="paused"
          className="space-y-4 rounded-[var(--radius-card)] border border-warn/40 bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 text-xs font-semibold text-warn">
                {copy.pauseReceipt.badge}
              </span>
              <h2 className="type-h2 text-ink">{copy.pauseReceipt.heading}</h2>
            </div>
            <span className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-ink-muted">
              {copy.pauseReceipt.receiptRefLabel}: {snapshot.activeReceipt.receiptRef}
            </span>
          </div>

          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-3">
              <dt className="text-xs text-ink-muted">{copy.pauseReceipt.pausedAtLabel}</dt>
              <dd className="mt-1 font-mono text-sm font-semibold text-ink">{pausedAtFormatted}</dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-3">
              <dt className="text-xs text-ink-muted">{copy.pauseReceipt.activeScopeLabel}</dt>
              <dd className="mt-1 text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                {copy.scopeSection.options[snapshot.activeReceipt.activeScope].title}
              </dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-3">
              <dt className="text-xs font-medium text-warn">{copy.pauseReceipt.frozenTotalLabel}</dt>
              <dd className="mt-1 text-lg font-semibold text-ink">
                {snapshot.activeReceipt.frozenTotalCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
              </dd>
            </div>
          </dl>

          <div className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3">
            <h3 className="text-xs font-semibold text-ok">{copy.pauseReceipt.preservedHeading}</h3>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs text-ink">
              <li>{copy.pauseReceipt.preservedBuyerIntake}</li>
              {snapshot.activeReceipt.activeScope === 'social_dispatch' ? <li>{copy.pauseReceipt.preservedInternalAlerts}</li> : null}
              <li>{copy.pauseReceipt.preservedCoreSecurity}</li>
            </ul>
          </div>
        </section>
      ) : null}

      {/* 权威恢复运行回执卡 */}
      {!isAuthoritativelyPaused && resumedReceipt ? (
        <section
          role="status"
          data-resume-receipt="resumed"
          className="space-y-3 rounded-[var(--radius-card)] border border-ok/40 bg-ok-soft p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 text-xs font-semibold text-ok">{copy.resumeReceipt.badge}</span>
            <h2 className="type-h2 text-ink">{copy.resumeReceipt.heading}</h2>
          </div>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5">
              <dt className="text-xs text-ink-muted">{copy.resumeReceipt.resumedAtLabel}</dt>
              <dd className="mt-1 font-mono text-xs font-semibold text-ink">{formatKillSwitchTimestamp(resumedReceipt.resumedAtIso, locale)}</dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5">
              <dt className="text-xs text-ink-muted">{copy.resumeReceipt.restoredCountLabel}</dt>
              <dd className="mt-1 text-sm font-semibold text-ink">
                {resumedReceipt.restoredCount} {copy.previewSection.metrics.unit}
              </dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5">
              <dt className="text-xs text-ink-muted">{copy.resumeReceipt.skippedWithdrawnLabel}</dt>
              <dd className="mt-1 text-sm font-semibold text-ink">
                {resumedReceipt.skippedWithdrawnCount} {copy.previewSection.metrics.unit}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}

      {/* 双范围选择与即将暂停在途任务数实时预览主面板 */}
      <div className={cn('grid grid-cols-1 gap-5', viewportMode === 'mobile' ? '' : viewportMode === 'desktop' ? 'lg:grid-cols-12' : 'lg:grid-cols-12')}>
        <section
          aria-labelledby={scopeSectionHeadingId}
          className={cn(
            'min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]',
            viewportMode === 'mobile' ? '' : 'lg:col-span-7',
          )}
        >
          <div className="space-y-1">
            <h2 id={scopeSectionHeadingId} className="type-h2 text-ink">
              {copy.scopeSection.heading}
            </h2>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.scopeSection.description}</p>
          </div>

          <fieldset disabled={!canManage || submittingAction !== null} className="min-w-0 space-y-3">
            <legend className="sr-only">{copy.scopeSection.heading}</legend>
            {KILL_SWITCH_SCOPES.map((scope) => {
              const optionCopy = copy.scopeSection.options[scope]
              const isSelected = selectedScope === scope
              return (
                <label
                  key={scope}
                  data-scope-option={scope}
                  className={cn(
                    'ui-interactive flex min-h-11 min-w-0 cursor-pointer items-start gap-3.5 rounded-[var(--radius-card)] border p-4',
                    isSelected ? 'border-brand bg-brand-soft' : 'border-line bg-canvas hover:bg-surface-hover',
                    (!canManage || submittingAction !== null) && 'cursor-not-allowed opacity-70',
                  )}
                >
                  <input
                    type="radio"
                    name="killSwitchScope"
                    value={scope}
                    checked={isSelected}
                    disabled={!canManage || submittingAction !== null}
                    onChange={() => setSelectedScope(scope)}
                    className="mt-1 size-4 shrink-0 cursor-pointer border-line-strong"
                  />
                  <span className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
                    <span className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium',
                          scope === 'all_automation' ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn',
                        )}
                      >
                        {optionCopy.badge}
                      </span>
                      <span className="text-sm font-semibold text-ink">{optionCopy.title}</span>
                    </span>
                    <span className="block text-xs leading-relaxed text-ink-muted">{optionCopy.summary}</span>
                    <span className="block text-xs font-medium text-ok">{optionCopy.keptSummary}</span>
                  </span>
                </label>
              )
            })}
          </fieldset>
        </section>

        <section
          aria-labelledby={previewSectionHeadingId}
          data-impact-preview="true"
          className={cn(
            'flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]',
            viewportMode === 'mobile' ? '' : 'lg:col-span-5',
          )}
        >
          <div className="space-y-4">
            <div className="space-y-1">
              <h2 id={previewSectionHeadingId} className="type-h2 text-ink">
                {copy.previewSection.heading}
              </h2>
              <p className="text-xs leading-relaxed text-ink-muted">{copy.previewSection.description}</p>
            </div>

            <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div data-impact-metric="social" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-3">
                <dt className="text-xs text-ink-muted">{copy.previewSection.metrics.socialLabel}</dt>
                <dd className="mt-1 text-xl font-semibold text-ink">
                  {impactPreview.affectedSocialCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
                </dd>
              </div>
              {live ? null : (
                <div data-impact-metric="follow-up" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-3">
                  <dt className="text-xs text-ink-muted">{copy.previewSection.metrics.followUpLabel}</dt>
                  <dd className="mt-1 text-xl font-semibold text-ink">
                    {impactPreview.affectedFollowUpCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
                  </dd>
                </div>
              )}
              {live ? null : (
                <div data-impact-metric="weekly-report" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-3">
                  <dt className="text-xs text-ink-muted">{copy.previewSection.metrics.weeklyReportLabel}</dt>
                  <dd className="mt-1 text-xl font-semibold text-ink">
                    {impactPreview.affectedWeeklyReportCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
                  </dd>
                </div>
              )}
              <div data-impact-metric="total" className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-3.5 py-3">
                <dt className="text-xs font-medium text-warn">{copy.previewSection.metrics.totalLabel}</dt>
                <dd className="mt-1 text-xl font-semibold text-ink">
                  {impactPreview.totalAffectedCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
                </dd>
              </div>
            </dl>

            <div className="space-y-1.5 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-3 text-xs leading-relaxed text-ink">
              <p className="flex items-start gap-2">
                <span aria-hidden="true" className="mt-0.5 shrink-0 text-ok">
                  <Icon name="check" size={14} />
                </span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{copy.previewSection.buyerIntakePromise}</span>
              </p>
              {selectedScope === 'social_dispatch' ? <p className="pl-5 text-ink-muted">{copy.previewSection.internalEscalationKept}</p> : null}
            </div>
          </div>

          {canManage ? (
            <div className="pt-1">
              {isAuthoritativelyPaused ? (
                <Button
                  type="button"
                  variant="default"
                  data-action="open-resume-from-panel"
                  disabled={submittingAction !== null}
                  onClick={() => setResumeDialogOpen(true)}
                  className="ui-press-primary min-h-11 w-full"
                >
                  {copy.previewSection.openResumePanelBtn}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="danger"
                  data-action="open-pause-dialog"
                  disabled={submittingAction !== null}
                  onClick={() => setPauseDialogOpen(true)}
                  className="min-h-11 w-full"
                >
                  {copy.previewSection.openPauseBtn}
                </Button>
              )}
            </div>
          ) : null}
        </section>
      </div>

      {/* 暂停二次确认原生 <dialog> */}
      <KillSwitchPauseConfirmDialog
        live={live}
        open={pauseDialogOpen}
        locale={locale}
        viewportMode={viewportMode}
        impact={impactPreview}
        submitting={submittingAction === 'pause'}
        onClose={() => setPauseDialogOpen(false)}
        onConfirmPause={() => void executePauseRequest(selectedScope)}
      />

      {/* 恢复二次确认原生 <dialog>（严禁跳过弹窗直发恢复请求） */}
      <KillSwitchResumeConfirmDialog
        live={live}
        open={resumeDialogOpen}
        locale={locale}
        viewportMode={viewportMode}
        activeScope={snapshot.activeScope ?? selectedScope}
        resumableCount={resumableCount}
        withdrawnCount={withdrawnCount}
        submitting={submittingAction === 'resume'}
        onClose={() => setResumeDialogOpen(false)}
        onConfirmResume={() => void executeResumeRequest()}
      />
    </div>
  )
}
