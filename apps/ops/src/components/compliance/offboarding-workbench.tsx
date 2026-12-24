'use client'

import Link from 'next/link'
import { useEffect, useId, useState } from 'react'
import { ReviewGate } from '../review-gate/review-gate'
import type { ReviewGateRecord } from '../review-gate/review-gate-model'
import { type BadgeTone, PolicyNotice, ResponsiveTable, StatusBadge } from '../workbench/primitives'
import {
  attachOffboardingReviewSubmission,
  computeOffboardingCountdown,
  evaluateOffboardingReadiness,
  finalizeTenantOffboardingFromReview,
  formatComplianceUtc8DateTime,
  OFFBOARDING_DNS_KEYS,
  type OffboardingDnsCheckKey,
  type OffboardingStatus,
  type TenantOffboardingJob,
  updateOffboardingChecks,
} from './compliance-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface TenantOffboardingWorkbenchProps {
  readonly locale: string
  readonly viewState?: 'loading' | 'empty' | 'error' | null
  readonly isLiveConnected?: boolean
  readonly currentStaffId?: string
  readonly currentStaffDisplayName?: string
  readonly initialJobs?: readonly TenantOffboardingJob[]
  readonly selectedJobId?: string
  readonly expectedTotpCode?: string
  readonly nowProvider?: () => number
  readonly onRetryLoad?: () => void
}

const DEFAULT_FALLBACK_STAFF_ID = 'f1000000-0000-4000-8000-000000000199'
const CJK_CHAR_RE = /[\u4e00-\u9fff]/

const STATUS_BADGE_TONE: Record<OffboardingStatus, BadgeTone> = {
  COOLING_OFF: 'info',
  LEGAL_HOLD_BLOCKED: 'danger',
  READY_FOR_FINAL_GATE: 'warn',
  PENDING_FINAL_REVIEW: 'warn',
  OFFBOARDED_PURGED: 'ok',
}

export function TenantOffboardingWorkbench({
  locale,
  viewState,
  isLiveConnected = false,
  currentStaffId = DEFAULT_FALLBACK_STAFF_ID,
  currentStaffDisplayName,
  initialJobs,
  selectedJobId,
  expectedTotpCode,
  nowProvider,
  onRetryLoad,
}: TenantOffboardingWorkbenchProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [jobs, setJobs] = useState<readonly TenantOffboardingJob[]>(() => initialJobs ?? [])
  const [activeJobId, setActiveJobId] = useState<string>(() => selectedJobId ?? initialJobs?.[0]?.jobId ?? '')

  const checkBaseId = useId()
  const countdownHeadingId = useId()

  useEffect(() => {
    if (!initialJobs || initialJobs.length === 0) return
    setJobs((prev) => {
      if (prev.length === 0) return initialJobs
      const existingIds = new Set(prev.map((item) => item.jobId))
      const additions = initialJobs.filter((item) => !existingIds.has(item.jobId))
      return additions.length > 0 ? [...prev, ...additions] : prev
    })
  }, [initialJobs])

  useEffect(() => {
    if (selectedJobId) {
      setActiveJobId(selectedJobId)
    }
  }, [selectedJobId])

  const formatLocalizedTenant = (job: TenantOffboardingJob): string => {
    if (job.tenantDisplayName && !(isEn && CJK_CHAR_RE.test(job.tenantDisplayName))) {
      return job.tenantDisplayName
    }
    return job.tenantSlug
  }

  const formatLocalizedText = (text: string | null | undefined): string => {
    if (!text) return '—'
    if (isEn && CJK_CHAR_RE.test(text)) {
      return copy.common.nonLatinNote.replace('{count}', String(text.length))
    }
    return text
  }

  const formatLocalizedStaffName = (name?: string): string | undefined => {
    if (!name) return undefined
    if (isEn && CJK_CHAR_RE.test(name)) return undefined
    return name
  }

  if (viewState === 'loading') {
    return (
      <div data-ops-extended-section="offboarding" className="space-y-4">
        <section
          data-ops-state="loading"
          aria-busy="true"
          className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs text-ink-muted">
              <progress aria-label={copy.offboarding.tristate.loadingLabel} className="h-2 w-28 accent-brand" />
              <span>{copy.offboarding.tristate.loadingLabel}</span>
            </div>
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.backToOverview}
            </Link>
          </div>
          <div className="mt-5 space-y-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                data-ops-skeleton=""
                aria-hidden="true"
                className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4"
              >
                <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </section>
      </div>
    )
  }

  if (viewState === 'error') {
    return (
      <div data-ops-extended-section="offboarding" className="space-y-4">
        <section data-ops-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-6 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-sm text-danger">
            {copy.offboarding.tristate.errorMessage}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-ops-action="retry"
              onClick={() => {
                if (onRetryLoad) {
                  onRetryLoad()
                } else if (typeof window !== 'undefined') {
                  window.location.reload()
                }
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.reload}
            </button>
            <Link
              href="/"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.common.backToOverview}
            </Link>
          </div>
        </section>
      </div>
    )
  }

  const activeJob = jobs.find((item) => item.jobId === activeJobId) ?? jobs[0]

  if (viewState === 'empty' || !activeJob) {
    return (
      <section
        data-ops-extended-section="offboarding"
        data-ops-state="empty"
        className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center shadow-[var(--shadow-card)]"
      >
        <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted">
          {isLiveConnected ? (isEn ? 'Live DB' : '真库已连接') : copy.common.pendingTag}
        </span>
        <h2 className="mt-3 text-base font-semibold text-ink">{copy.offboarding.tristate.emptyTitle}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{copy.offboarding.tristate.emptyBody}</p>
        <div className="mt-5">
          <Link
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.common.backToOverview}
          </Link>
        </div>
      </section>
    )
  }

  const nowMs = getNowMs()
  const countdown = computeOffboardingCountdown({
    deactivatedAt: activeJob.deactivatedAt,
    retentionEndsAt: activeJob.retentionEndsAt,
    nowMs,
  })
  const readiness = evaluateOffboardingReadiness(activeJob, nowMs)
  const effectiveStatus: OffboardingStatus = activeJob.legalHold.active ? 'LEGAL_HOLD_BLOCKED' : activeJob.status
  const controlsDisabled = activeJob.legalHold.active || activeJob.status === 'OFFBOARDED_PURGED'

  const handleToggleExportConfirm = (checked: boolean) => {
    const currentNow = getNowMs()
    setJobs((prev) => prev.map((item) => (item.jobId === activeJob.jobId ? updateOffboardingChecks(item, { dataExportConfirmed: checked }, currentNow) : item)))
  }

  const handleToggleDnsCheck = (dnsKey: OffboardingDnsCheckKey, checked: boolean) => {
    const currentNow = getNowMs()
    setJobs((prev) => prev.map((item) => (item.jobId === activeJob.jobId ? updateOffboardingChecks(item, { dnsKey, dnsChecked: checked }, currentNow) : item)))
  }

  const handleGateSubmitted = (gateRecord: ReviewGateRecord): ReviewGateRecord | undefined => {
    const attached = attachOffboardingReviewSubmission(activeJob, gateRecord, getNowMs())
    if (attached.ok) {
      setJobs((prev) => prev.map((item) => (item.jobId === activeJob.jobId ? attached.job : item)))
    }
    return gateRecord
  }

  const handleGateApproved = (approvedRecord: ReviewGateRecord): ReviewGateRecord | undefined => {
    const finalized = finalizeTenantOffboardingFromReview(activeJob, approvedRecord, getNowMs())
    if (finalized.ok) {
      setJobs((prev) => prev.map((item) => (item.jobId === activeJob.jobId ? finalized.job : item)))
    }
    return approvedRecord
  }

  const handleGateRevoked = (revokedRecord: ReviewGateRecord): ReviewGateRecord | undefined => {
    const updated = attachOffboardingReviewSubmission(activeJob, revokedRecord, getNowMs())
    if (updated.ok) {
      setJobs((prev) => prev.map((item) => (item.jobId === activeJob.jobId ? updated.job : item)))
    }
    return revokedRecord
  }

  const queueRows = jobs.map((job) => {
    const jobCountdown = computeOffboardingCountdown({
      deactivatedAt: job.deactivatedAt,
      retentionEndsAt: job.retentionEndsAt,
      nowMs,
    })
    const rowStatus: OffboardingStatus = job.legalHold.active ? 'LEGAL_HOLD_BLOCKED' : job.status
    const isSelected = job.jobId === activeJob.jobId

    return {
      id: job.jobId,
      cells: [
        <span key="id" className="font-mono text-xs font-medium text-ink">
          {job.jobId}
        </span>,
        <div key="tenant" className="min-w-0">
          <p className="font-medium text-ink">{formatLocalizedTenant(job)}</p>
          <p className="mt-0.5 font-mono text-xs text-ink-muted">{job.primaryDomain}</p>
        </div>,
        <div key="countdown" className="space-y-1">
          <StatusBadge tone={jobCountdown.coolingOffElapsed ? 'ok' : 'info'}>
            {jobCountdown.coolingOffElapsed
              ? copy.offboarding.countdown.elapsedBadge
              : copy.offboarding.countdown.remainingFormat
                  .replace('{days}', String(jobCountdown.remainingDays))
                  .replace('{hours}', String(jobCountdown.remainingHours))}
          </StatusBadge>
          <p className="text-xs text-ink-muted">{jobCountdown.retentionEndUtc8}</p>
        </div>,
        <StatusBadge key="hold" tone={job.legalHold.active ? 'danger' : 'neutral'}>
          {job.legalHold.active ? copy.offboarding.queue.holdActiveBadge : copy.offboarding.queue.holdClearBadge}
        </StatusBadge>,
        <StatusBadge key="status" tone={STATUS_BADGE_TONE[rowStatus]}>
          {copy.offboarding.statuses[rowStatus]}
        </StatusBadge>,
        <button
          key="action"
          type="button"
          data-offboarding-select={job.jobId}
          aria-pressed={isSelected}
          onClick={() => setActiveJobId(job.jobId)}
          className={`ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3.5 text-xs font-medium ${
            isSelected ? 'border-brand bg-brand-soft text-ink' : 'ui-press-outline border-line-strong bg-surface text-ink hover:bg-surface-hover'
          }`}
        >
          {isSelected ? copy.offboarding.queue.selected : copy.offboarding.queue.select}
        </button>,
      ],
    }
  })

  const exportCheckId = `${checkBaseId}-export`

  return (
    <div data-ops-extended-section="offboarding" className="space-y-5">
      <header className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="info">{copy.offboarding.header.badge}</StatusBadge>
              <span className="text-xs text-ink-muted">{copy.common.timezoneNote}</span>
            </div>
            <h2 className="text-base font-semibold text-ink">{copy.offboarding.header.title}</h2>
            <p className="max-w-3xl text-xs leading-5 text-ink-muted">{copy.offboarding.header.subtitle}</p>
          </div>
          <Link
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.common.backToOverview}
          </Link>
        </div>
      </header>

      <ResponsiveTable
        caption={copy.offboarding.queue.caption}
        columns={[
          copy.offboarding.queue.colJobId,
          copy.offboarding.queue.colTenant,
          copy.offboarding.queue.colCountdown,
          copy.offboarding.queue.colHold,
          copy.offboarding.queue.colStatus,
          copy.offboarding.queue.colAction,
        ]}
        emptyMessage={copy.offboarding.tristate.emptyTitle}
        rows={queueRows}
      />

      <article
        data-offboarding-active-job={activeJob.jobId}
        data-offboarding-status={effectiveStatus}
        className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
          <div className="space-y-1">
            <p className="font-mono text-xs text-ink-muted">{`${activeJob.jobId} · ${activeJob.primaryDomain}`}</p>
            <h3 className="text-base font-semibold text-ink">{formatLocalizedTenant(activeJob)}</h3>
          </div>
          <StatusBadge tone={STATUS_BADGE_TONE[effectiveStatus]}>{copy.offboarding.statuses[effectiveStatus]}</StatusBadge>
        </div>

        {activeJob.legalHold.active ? (
          <div
            role="alert"
            data-offboarding-legal-hold="blocked"
            className="space-y-2 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-ink"
          >
            <p className="text-sm font-semibold text-danger">{copy.offboarding.legalHold.blockedTitle}</p>
            <p className="text-xs leading-5 text-ink">{copy.offboarding.legalHold.blockedLead}</p>
            <dl className="grid grid-cols-1 gap-2 pt-1 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-ink-muted">{copy.offboarding.legalHold.holdRefLabel}</dt>
                <dd className="mt-0.5 font-mono font-semibold text-ink">{activeJob.legalHold.holdRef ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.offboarding.legalHold.placedAtLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {activeJob.legalHold.placedAt ? formatComplianceUtc8DateTime(activeJob.legalHold.placedAt) : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.offboarding.legalHold.reasonLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">{formatLocalizedText(activeJob.legalHold.reason)}</dd>
              </div>
            </dl>
          </div>
        ) : null}

        <section
          data-offboarding-countdown-panel=""
          data-offboarding-remaining-days={String(countdown.remainingDays)}
          data-offboarding-cooling-elapsed={String(countdown.coolingOffElapsed)}
          aria-labelledby={countdownHeadingId}
          className="rounded-[var(--radius-card)] border border-line bg-canvas p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 id={countdownHeadingId} className="text-xs font-semibold text-ink">
              {copy.offboarding.countdown.panelTitle}
            </h4>
            <StatusBadge tone={countdown.coolingOffElapsed ? 'ok' : 'info'}>
              {countdown.coolingOffElapsed ? copy.offboarding.countdown.elapsedBadge : copy.offboarding.countdown.activeBadge}
            </StatusBadge>
          </div>
          <dl className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-ink-muted">{copy.offboarding.countdown.deactivatedAtLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{formatComplianceUtc8DateTime(activeJob.deactivatedAt)}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.offboarding.countdown.retentionEndsAtLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{countdown.retentionEndUtc8}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.offboarding.queue.colCountdown}</dt>
              <dd className="mt-0.5 font-semibold text-ink">
                {countdown.coolingOffElapsed
                  ? copy.offboarding.countdown.elapsedBadge
                  : copy.offboarding.countdown.remainingFormat
                      .replace('{days}', String(countdown.remainingDays))
                      .replace('{hours}', String(countdown.remainingHours))}
              </dd>
            </div>
          </dl>
        </section>

        <fieldset className="space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
          <legend className="px-1 text-xs font-semibold text-ink">{copy.offboarding.checklist.exportLegend}</legend>
          <div
            className={`flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] border px-3.5 py-2 text-sm ${
              activeJob.dataExportConfirmed ? 'border-ok/30 bg-ok-soft text-ink' : 'border-line bg-surface text-ink'
            }`}
          >
            <input
              id={exportCheckId}
              type="checkbox"
              name="dataExportConfirmed"
              data-offboarding-check="dataExportConfirmed"
              checked={activeJob.dataExportConfirmed}
              disabled={controlsDisabled}
              onChange={(event) => handleToggleExportConfirm(event.target.checked)}
            />
            <label htmlFor={exportCheckId} className="flex-1 cursor-pointer text-xs font-medium text-ink">
              {copy.offboarding.checklist.dataExportConfirmed}
            </label>
          </div>
          {activeJob.exportArchiveRef ? (
            <p className="text-xs text-ink-muted">
              <span>{`${copy.offboarding.checklist.exportArchiveRefLabel}: `}</span>
              <span className="font-mono text-ink">{activeJob.exportArchiveRef}</span>
            </p>
          ) : null}
        </fieldset>

        <fieldset className="space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
          <legend className="px-1 text-xs font-semibold text-ink">{copy.offboarding.checklist.dnsLegend}</legend>
          {OFFBOARDING_DNS_KEYS.map((key) => {
            const inputId = `${checkBaseId}-${key}`
            const checked = activeJob.dnsChecklist[key]
            return (
              <div
                key={key}
                className={`flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] border px-3.5 py-2 text-sm ${
                  checked ? 'border-ok/30 bg-ok-soft text-ink' : 'border-line bg-surface text-ink'
                }`}
              >
                <input
                  id={inputId}
                  type="checkbox"
                  name={key}
                  data-offboarding-check={key}
                  checked={checked}
                  disabled={controlsDisabled}
                  onChange={(event) => handleToggleDnsCheck(key, event.target.checked)}
                />
                <label htmlFor={inputId} className="flex-1 cursor-pointer text-xs font-medium text-ink">
                  {copy.offboarding.checklist[key]}
                </label>
              </div>
            )
          })}
        </fieldset>

        {activeJob.status === 'OFFBOARDED_PURGED' ? (
          <article data-offboarding-final-receipt={activeJob.jobId} className="space-y-2 rounded-[var(--radius-card)] border border-ok/25 bg-ok-soft p-4">
            <h4 className="text-sm font-semibold text-ink">{copy.offboarding.receipt.title}</h4>
            <p className="text-xs text-ink-muted">{copy.offboarding.receipt.body}</p>
            <dl className="grid grid-cols-1 gap-2 pt-1 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-ink-muted">{copy.offboarding.receipt.auditRefLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeJob.finalAuditRef}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.offboarding.receipt.purgedAtLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">{activeJob.purgedAt ? formatComplianceUtc8DateTime(activeJob.purgedAt) : '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.offboarding.receipt.domainLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeJob.primaryDomain}</dd>
              </div>
            </dl>
          </article>
        ) : null}

        {!activeJob.legalHold.active ? (
          !readiness.readyForFinalGate && activeJob.reviewRecords.length === 0 ? (
            <div data-offboarding-gate-locked={readiness.primaryBlocker ?? 'blocked'}>
              <PolicyNotice tone="warn">
                <p className="font-semibold text-ink">{copy.offboarding.gate.lockedTitle}</p>
                <p className="mt-1 text-xs text-ink-muted">
                  {readiness.primaryBlocker ? copy.offboarding.gate.blockers[readiness.primaryBlocker] : copy.offboarding.gate.lockedTitle}
                </p>
              </PolicyNotice>
            </div>
          ) : (
            <div data-offboarding-review-gate={activeJob.jobId} className="space-y-3">
              <PolicyNotice tone="info">{copy.offboarding.gate.readyLead}</PolicyNotice>
              <ReviewGate
                key={activeJob.jobId}
                locale={locale}
                tenantId={activeJob.tenantId}
                currentStaffId={currentStaffId}
                currentStaffDisplayName={formatLocalizedStaffName(currentStaffDisplayName)}
                defaultActionType="SITE_TAKEDOWN"
                externalRecords={activeJob.reviewRecords}
                expectedTotpCode={expectedTotpCode}
                nowProvider={nowProvider}
                onRecordSubmitted={handleGateSubmitted}
                onRecordApproved={handleGateApproved}
                onRecordRevoked={handleGateRevoked}
              />
            </div>
          )
        ) : null}
      </article>
    </div>
  )
}
