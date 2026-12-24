'use client'

import Link from 'next/link'
import { useEffect, useId, useState } from 'react'
import { ReviewGate } from '../review-gate/review-gate'
import type { ReviewGateRecord } from '../review-gate/review-gate-model'
import { type BadgeTone, PolicyNotice, ResponsiveTable, StatusBadge } from '../workbench/primitives'
import {
  attachDsarErasureReviewSubmission,
  completeDsarExport,
  computeDsarSlaCountdown,
  DSAR_CHECKLIST_KEYS,
  type DsarRequestRecord,
  type DsarRequestStatus,
  type DsarSlaUrgency,
  type DsarVerificationKey,
  evaluateDsarChecklist,
  finalizeDsarErasureFromReview,
  formatComplianceUtc8DateTime,
  toggleDsarChecklistItem,
} from './compliance-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface DsarRequestWorkbenchProps {
  readonly locale: string
  readonly viewState?: 'loading' | 'empty' | 'error' | null
  readonly isLiveConnected?: boolean
  readonly currentStaffId?: string
  readonly currentStaffDisplayName?: string
  readonly initialRequests?: readonly DsarRequestRecord[]
  readonly selectedRequestId?: string
  readonly expectedTotpCode?: string
  readonly nowProvider?: () => number
  readonly onRetryLoad?: () => void
}

const DEFAULT_FALLBACK_STAFF_ID = 'f1000000-0000-4000-8000-000000000199'
const CJK_CHAR_RE = /[\u4e00-\u9fff]/

const STATUS_BADGE_TONE: Record<DsarRequestStatus, BadgeTone> = {
  PENDING_VERIFICATION: 'warn',
  READY_FOR_ACTION: 'info',
  EXPORT_READY: 'ok',
  PENDING_ERASURE_REVIEW: 'warn',
  ERASED_FINAL: 'ok',
}

const SLA_BADGE_TONE: Record<DsarSlaUrgency, BadgeTone> = {
  NORMAL: 'info',
  DUE_SOON: 'warn',
  OVERDUE: 'danger',
}

export function DsarRequestWorkbench({
  locale,
  viewState,
  isLiveConnected = false,
  currentStaffId = DEFAULT_FALLBACK_STAFF_ID,
  currentStaffDisplayName,
  initialRequests,
  selectedRequestId,
  expectedTotpCode,
  nowProvider,
  onRetryLoad,
}: DsarRequestWorkbenchProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [requests, setRequests] = useState<readonly DsarRequestRecord[]>(() => initialRequests ?? [])
  const [activeId, setActiveId] = useState<string>(() => selectedRequestId ?? initialRequests?.[0]?.requestId ?? '')
  const [exportAlert, setExportAlert] = useState<boolean>(false)

  const checkBaseId = useId()
  const slaHeadingId = useId()

  useEffect(() => {
    if (!initialRequests || initialRequests.length === 0) return
    setRequests((prev) => {
      if (prev.length === 0) return initialRequests
      const existingIds = new Set(prev.map((item) => item.requestId))
      const additions = initialRequests.filter((item) => !existingIds.has(item.requestId))
      return additions.length > 0 ? [...prev, ...additions] : prev
    })
  }, [initialRequests])

  useEffect(() => {
    if (selectedRequestId) {
      setActiveId(selectedRequestId)
    }
  }, [selectedRequestId])

  const formatLocalizedTenant = (item: DsarRequestRecord): string => {
    if (item.tenantDisplayName && !(isEn && CJK_CHAR_RE.test(item.tenantDisplayName))) {
      return item.tenantDisplayName
    }
    return item.tenantSlug
  }

  const formatLocalizedStaffName = (name?: string): string | undefined => {
    if (!name) return undefined
    if (isEn && CJK_CHAR_RE.test(name)) return undefined
    return name
  }

  if (viewState === 'loading') {
    return (
      <div data-ops-extended-section="dsar" className="space-y-4">
        <section
          data-ops-state="loading"
          aria-busy="true"
          className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs text-ink-muted">
              <progress aria-label={copy.dsar.tristate.loadingLabel} className="h-2 w-28 accent-brand" />
              <span>{copy.dsar.tristate.loadingLabel}</span>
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
      <div data-ops-extended-section="dsar" className="space-y-4">
        <section data-ops-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-6 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-sm text-danger">
            {copy.dsar.tristate.errorMessage}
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

  const activeRequest = requests.find((item) => item.requestId === activeId) ?? requests[0]

  if (viewState === 'empty' || !activeRequest) {
    return (
      <section
        data-ops-extended-section="dsar"
        data-ops-state="empty"
        className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center shadow-[var(--shadow-card)]"
      >
        <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted">
          {isLiveConnected ? (isEn ? 'Live DB' : '真库已连接') : copy.common.pendingTag}
        </span>
        <h2 className="mt-3 text-base font-semibold text-ink">{copy.dsar.tristate.emptyTitle}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{copy.dsar.tristate.emptyBody}</p>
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
  const activeSla = computeDsarSlaCountdown({
    submittedAt: activeRequest.submittedAt,
    slaDeadlineAt: activeRequest.slaDeadlineAt,
    nowMs,
  })
  const checklistEval = evaluateDsarChecklist(activeRequest.checklist)
  const isTerminal = activeRequest.status === 'EXPORT_READY' || activeRequest.status === 'ERASED_FINAL'

  const handleToggleChecklist = (key: DsarVerificationKey, checked: boolean) => {
    setExportAlert(false)
    setRequests((prev) => prev.map((item) => (item.requestId === activeRequest.requestId ? toggleDsarChecklistItem(item, key, checked) : item)))
  }

  const handleCompleteExport = () => {
    const res = completeDsarExport(activeRequest, { nowMs: getNowMs() })
    if (!res.ok) {
      setExportAlert(true)
      return
    }
    setExportAlert(false)
    setRequests((prev) => prev.map((item) => (item.requestId === activeRequest.requestId ? res.record : item)))
  }

  const handleReviewSubmitted = (gateRecord: ReviewGateRecord): ReviewGateRecord | undefined => {
    const attached = attachDsarErasureReviewSubmission(activeRequest, gateRecord)
    if (attached.ok) {
      setRequests((prev) => prev.map((item) => (item.requestId === activeRequest.requestId ? attached.record : item)))
    }
    return gateRecord
  }

  const handleReviewApproved = (approvedRecord: ReviewGateRecord): ReviewGateRecord | undefined => {
    const finalized = finalizeDsarErasureFromReview(activeRequest, approvedRecord, getNowMs())
    if (finalized.ok) {
      setRequests((prev) => prev.map((item) => (item.requestId === activeRequest.requestId ? finalized.record : item)))
    }
    return approvedRecord
  }

  const handleReviewRevoked = (revokedRecord: ReviewGateRecord): ReviewGateRecord | undefined => {
    const updated = attachDsarErasureReviewSubmission(activeRequest, revokedRecord)
    if (updated.ok) {
      setRequests((prev) => prev.map((item) => (item.requestId === activeRequest.requestId ? updated.record : item)))
    }
    return revokedRecord
  }

  const queueRows = requests.map((item) => {
    const sla = computeDsarSlaCountdown({
      submittedAt: item.submittedAt,
      slaDeadlineAt: item.slaDeadlineAt,
      nowMs,
    })
    const isSelected = item.requestId === activeRequest.requestId
    const slaText = sla.overdue
      ? copy.dsar.sla.overdueLabel
      : copy.dsar.sla.remainingFormat.replace('{days}', String(sla.remainingDays)).replace('{hours}', String(sla.remainingHours))

    return {
      id: item.requestId,
      cells: [
        <span key="id" className="font-mono text-xs font-medium text-ink">
          {item.requestId}
        </span>,
        <div key="tenant" className="min-w-0">
          <p className="font-medium text-ink">{formatLocalizedTenant(item)}</p>
          <p className="mt-0.5 font-mono text-xs text-ink-muted">{item.subjectMaskedEmail}</p>
        </div>,
        <div key="type" className="space-y-1">
          <p className="text-xs font-medium text-ink">{`${copy.dsar.regulations[item.regulation]} · ${copy.dsar.types[item.requestType]}`}</p>
          <p className="text-xs text-ink-muted">{copy.dsar.roles[item.controllerRole]}</p>
        </div>,
        <div key="sla" className="space-y-1">
          <StatusBadge tone={SLA_BADGE_TONE[sla.urgency]}>{slaText}</StatusBadge>
          <p className="text-xs text-ink-muted">{sla.deadlineUtc8}</p>
        </div>,
        <span key="status" data-dsar-row-status={item.status}>
          <StatusBadge tone={STATUS_BADGE_TONE[item.status]}>{copy.dsar.statuses[item.status]}</StatusBadge>
        </span>,
        <button
          key="action"
          type="button"
          data-dsar-select={item.requestId}
          aria-pressed={isSelected}
          onClick={() => {
            setActiveId(item.requestId)
            setExportAlert(false)
          }}
          className={`ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3.5 text-xs font-medium ${
            isSelected ? 'border-brand bg-brand-soft text-ink' : 'ui-press-outline border-line-strong bg-surface text-ink hover:bg-surface-hover'
          }`}
        >
          {isSelected ? copy.dsar.queue.selected : copy.dsar.queue.select}
        </button>,
      ],
    }
  })

  return (
    <div data-ops-extended-section="dsar" className="space-y-5">
      <header className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="info">{copy.dsar.header.badge}</StatusBadge>
              <span className="text-xs text-ink-muted">{copy.common.timezoneNote}</span>
            </div>
            <h2 className="text-base font-semibold text-ink">{copy.dsar.header.title}</h2>
            <p className="max-w-3xl text-xs leading-5 text-ink-muted">{copy.dsar.header.subtitle}</p>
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
        caption={copy.dsar.queue.caption}
        columns={[
          copy.dsar.queue.colRequestId,
          copy.dsar.queue.colTenant,
          copy.dsar.queue.colType,
          copy.dsar.queue.colSla,
          copy.dsar.queue.colStatus,
          copy.dsar.queue.colAction,
        ]}
        emptyMessage={copy.dsar.tristate.emptyTitle}
        rows={queueRows}
      />

      <article
        data-dsar-active-request={activeRequest.requestId}
        data-dsar-status={activeRequest.status}
        className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
          <div className="space-y-1">
            <p className="font-mono text-xs text-ink-muted">{`${activeRequest.requestId} · ${activeRequest.subjectMaskedEmail}`}</p>
            <h3 className="text-base font-semibold text-ink">{`${formatLocalizedTenant(activeRequest)} · ${copy.dsar.types[activeRequest.requestType]}`}</h3>
            <p className="text-xs text-ink-muted">{`${copy.dsar.regulations[activeRequest.regulation]} · ${copy.dsar.roles[activeRequest.controllerRole]}`}</p>
          </div>
          <StatusBadge tone={STATUS_BADGE_TONE[activeRequest.status]}>{copy.dsar.statuses[activeRequest.status]}</StatusBadge>
        </div>

        <section
          data-dsar-sla-panel=""
          data-dsar-sla-days={String(activeSla.remainingDays)}
          data-dsar-sla-overdue={String(activeSla.overdue)}
          aria-labelledby={slaHeadingId}
          className="rounded-[var(--radius-card)] border border-line bg-canvas p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 id={slaHeadingId} className="text-xs font-semibold text-ink">
              {copy.dsar.sla.panelTitle}
            </h4>
            <StatusBadge tone={SLA_BADGE_TONE[activeSla.urgency]}>{copy.dsar.sla.urgency[activeSla.urgency]}</StatusBadge>
          </div>
          <dl className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-ink-muted">{copy.dsar.sla.submittedAtLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{formatComplianceUtc8DateTime(activeRequest.submittedAt)}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.dsar.sla.deadlineLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{activeSla.deadlineUtc8}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.dsar.queue.colSla}</dt>
              <dd className="mt-0.5 font-semibold text-ink">
                {activeSla.overdue
                  ? copy.dsar.sla.overdueLabel
                  : copy.dsar.sla.remainingFormat.replace('{days}', String(activeSla.remainingDays)).replace('{hours}', String(activeSla.remainingHours))}
              </dd>
            </div>
          </dl>
        </section>

        <fieldset className="space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
          <legend className="px-1 text-xs font-semibold text-ink">{copy.dsar.checklist.legend}</legend>
          {DSAR_CHECKLIST_KEYS.map((key) => {
            const inputId = `${checkBaseId}-${key}`
            const checked = activeRequest.checklist[key]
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
                  data-dsar-check={key}
                  checked={checked}
                  disabled={isTerminal}
                  onChange={(event) => handleToggleChecklist(key, event.target.checked)}
                />
                <label htmlFor={inputId} className="flex-1 cursor-pointer text-xs font-medium text-ink">
                  {copy.dsar.checklist[key]}
                </label>
              </div>
            )
          })}
        </fieldset>

        {activeRequest.requestType === 'EXPORT' ? (
          <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
            <h4 className="text-sm font-semibold text-ink">{copy.dsar.actions.exportSectionTitle}</h4>
            <p className="text-xs text-ink-muted">{copy.dsar.actions.exportLead}</p>

            {exportAlert && !checklistEval.allVerified ? (
              <p
                role="alert"
                data-dsar-error="verification_incomplete"
                className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
              >
                {copy.dsar.actions.verificationIncompleteAlert}
              </p>
            ) : null}

            {activeRequest.status === 'EXPORT_READY' ? (
              <article
                data-dsar-export-receipt={activeRequest.requestId}
                className="space-y-2 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-4"
              >
                <h5 className="text-xs font-semibold text-ink">{copy.dsar.receipt.exportTitle}</h5>
                <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                  <div>
                    <dt className="text-ink-muted">{copy.dsar.receipt.bundleRefLabel}</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">{activeRequest.exportBundleRef}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.dsar.receipt.auditRefLabel}</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">{activeRequest.completedAuditRef}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.dsar.receipt.completedAtLabel}</dt>
                    <dd className="mt-0.5 font-medium text-ink">{activeRequest.completedAt ? formatComplianceUtc8DateTime(activeRequest.completedAt) : '—'}</dd>
                  </div>
                </dl>
              </article>
            ) : (
              <div>
                <button
                  type="button"
                  data-dsar-action="complete-export"
                  onClick={handleCompleteExport}
                  className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {copy.dsar.actions.completeExportCta}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {activeRequest.status === 'ERASED_FINAL' ? (
              <article
                data-dsar-erasure-receipt={activeRequest.requestId}
                className="space-y-2 rounded-[var(--radius-card)] border border-ok/25 bg-ok-soft p-4"
              >
                <h4 className="text-sm font-semibold text-ink">{copy.dsar.receipt.erasureTitle}</h4>
                <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="text-ink-muted">{copy.dsar.receipt.auditRefLabel}</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">{activeRequest.completedAuditRef}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.dsar.receipt.completedAtLabel}</dt>
                    <dd className="mt-0.5 font-medium text-ink">{activeRequest.completedAt ? formatComplianceUtc8DateTime(activeRequest.completedAt) : '—'}</dd>
                  </div>
                </dl>
              </article>
            ) : null}

            {!checklistEval.allVerified && activeRequest.erasureReviewRecords.length === 0 ? (
              <div data-dsar-erasure-locked="verification_incomplete">
                <PolicyNotice tone="warn">
                  <p className="font-semibold text-ink">{copy.dsar.actions.erasureLockedTitle}</p>
                  <p className="mt-1 text-xs text-ink-muted">{copy.dsar.actions.erasureLockedBody}</p>
                </PolicyNotice>
              </div>
            ) : (
              <div data-dsar-erasure-gate={activeRequest.requestId} className="space-y-3">
                <PolicyNotice tone="info">{copy.dsar.actions.erasureGateLead}</PolicyNotice>
                <ReviewGate
                  key={activeRequest.requestId}
                  locale={locale}
                  tenantId={activeRequest.tenantId}
                  currentStaffId={currentStaffId}
                  currentStaffDisplayName={formatLocalizedStaffName(currentStaffDisplayName)}
                  defaultActionType="TENANT_FREEZE"
                  externalRecords={activeRequest.erasureReviewRecords}
                  expectedTotpCode={expectedTotpCode}
                  nowProvider={nowProvider}
                  onRecordSubmitted={handleReviewSubmitted}
                  onRecordApproved={handleReviewApproved}
                  onRecordRevoked={handleReviewRevoked}
                />
              </div>
            )}
          </div>
        )}
      </article>
    </div>
  )
}
