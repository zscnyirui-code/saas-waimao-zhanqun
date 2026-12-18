'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { TenantDirectoryDialog } from './tenant-directory-dialog'
import {
  formatIntegerBigInt,
  INSPECTION_REASON_PRESET_KEYS,
  type InspectionReasonErrorCode,
  type InspectionReasonPresetKey,
  type Tenant360AuditReceipt,
  type Tenant360Summary,
  type Tenant360ViewState,
  type TenantDirectoryMessages,
  validateInspectionReason,
} from './tenant-directory-model'

export interface InspectionTargetRef {
  readonly safeKey: string
  readonly shortRef: string
  readonly lookupId: string
  readonly merchantName: string
  readonly primaryDomain: string
}

export interface Tenant360PanelProps {
  readonly copy: TenantDirectoryMessages
  readonly dialogOpen: boolean
  readonly dialogSubmitting: boolean
  readonly dialogTarget: InspectionTargetRef | null
  readonly onDialogOpenChange: (open: boolean) => void
  readonly onConfirmInspection: (target: InspectionTargetRef, validatedReason: string) => Promise<void>
  readonly panelState: Tenant360ViewState
  readonly activeTarget: InspectionTargetRef | null
  readonly summary: Tenant360Summary | null
  readonly httpStatus: number | null
  readonly auditHistory: readonly Tenant360AuditReceipt[]
  readonly onRetryLastInspection: () => void
  readonly onAnnounce: (text: string) => void
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

export function Tenant360Panel({
  copy,
  dialogOpen,
  dialogSubmitting,
  dialogTarget,
  onDialogOpenChange,
  onConfirmInspection,
  panelState,
  activeTarget,
  summary,
  httpStatus,
  auditHistory,
  onRetryLastInspection,
  onAnnounce,
  viewportMode = 'auto',
}: Tenant360PanelProps) {
  const presetSelectId = useId()
  const reasonTextareaId = useId()
  const reasonHintId = useId()
  const reasonErrorId = useId()
  const sectionHeadingId = useId()

  const reasonTextareaRef = useRef<HTMLTextAreaElement>(null)

  const [selectedPreset, setSelectedPreset] = useState<InspectionReasonPresetKey>('ROUTINE_INSPECTION')
  const [draftReason, setDraftReason] = useState<string>(copy.reasonDialog.presets.ROUTINE_INSPECTION)
  const [reasonError, setReasonError] = useState<InspectionReasonErrorCode | null>(null)
  const [hasBlurredReason, setHasBlurredReason] = useState(false)

  useEffect(() => {
    if (dialogOpen) {
      setSelectedPreset('ROUTINE_INSPECTION')
      setDraftReason(copy.reasonDialog.presets.ROUTINE_INSPECTION)
      setReasonError(null)
      setHasBlurredReason(false)
    }
  }, [dialogOpen, copy.reasonDialog.presets.ROUTINE_INSPECTION])

  function handlePresetChange(nextPreset: InspectionReasonPresetKey) {
    setSelectedPreset(nextPreset)
    if (nextPreset !== 'CUSTOM') {
      const presetText = copy.reasonDialog.presets[nextPreset]
      setDraftReason(presetText)
      setReasonError(null)
    }
  }

  function handleReasonInput(nextValue: string) {
    setDraftReason(nextValue)
    if (reasonError) {
      const checked = validateInspectionReason(nextValue)
      if (checked.ok) {
        setReasonError(null)
      }
    }
  }

  function handleReasonBlur() {
    setHasBlurredReason(true)
    const checked = validateInspectionReason(draftReason)
    if (!checked.ok) {
      setReasonError(checked.errorCode)
    }
  }

  async function handleReasonFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!dialogTarget || dialogSubmitting) return

    const checked = validateInspectionReason(draftReason)
    if (!checked.ok) {
      setHasBlurredReason(true)
      setReasonError(checked.errorCode)
      onAnnounce(copy.liveAnnouncer.reasonValidationBlocked)
      reasonTextareaRef.current?.focus()
      return
    }

    setReasonError(null)
    await onConfirmInspection(dialogTarget, checked.trimmed)
  }

  const showReasonError = reasonError !== null && (hasBlurredReason || reasonError !== null)

  return (
    <>
      <TenantDirectoryDialog
        id="tenant-360-reason-dialog"
        open={dialogOpen}
        onOpenChange={onDialogOpenChange}
        title={copy.reasonDialog.title}
        description={copy.reasonDialog.description}
        closeLabel={copy.reasonDialog.closeButton}
        preventDismiss={dialogSubmitting}
        viewportMode={viewportMode}
      >
        <form data-tenant-360-reason-form="" noValidate onSubmit={handleReasonFormSubmit} className="min-w-0 space-y-4">
          {dialogTarget ? (
            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 py-2.5 text-xs">
              <span className="font-medium text-ink-muted">{copy.reasonDialog.targetTenantLabel}: </span>
              <span className="font-semibold text-ink [overflow-wrap:anywhere]">
                {dialogTarget.shortRef} · {dialogTarget.merchantName}
              </span>
            </div>
          ) : null}

          <div className="min-w-0 space-y-1">
            <label htmlFor={presetSelectId} className="block text-xs font-medium text-ink">
              {copy.reasonDialog.presetLabel}
            </label>
            <select
              id={presetSelectId}
              name="reasonPreset"
              value={selectedPreset}
              onChange={(e) => handlePresetChange(e.target.value as InspectionReasonPresetKey)}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {INSPECTION_REASON_PRESET_KEYS.map((presetKey) => (
                <option key={presetKey} value={presetKey}>
                  {copy.reasonDialog.presets[presetKey]}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={reasonTextareaId} className="block text-xs font-medium text-ink">
              {copy.reasonDialog.reasonInputLabel}
            </label>
            <textarea
              id={reasonTextareaId}
              ref={reasonTextareaRef}
              name="inspectionReason"
              rows={3}
              required
              minLength={4}
              maxLength={2000}
              value={draftReason}
              placeholder={copy.reasonDialog.reasonInputPlaceholder}
              aria-invalid={showReasonError ? 'true' : 'false'}
              aria-describedby={showReasonError ? `${reasonHintId} ${reasonErrorId}` : reasonHintId}
              onChange={(e) => handleReasonInput(e.target.value)}
              onBlur={handleReasonBlur}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
            <p id={reasonHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.reasonDialog.reasonInputHint}
            </p>
            {showReasonError && reasonError ? (
              <p id={reasonErrorId} data-reason-error={reasonError} role="alert" className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                {copy.errors[reasonError]}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              data-reason-dialog-action="cancel"
              disabled={dialogSubmitting}
              onClick={() => onDialogOpenChange(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
            >
              {copy.reasonDialog.cancelButton}
            </button>
            <button
              type="submit"
              data-reason-dialog-action="confirm"
              disabled={dialogSubmitting}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-45"
            >
              {copy.reasonDialog.confirmButton}
            </button>
          </div>
        </form>
      </TenantDirectoryDialog>

      <section
        data-tenant-360-panel=""
        data-tenant-360-state={panelState}
        data-http-status={httpStatus ?? undefined}
        aria-labelledby={sectionHeadingId}
        aria-busy={panelState === 'loading' ? 'true' : undefined}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <h2 id={sectionHeadingId} className="type-h2 text-ink">
          {copy.tenant360.sectionTitle}
        </h2>

        {panelState === 'idle' ? (
          <div className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3">
            <h3 className="type-h3 text-ink">{copy.tenant360.idleTitle}</h3>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.tenant360.idleBody}</p>
          </div>
        ) : null}

        {panelState === 'loading' ? (
          <div className="min-w-0 space-y-4">
            <div className="flex items-center gap-3 text-xs text-ink-muted">
              <progress aria-label={copy.tenant360.loadingTitle} className="h-2 w-28 accent-brand" />
              <span>{copy.tenant360.loadingTitle}</span>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2, 3, 4].map((idx) => (
                <div key={idx} aria-hidden="true" className="space-y-2 rounded-[var(--radius-control)] border border-line p-4">
                  <div className="h-4 w-1/2 rounded bg-surface-muted motion-safe:animate-pulse" />
                  <div className="h-4 w-3/4 rounded bg-surface-muted motion-safe:animate-pulse" />
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {panelState === 'not_found' ? (
          <div role="alert" className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-warn bg-warn-soft px-4 py-3 text-warn">
            <h3 className="type-h3 font-semibold">
              {copy.tenant360.notFoundTitle}
              {activeTarget ? ` · ${activeTarget.shortRef}` : ''}
            </h3>
            <p className="text-xs text-ink [overflow-wrap:anywhere]">{copy.tenant360.notFoundBody}</p>
          </div>
        ) : null}

        {panelState === 'forbidden' ? (
          <div role="alert" className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-warn bg-warn-soft px-4 py-3 text-warn">
            <h3 className="type-h3 font-semibold">{copy.tenant360.forbiddenTitle}</h3>
            <p className="text-xs text-ink [overflow-wrap:anywhere]">{copy.tenant360.forbiddenBody}</p>
          </div>
        ) : null}

        {panelState === 'error' ? (
          <div className="min-w-0 space-y-3">
            <div role="alert" className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-danger">
              <h3 className="type-h3 font-semibold">{copy.tenant360.errorTitle}</h3>
              <p className="text-xs [overflow-wrap:anywhere]">{copy.tenant360.errorBody}</p>
            </div>
            <div>
              <button
                type="button"
                data-tenant-360-action="retry"
                onClick={onRetryLastInspection}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.tenant360.retryAction}
              </button>
            </div>
          </div>
        ) : null}

        {panelState === 'ready' && summary ? (
          <div className="min-w-0 space-y-4">
            <div data-tenant-360-audit-receipt="" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-ok bg-ok-soft px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="type-h3 font-semibold text-ok">{copy.tenant360.receipt.title}</h3>
                <span className="rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 text-xs font-semibold text-ink">
                  {copy.tenant360.receipt.auditRefLabel}: {summary.auditReceipt.auditReceiptRef}
                </span>
              </div>
              <dl className="grid grid-cols-1 gap-2 text-xs text-ink sm:grid-cols-2 lg:grid-cols-4">
                <div className="min-w-0">
                  <dt className="text-ink-muted">{copy.tenant360.receipt.tenantRefLabel}</dt>
                  <dd className="font-medium [overflow-wrap:anywhere]">
                    {summary.auditReceipt.tenantShortRef} · {summary.auditReceipt.merchantName}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink-muted">{copy.tenant360.receipt.reasonLabel}</dt>
                  <dd className="font-medium [overflow-wrap:anywhere]">{summary.auditReceipt.reason}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink-muted">{copy.tenant360.receipt.inspectedAtLabel}</dt>
                  <dd className="font-medium">{summary.auditReceipt.inspectedAtUtc8}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-ink-muted">{copy.tenant360.receipt.sessionCountLabel}</dt>
                  <dd data-audit-history-count="" className="font-semibold">
                    {auditHistory.length}
                  </dd>
                </div>
              </dl>
            </div>

            <div
              data-jit-readonly-notice=""
              className="min-w-0 rounded-[var(--radius-control)] border border-info bg-info-soft px-4 py-3 text-xs font-medium text-info [overflow-wrap:anywhere]"
            >
              {copy.tenant360.jitReadonlyNotice}
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {/* 维度 1：账户状态 */}
              <article data-tenant-360-dimension="account_status" className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 font-semibold text-ink">{copy.tenant360.cards.accountStatus.title}</h3>
                <dl className="space-y-1.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.accountStatus.accountLabel}</dt>
                    <dd className="font-medium text-ink">{copy.accountStatuses[summary.accountStatusCard.accountStatus]}</dd>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.accountStatus.siteLabel}</dt>
                    <dd className="font-medium text-ink">{copy.siteStatuses[summary.accountStatusCard.siteStatus]}</dd>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.accountStatus.countryLabel}</dt>
                    <dd className="font-medium text-ink">{summary.accountStatusCard.countryCode}</dd>
                  </div>
                  <div className="min-w-0 space-y-1">
                    <dt className="text-ink-muted">{copy.tenant360.cards.accountStatus.riskLabel}</dt>
                    <dd className="flex flex-wrap gap-1">
                      {summary.accountStatusCard.riskFlags.map((flag) => (
                        <span
                          key={flag}
                          className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                            flag === 'NONE' ? 'bg-surface text-ink-muted' : 'bg-warn-soft text-warn'
                          }`}
                        >
                          {copy.riskFlags[flag]}
                        </span>
                      ))}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.accountStatus.updatedLabel}</dt>
                    <dd className="text-ink">{summary.accountStatusCard.updatedAtUtc8}</dd>
                  </div>
                </dl>
              </article>

              {/* 维度 2：钱包余额 */}
              <article data-tenant-360-dimension="wallet_balance" className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 font-semibold text-ink">{copy.tenant360.cards.walletBalance.title}</h3>
                <dl className="space-y-2 text-xs">
                  <div className="min-w-0 space-y-1">
                    <dt className="text-ink-muted">{copy.tenant360.cards.walletBalance.balancesLabel}</dt>
                    {summary.walletBalanceCard.walletConnected && summary.walletBalanceCard.wallets.length > 0 ? (
                      <dd className="space-y-1">
                        {summary.walletBalanceCard.wallets.map((w) => (
                          <div key={w.currency} className="font-semibold tabular-nums text-ink [overflow-wrap:anywhere]">
                            {w.formatted}
                          </div>
                        ))}
                      </dd>
                    ) : (
                      <dd className="font-medium text-ink-muted">{copy.tenant360.cards.walletBalance.unconnectedText}</dd>
                    )}
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.walletBalance.creditHoldLabel}</dt>
                    <dd className={summary.walletBalanceCard.creditHoldActive ? 'font-medium text-danger' : 'font-medium text-ok'}>
                      {summary.walletBalanceCard.creditHoldActive
                        ? copy.tenant360.cards.walletBalance.creditHoldActive
                        : copy.tenant360.cards.walletBalance.creditHoldClear}
                    </dd>
                  </div>
                </dl>
              </article>

              {/* 维度 3：信任等级 */}
              <article data-tenant-360-dimension="trust_tier" className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 font-semibold text-ink">{copy.tenant360.cards.trustTier.title}</h3>
                <dl className="space-y-1.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.trustTier.tierLabel}</dt>
                    <dd className="font-semibold text-ink">{copy.trustTiers[summary.trustTierCard.trustTier]}</dd>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.trustTier.verificationLabel}</dt>
                    <dd className="font-medium text-ink">{copy.tenant360.cards.trustTier.verificationStatuses[summary.trustTierCard.verificationStatus]}</dd>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.trustTier.openReportsLabel}</dt>
                    <dd className="font-medium tabular-nums text-ink">
                      {summary.trustTierCard.openAbuseReports === null
                        ? copy.kpis.notConnectedValue
                        : formatIntegerBigInt(BigInt(summary.trustTierCard.openAbuseReports))}
                    </dd>
                  </div>
                </dl>
              </article>

              {/* 维度 4：模型资格 */}
              <article
                data-tenant-360-dimension="model_eligibility"
                className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
              >
                <h3 className="type-h3 font-semibold text-ink">{copy.tenant360.cards.modelEligibility.title}</h3>
                <dl className="space-y-1.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.modelEligibility.statusLabel}</dt>
                    <dd className="font-medium text-ink">{copy.tenant360.cards.modelEligibility.statuses[summary.modelEligibilityCard.eligibilityStatus]}</dd>
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <dt className="text-ink-muted">{copy.tenant360.cards.modelEligibility.profileLabel}</dt>
                    <dd className="font-medium text-ink [overflow-wrap:anywhere]">{summary.modelEligibilityCard.profileCode}</dd>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-ink-muted">{copy.tenant360.cards.modelEligibility.quotaUsageLabel}</dt>
                    <dd className="font-medium tabular-nums text-ink">
                      {summary.modelEligibilityCard.dailyQuotaUsedUnits !== null && summary.modelEligibilityCard.dailyQuotaCapUnits !== null
                        ? `${formatIntegerBigInt(summary.modelEligibilityCard.dailyQuotaUsedUnits)} / ${formatIntegerBigInt(summary.modelEligibilityCard.dailyQuotaCapUnits)}`
                        : copy.kpis.notConnectedValue}
                    </dd>
                  </div>
                </dl>
              </article>

              {/* 维度 5：最近工作流失败 */}
              <article
                data-tenant-360-dimension="recent_workflow_failures"
                className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4 md:col-span-2 lg:col-span-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="type-h3 font-semibold text-ink">{copy.tenant360.cards.recentWorkflowFailures.title}</h3>
                  <span className="rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 text-xs font-medium tabular-nums text-ink">
                    {copy.tenant360.cards.recentWorkflowFailures.count24hLabel}:{' '}
                    {summary.recentWorkflowFailuresCard.failedCount24h === null
                      ? copy.tenant360.cards.recentWorkflowFailures.unconnectedText
                      : formatIntegerBigInt(BigInt(summary.recentWorkflowFailuresCard.failedCount24h))}
                  </span>
                </div>

                {summary.recentWorkflowFailuresCard.failedCount24h === null && summary.recentWorkflowFailuresCard.recentFailures.length === 0 ? (
                  <p className="text-xs text-ink-muted">{copy.tenant360.cards.recentWorkflowFailures.unconnectedText}</p>
                ) : summary.recentWorkflowFailuresCard.recentFailures.length === 0 ? (
                  <p className="text-xs text-ok">{copy.tenant360.cards.recentWorkflowFailures.healthyZeroText}</p>
                ) : (
                  <ul className="space-y-2 text-xs">
                    {summary.recentWorkflowFailuresCard.recentFailures.map((wf) => (
                      <li
                        key={`${wf.workflowShortRef}-${wf.failedAtUtc8}`}
                        className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-ink [overflow-wrap:anywhere]">
                            {copy.tenant360.cards.recentWorkflowFailures.workflowRefLabel}: {wf.workflowShortRef} · {wf.workflowCode}
                          </span>
                          <span className="text-ink-muted">
                            {copy.tenant360.cards.recentWorkflowFailures.failedAtLabel}: {wf.failedAtUtc8}
                          </span>
                        </div>
                        <p className="mt-1 font-medium text-danger [overflow-wrap:anywhere]">
                          {copy.tenant360.cards.recentWorkflowFailures.failureCodeLabel}: {wf.failureCode}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            </div>
          </div>
        ) : null}
      </section>
    </>
  )
}
