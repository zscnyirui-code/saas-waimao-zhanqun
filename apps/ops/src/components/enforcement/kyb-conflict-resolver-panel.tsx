'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { formatKualaLumpurDateTime } from '../review-gate/review-gate-model'
import { type BadgeTone, PolicyNotice, StatusBadge } from '../workbench/primitives'
import {
  createKybReviewSession,
  KYB_DECISIONS,
  type KybCaseStatus,
  type KybCaseVersionSnapshot,
  type KybDecisionKind,
  type KybReviewErrorCode,
  type KybReviewSessionState,
  type KybRiskLevel,
  MIN_KYB_DECISION_REASON_LENGTH,
  reloadLatestKybVersionForReReview,
  submitKybVersionedDecision,
} from './enforcement-kyb-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface KybServerSubmitOutcome {
  readonly ok: boolean
  readonly status?: number
  readonly latestSnapshot?: KybCaseVersionSnapshot
}

export interface KybConflictResolverPanelProps {
  readonly locale: string
  readonly currentStaffId?: string
  readonly currentStaffDisplayName?: string
  readonly initialCase?: KybCaseVersionSnapshot | null
  readonly serverCase?: KybCaseVersionSnapshot | null
  readonly screeningProviderConnected?: boolean
  readonly isLiveConnected?: boolean
  readonly nowProvider?: () => number
  readonly onSubmitDecision?: (payload: {
    readonly caseId: string
    readonly expectedVersion: number
    readonly decision: KybDecisionKind
    readonly decisionReason: string
  }) => Promise<KybServerSubmitOutcome | undefined> | KybServerSubmitOutcome | undefined
}

const STATUS_BADGE_TONE: Record<KybCaseStatus, BadgeTone> = {
  IN_REVIEW: 'info',
  NEEDS_INFO: 'warn',
  APPROVED: 'ok',
  REJECTED: 'danger',
}

const RISK_BADGE_TONE: Record<KybRiskLevel, BadgeTone> = {
  LOW: 'ok',
  MEDIUM: 'warn',
  HIGH: 'danger',
}

const DEFAULT_STAFF_ID = 'e1000000-0000-4000-8000-000000000001'

export function KybConflictResolverPanel({
  locale,
  currentStaffId = DEFAULT_STAFF_ID,
  currentStaffDisplayName,
  initialCase = null,
  serverCase = null,
  screeningProviderConnected = true,
  isLiveConnected = false,
  nowProvider,
  onSubmitDecision,
}: KybConflictResolverPanelProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enMessages.kybConflict : zhMessages.kybConflict
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [session, setSession] = useState<KybReviewSessionState | null>(() =>
    initialCase
      ? createKybReviewSession(initialCase, {
          serverSnapshot: serverCase ?? initialCase,
          screeningProviderConnected,
        })
      : null,
  )
  const [reasonError, setReasonError] = useState<KybReviewErrorCode | null>(null)
  const [bannerError, setBannerError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState<boolean>(false)

  useEffect(() => {
    if (!initialCase) {
      setSession(null)
      return
    }
    setSession((prev) => {
      if (!prev || prev.loadedSnapshot.caseId !== initialCase.caseId) {
        return createKybReviewSession(initialCase, {
          serverSnapshot: serverCase ?? initialCase,
          screeningProviderConnected,
        })
      }
      if (serverCase && serverCase.version !== prev.serverSnapshot.version) {
        return {
          ...prev,
          serverSnapshot: serverCase,
          screeningProviderConnected,
        }
      }
      return {
        ...prev,
        screeningProviderConnected,
      }
    })
  }, [initialCase, serverCase, screeningProviderConnected])

  const headingId = useId()
  const formHeadingId = useId()
  const reasonId = useId()
  const reasonErrorId = useId()
  const diffCaptionId = useId()

  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const conflictAlertRef = useRef<HTMLDivElement>(null)

  if (!session) {
    return (
      <section
        data-kyb-conflict-panel=""
        data-kyb-panel-state="empty"
        aria-labelledby={headingId}
        className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 id={headingId} className="text-base font-semibold text-ink">
              {copy.title}
            </h2>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.subtitle}</p>
          </div>
          <StatusBadge tone={isLiveConnected ? 'ok' : 'pending'}>{isLiveConnected ? copy.liveBadge : copy.pendingBadge}</StatusBadge>
        </div>
        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs text-ink-muted">{copy.emptyState}</p>
      </section>
    )
  }

  const loaded = session.loadedSnapshot
  const highRiskApproveBlocked = !session.screeningProviderConnected && loaded.riskLevel === 'HIGH'

  const handleDecisionSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBannerError(null)

    // 处于 HTTP 409 冲突态时严禁盲目覆盖服务端版本
    if (session.conflict !== null) {
      setBannerError(copy.errors.conflict_reload_required)
      conflictAlertRef.current?.focus()
      return
    }

    const trimmedReason = session.draftReason.trim()
    if (trimmedReason.length < MIN_KYB_DECISION_REASON_LENGTH) {
      setReasonError('reason_too_short')
      reasonRef.current?.focus()
      return
    }
    setReasonError(null)

    if (highRiskApproveBlocked && session.draftDecision === 'APPROVED') {
      setBannerError(copy.errors.screening_unconnected_high_risk)
      return
    }

    setSubmitting(true)
    try {
      let remoteLatest: KybCaseVersionSnapshot | undefined
      let remoteConflict409 = false

      if (onSubmitDecision) {
        const remoteRes = await onSubmitDecision({
          caseId: loaded.caseId,
          expectedVersion: loaded.version,
          decision: session.draftDecision,
          decisionReason: trimmedReason,
        })
        if (remoteRes && (!remoteRes.ok || remoteRes.status === 409)) {
          if (remoteRes.status === 409 || (remoteRes.latestSnapshot && remoteRes.latestSnapshot.version !== loaded.version)) {
            remoteConflict409 = true
            remoteLatest = remoteRes.latestSnapshot
          }
        }
      }

      const outcome = submitKybVersionedDecision(session, {
        decision: session.draftDecision,
        decisionReason: trimmedReason,
        reviewerStaffId: currentStaffId,
        reviewerDisplay: currentStaffDisplayName,
        expectedVersion: loaded.version,
        latestServerSnapshot: remoteLatest,
        forceConflict409: remoteConflict409,
        nowMs: getNowMs(),
      })

      setSession(outcome.session)
      if (!outcome.ok) {
        if (outcome.errorCode === 'reason_too_short') {
          setReasonError('reason_too_short')
          reasonRef.current?.focus()
        } else if (outcome.status === 409) {
          queueMicrotask(() => conflictAlertRef.current?.focus())
        } else {
          setBannerError(copy.errors[outcome.errorCode])
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handleReloadLatest = () => {
    setBannerError(null)
    setReasonError(null)
    setSession((prev) => (prev ? reloadLatestKybVersionForReReview(prev) : null))
    queueMicrotask(() => reasonRef.current?.focus())
  }

  return (
    <section
      data-kyb-conflict-panel={loaded.caseId}
      data-kyb-panel-state={session.conflict ? 'conflict_409' : 'active'}
      data-kyb-loaded-version={String(loaded.version)}
      aria-labelledby={headingId}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="text-base font-semibold text-ink">
            {copy.title}
          </h2>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone="info">{`v${loaded.version}`}</StatusBadge>
          <StatusBadge tone="ok">{copy.liveBadge}</StatusBadge>
        </div>
      </div>

      {highRiskApproveBlocked ? (
        <div data-kyb-screening-hold="" role="status" aria-live="polite">
          <PolicyNotice tone="warn">{copy.screeningHoldBanner}</PolicyNotice>
        </div>
      ) : null}

      <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.meta.caseIdLabel}</dt>
          <dd className="mt-0.5 font-mono font-medium text-ink [overflow-wrap:anywhere]">{loaded.caseId}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.meta.entityLabel}</dt>
          <dd className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">{loaded.tenantName}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.meta.registrationLabel}</dt>
          <dd className="mt-0.5 font-medium text-ink">{`${loaded.registrationCountry} · ${loaded.registrationNo}`}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.meta.loadedVersionLabel}</dt>
          <dd className="mt-0.5 font-mono font-semibold text-ink">{`v${loaded.version}`}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.meta.statusLabel}</dt>
          <dd className="mt-1">
            <StatusBadge tone={STATUS_BADGE_TONE[loaded.status]}>{copy.statuses[loaded.status]}</StatusBadge>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.meta.riskLevelLabel}</dt>
          <dd className="mt-1">
            <StatusBadge tone={RISK_BADGE_TONE[loaded.riskLevel]}>{copy.riskLevels[loaded.riskLevel]}</StatusBadge>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.meta.updatedAtLabel}</dt>
          <dd className="mt-0.5 font-medium text-ink">{formatKualaLumpurDateTime(loaded.updatedAtIso)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.meta.lastReviewerLabel}</dt>
          <dd className="mt-0.5 font-medium text-ink">{loaded.lastReviewerDisplay || copy.meta.noneValue}</dd>
        </div>
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-ink-muted">{copy.meta.uboLabel}</dt>
          <dd className="mt-0.5 text-ink [overflow-wrap:anywhere]">{loaded.uboSummary}</dd>
        </div>
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-ink-muted">{copy.meta.screeningLabel}</dt>
          <dd className="mt-0.5 text-ink [overflow-wrap:anywhere]">{loaded.screeningSummary}</dd>
        </div>
      </dl>

      {session.conflict ? (
        <div
          ref={conflictAlertRef}
          tabIndex={-1}
          role="alert"
          data-kyb-conflict-alert=""
          className="space-y-4 rounded-[var(--radius-card)] border border-danger/35 bg-danger-soft p-4 text-ink"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-danger">{copy.conflict.alertTitle}</h3>
            <p className="text-xs leading-5 text-ink">
              {copy.conflict.alertBody
                .replace('{staleVersion}', String(session.conflict.staleVersion))
                .replace('{latestVersion}', String(session.conflict.latestVersion))}
            </p>
            <p className="text-xs text-ink-muted">{copy.conflict.draftPreservedHint}</p>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs">
              <p className="font-semibold text-ink">{copy.conflict.staleCardTitle.replace('{version}', String(session.conflict.staleVersion))}</p>
              <p className="mt-1 text-ink-muted">
                {`${copy.conflict.draftDecisionLabel}: ${copy.form.decisions[session.conflict.reviewerDraft.decision].title}`}
              </p>
              <p className="mt-1 text-ink [overflow-wrap:anywhere]">{`${copy.conflict.draftReasonLabel}: ${session.conflict.reviewerDraft.decisionReason}`}</p>
            </div>

            <div className="rounded-[var(--radius-control)] border border-warn/35 bg-surface p-3 text-xs">
              <p className="font-semibold text-ink">{copy.conflict.latestCardTitle.replace('{version}', String(session.conflict.latestVersion))}</p>
              <p className="mt-1 text-ink-muted">{`${copy.meta.statusLabel}: ${copy.statuses[session.conflict.latestStatus]}`}</p>
              <p className="mt-1 text-ink">
                {`${copy.meta.updatedAtLabel}: ${session.conflict.latestUpdatedAtUtc8} · ${session.conflict.latestReviewerDisplay || copy.meta.noneValue}`}
              </p>
            </div>
          </div>

          <section
            aria-labelledby={diffCaptionId}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table requires keyboard-scrollable container
            tabIndex={0}
            className="w-full max-w-full overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface"
          >
            <table data-kyb-diff-table="" className="w-full min-w-[540px] border-collapse text-left text-xs">
              <caption id={diffCaptionId} className="border-b border-line bg-surface px-3.5 py-2.5 text-left font-medium text-ink-muted">
                {copy.conflict.tableCaption}
              </caption>
              <thead className="bg-surface-muted/70 font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="border-b border-line px-3.5 py-2 whitespace-nowrap">
                    {copy.conflict.cols.field}
                  </th>
                  <th scope="col" className="border-b border-line px-3.5 py-2 whitespace-nowrap">
                    {copy.conflict.cols.stale.replace('{version}', String(session.conflict.staleVersion))}
                  </th>
                  <th scope="col" className="border-b border-line px-3.5 py-2 whitespace-nowrap">
                    {copy.conflict.cols.latest.replace('{version}', String(session.conflict.latestVersion))}
                  </th>
                  <th scope="col" className="border-b border-line px-3.5 py-2 whitespace-nowrap">
                    {copy.conflict.cols.state}
                  </th>
                </tr>
              </thead>
              <tbody>
                {session.conflict.fields.map((entry) => (
                  <tr
                    key={entry.field}
                    data-diff-field={entry.field}
                    data-diff-changed={entry.changed ? 'true' : 'false'}
                    className={`border-b border-line last:border-b-0 ${entry.changed ? 'bg-warn-soft' : ''}`}
                  >
                    <td className="px-3.5 py-2.5 align-top font-medium text-ink">{copy.conflict.fields[entry.field]}</td>
                    <td className="px-3.5 py-2.5 align-top text-ink-muted [overflow-wrap:anywhere]">{entry.staleValue}</td>
                    <td className="px-3.5 py-2.5 align-top font-medium text-ink [overflow-wrap:anywhere]">{entry.latestValue}</td>
                    <td className="px-3.5 py-2.5 align-top whitespace-nowrap">
                      <StatusBadge tone={entry.changed ? 'warn' : 'neutral'}>
                        {entry.changed ? copy.conflict.changedBadge : copy.conflict.unchangedBadge}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <div className="flex flex-wrap items-center justify-end">
            <button
              type="button"
              data-kyb-action="reload-latest"
              onClick={handleReloadLatest}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.conflict.reloadButton.replace('{version}', String(session.conflict.latestVersion))}
            </button>
          </div>
        </div>
      ) : null}

      <form
        data-kyb-decision-form=""
        aria-labelledby={formHeadingId}
        onSubmit={handleDecisionSubmit}
        noValidate
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={formHeadingId} className="text-sm font-semibold text-ink">
            {copy.form.heading}
          </h3>
          <StatusBadge tone="neutral">{copy.form.expectedVersionBadge.replace('{version}', String(loaded.version))}</StatusBadge>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-ink-muted">{copy.form.decisionLegend}</legend>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {KYB_DECISIONS.map((decisionOption) => {
              const checked = session.draftDecision === decisionOption
              const optionDisabled = decisionOption === 'APPROVED' && highRiskApproveBlocked
              const optionCopy = copy.form.decisions[decisionOption]

              return (
                <label
                  key={decisionOption}
                  className={`ui-interactive flex min-h-11 items-start gap-2.5 rounded-[var(--radius-control)] border p-3 text-xs ${
                    optionDisabled
                      ? 'cursor-not-allowed border-line bg-surface-muted opacity-60'
                      : checked
                        ? 'cursor-pointer border-brand bg-brand-soft text-ink'
                        : 'cursor-pointer border-line bg-surface text-ink hover:bg-surface-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="kybDecision"
                    value={decisionOption}
                    checked={checked}
                    disabled={optionDisabled}
                    onChange={() =>
                      setSession((prev) =>
                        prev
                          ? {
                              ...prev,
                              draftDecision: decisionOption,
                            }
                          : null,
                      )
                    }
                    className="mt-0.5"
                  />
                  <span className="min-w-0 space-y-0.5">
                    <span className="block font-semibold text-ink">{optionCopy.title}</span>
                    <span className="block leading-5 text-ink-muted">{optionCopy.desc}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <div className="min-w-0">
          <label htmlFor={reasonId} className="block text-xs font-medium text-ink-muted">
            {copy.form.reasonLabel}
          </label>
          <textarea
            ref={reasonRef}
            id={reasonId}
            name="kybDecisionReason"
            rows={3}
            required
            aria-invalid={reasonError ? 'true' : 'false'}
            aria-describedby={reasonError ? reasonErrorId : undefined}
            value={session.draftReason}
            onChange={(event) => {
              const nextVal = event.target.value
              setSession((prev) => (prev ? { ...prev, draftReason: nextVal } : null))
              if (reasonError && nextVal.trim().length >= MIN_KYB_DECISION_REASON_LENGTH) {
                setReasonError(null)
              }
            }}
            placeholder={copy.form.reasonPlaceholder}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
          {reasonError ? (
            <p id={reasonErrorId} role="alert" className="mt-1 text-xs text-danger">
              {copy.errors[reasonError]}
            </p>
          ) : null}
        </div>

        {bannerError ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
            {bannerError}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end">
          <button
            type="submit"
            disabled={submitting}
            aria-disabled={session.conflict ? 'true' : undefined}
            data-kyb-action="submit-decision"
            className={`inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-4 text-sm font-medium ${
              session.conflict
                ? 'cursor-not-allowed border border-line bg-surface-muted text-ink-muted'
                : 'ui-interactive ui-press-primary bg-brand text-on-brand hover:bg-brand-strong disabled:opacity-50'
            }`}
          >
            {session.conflict ? copy.form.blockedSubmitButton : copy.form.submitButton}
          </button>
        </div>
      </form>

      {session.lastReceipt && !session.conflict ? (
        <article
          data-kyb-decision-receipt={session.lastReceipt.auditRef}
          className="space-y-2.5 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-4 text-xs text-ink"
        >
          <h4 className="font-semibold text-ink">{copy.receipt.heading}</h4>
          <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-ink-muted">{copy.receipt.versionTransitionLabel}</dt>
              <dd className="mt-0.5 font-mono font-semibold text-ink">{`v${session.lastReceipt.previousVersion} → v${session.lastReceipt.committedVersion}`}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.receipt.decisionLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{copy.statuses[session.lastReceipt.decision]}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.receipt.payoutHoldLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">
                {session.lastReceipt.payoutHoldActive ? copy.receipt.payoutHeldValue : copy.receipt.payoutReleasedValue}
              </dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.receipt.reviewerLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{session.lastReceipt.reviewerDisplay}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.receipt.committedAtLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{session.lastReceipt.committedAtUtc8}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.receipt.auditRefLabel}</dt>
              <dd className="mt-0.5 font-mono font-medium text-ink">{session.lastReceipt.auditRef}</dd>
            </div>
          </dl>
        </article>
      ) : null}
    </section>
  )
}
