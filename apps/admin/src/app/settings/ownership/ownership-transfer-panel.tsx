'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useId, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { StepUpDialog } from '@/components/ui/step-up-dialog'
import {
  type ActiveOwnershipTransfer,
  canManageOwnershipTransfer,
  computeRemainingMs,
  formatCountdown,
  formatUtcTimestamp,
  type OwnershipSupportMessages,
  type TransferCandidateMember,
  validateTransferInitiation,
  type WorkspaceActorRole,
} from './ownership-support-model'

export interface OwnershipTransferPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: OwnershipSupportMessages
  readonly actorRole: WorkspaceActorRole
  readonly candidates: readonly TransferCandidateMember[]
  readonly activeTransfer: ActiveOwnershipTransfer | null
  readonly backendConnected: boolean
  readonly loading: boolean
  readonly loadError: boolean
  readonly nowMs: number
  readonly receiptMessage: string | null
  readonly actionError: string | null
  readonly actionPendingNotice: string | null
  readonly onRetry: () => void
  readonly onInitiateTransfer: (candidate: TransferCandidateMember, totpCode: string) => Promise<void>
  readonly onCancelTransfer: (transfer: ActiveOwnershipTransfer) => Promise<void>
}

export function OwnershipTransferPanel({
  locale,
  copy,
  actorRole,
  candidates,
  activeTransfer,
  backendConnected,
  loading,
  loadError,
  nowMs,
  receiptMessage,
  actionError,
  actionPendingNotice,
  onRetry,
  onInitiateTransfer,
  onCancelTransfer,
}: OwnershipTransferPanelProps) {
  const t = copy.ownership
  const recipientSelectId = useId()
  const riskCheckboxId = useId()

  const [selectedCandidateCode, setSelectedCandidateCode] = useState('')
  const [riskAccepted, setRiskAccepted] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [pendingCandidate, setPendingCandidate] = useState<TransferCandidateMember | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  const isOwner = canManageOwnershipTransfer(actorRole)

  const resolveValidationMessage = (code: 'NOT_OWNER' | 'RECIPIENT_REQUIRED' | 'INVALID_RECIPIENT' | 'RISK_NOT_ACCEPTED'): string => {
    switch (code) {
      case 'NOT_OWNER':
        return t.errorNotOwner
      case 'RECIPIENT_REQUIRED':
        return t.errorRecipientRequired
      case 'INVALID_RECIPIENT':
        return t.errorInvalidRecipient
      case 'RISK_NOT_ACCEPTED':
        return t.errorRiskRequired
    }
  }

  const handleOpenStepUp = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return

    const check = validateTransferInitiation({
      actorRole,
      selectedCandidateCode,
      candidates,
      riskAccepted,
    })

    if (!check.ok) {
      setValidationError(resolveValidationMessage(check.errorCode))
      return
    }

    setValidationError(null)
    setPendingCandidate(check.candidate)
    setStepUpOpen(true)
  }

  const handleStepUpVerified = async (totpCode: string) => {
    const target = pendingCandidate
    setStepUpOpen(false)
    if (!target || submitting) return

    setSubmitting(true)
    setValidationError(null)
    try {
      await onInitiateTransfer(target, totpCode)
      setSelectedCandidateCode('')
      setRiskAccepted(false)
      setPendingCandidate(null)
    } finally {
      setSubmitting(false)
    }
  }

  const handleCancelActiveTransfer = async () => {
    if (!activeTransfer || cancelling) return
    setCancelling(true)
    try {
      await onCancelTransfer(activeTransfer)
    } finally {
      setCancelling(false)
    }
  }

  const displayedError = validationError ?? actionError
  const remainingCoolingMs = activeTransfer ? computeRemainingMs(activeTransfer.coolingOffUntil, nowMs) : 0
  const formattedCoolingCountdown = formatCountdown(remainingCoolingMs, locale)

  return (
    <section
      data-slot="ownership-transfer-panel"
      aria-labelledby="ownership-transfer-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="ownership-transfer-heading" className="type-h2 text-ink">
              {t.heading}
            </h2>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {t.ownerOnlyBadge}
            </span>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/25 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
              {t.coolingBadge}
            </span>
          </div>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
        </div>
      </div>

      {loadError ? (
        <div
          role="alert"
          data-slot="ownership-load-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{t.loadErrorTitle}</p>
            <p className="text-xs text-ink-muted">{t.loadErrorBody}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-ownership" onClick={onRetry} className="min-h-11">
            {t.retryButton}
          </Button>
        </div>
      ) : null}

      {!isOwner && !loadError ? (
        <div
          role="status"
          data-slot="ownership-forbidden"
          className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft/70 p-4 text-sm text-ink"
        >
          <p className="font-semibold text-danger">{t.forbiddenTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.forbiddenBody}</p>
        </div>
      ) : null}

      {isOwner && !backendConnected && !loadError ? (
        <div
          role="status"
          data-slot="ownership-backend-pending"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
        >
          <p className="font-medium text-warn">{t.backendPendingTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{t.backendPendingBody}</p>
        </div>
      ) : null}

      {actionPendingNotice ? (
        <div
          role="status"
          data-slot="ownership-action-pending"
          className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn"
        >
          {actionPendingNotice}
        </div>
      ) : null}

      {displayedError ? (
        <div
          role="alert"
          data-slot="ownership-error"
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          {displayedError}
        </div>
      ) : null}

      {receiptMessage ? (
        <div
          role="status"
          data-slot="ownership-receipt"
          className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
        >
          {receiptMessage}
        </div>
      ) : null}

      {isOwner && activeTransfer ? (
        <div data-slot="ownership-cooling-off" className="space-y-4 rounded-[var(--radius-control)] border border-warn/30 bg-canvas p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-base font-semibold text-ink">{activeTransfer.status === 'PENDING' ? t.pendingTitle : t.coolingTitle}</p>
                <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{activeTransfer.code}</span>
              </div>
              {activeTransfer.status === 'PENDING' ? null : (
                <>
                  <p className="text-xs text-ink-muted">{t.coolingCountdownLabel}</p>
                  <p data-slot="cooling-off-countdown" aria-live="polite" aria-atomic="true" className="font-mono text-xl font-semibold text-warn">
                    {formattedCoolingCountdown}
                  </p>
                </>
              )}
            </div>

            <Button
              type="button"
              variant="danger"
              data-action="cancel-ownership-transfer"
              disabled={cancelling}
              aria-busy={cancelling ? 'true' : undefined}
              onClick={() => void handleCancelActiveTransfer()}
              className="min-h-11"
            >
              {cancelling ? t.cancellingButton : t.cancelButton}
            </Button>
          </div>

          <dl className="grid gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 text-sm sm:grid-cols-3">
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs text-ink-muted">{t.coolingRecipientLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                {activeTransfer.recipientName}
                {activeTransfer.recipientEmail ? ` (${activeTransfer.recipientEmail})` : ''}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs text-ink-muted">{t.coolingConfirmStatusLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                {activeTransfer.toConfirmed ? t.coolingDualConfirmed : t.coolingAwaitingRecipient}
              </dd>
            </div>
            {activeTransfer.status === 'PENDING' ? null : (
              <div className="min-w-0 space-y-0.5">
                <dt className="text-xs text-ink-muted">{t.coolingUntilLabel}</dt>
                <dd className="font-mono text-xs font-medium text-ink">
                  <ReaderTime value={formatUtcTimestamp(activeTransfer.coolingOffUntil, locale, activeTransfer.coolingOffUntil)} />
                </dd>
              </div>
            )}
          </dl>

          <p
            data-slot="cooling-off-privilege-guard"
            className="rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-3.5 py-2.5 text-xs leading-5 text-ink"
          >
            {t.coolingPrivilegeGuard}
          </p>
        </div>
      ) : null}

      {isOwner && !activeTransfer ? (
        <form data-slot="ownership-transfer-form" aria-labelledby="ownership-transfer-heading" onSubmit={handleOpenStepUp} noValidate className="space-y-4">
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs font-semibold text-ink">{t.safeguardsHeading}</p>
            <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs leading-5 text-ink-muted">
              <li>{t.safeguardStepUp}</li>
              <li>{t.safeguardDualConfirm}</li>
              <li>{t.safeguardCoolingOff}</li>
            </ol>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={recipientSelectId} className="block text-sm font-medium text-ink">
              {t.recipientLabel}
            </label>
            <select
              id={recipientSelectId}
              name="recipientCode"
              data-field="transfer-recipient"
              value={selectedCandidateCode}
              disabled={loading || submitting}
              aria-invalid={validationError && !selectedCandidateCode ? 'true' : 'false'}
              onChange={(event) => {
                setSelectedCandidateCode(event.target.value)
                setValidationError(null)
              }}
              className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="">{t.recipientPlaceholder}</option>
              {candidates.map((member) => {
                const roleLabel = t.roleLabels[member.role] ?? member.role
                const suffix = member.email ? ` (${member.email})` : ''
                return (
                  <option key={member.code} value={member.code}>
                    {`${member.displayName}${suffix} · ${roleLabel}`}
                  </option>
                )
              })}
            </select>
            {candidates.length === 0 ? <p className="text-xs text-ink-muted">{t.noCandidatesHint}</p> : null}
          </div>

          <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2">
            <label htmlFor={riskCheckboxId} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm leading-5 text-ink">
              <input
                id={riskCheckboxId}
                name="riskAccepted"
                type="checkbox"
                data-field="transfer-risk-ack"
                checked={riskAccepted}
                disabled={submitting}
                aria-invalid={validationError && !riskAccepted ? 'true' : 'false'}
                onChange={(event) => {
                  setRiskAccepted(event.target.checked)
                  setValidationError(null)
                }}
                className="size-4 shrink-0 rounded border-line-strong"
              />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t.riskAckLabel}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="submit"
              variant="danger"
              data-action="open-transfer-stepup"
              disabled={submitting || loading}
              aria-busy={submitting ? 'true' : undefined}
              className="min-h-11"
            >
              {submitting ? t.submittingButton : t.submitButton}
            </Button>
          </div>
        </form>
      ) : null}

      <StepUpDialog
        open={stepUpOpen}
        locale={locale}
        actionTitle={t.stepUpTitle}
        riskSummary={t.stepUpSummary}
        onClose={() => setStepUpOpen(false)}
        onVerified={(code) => {
          void handleStepUpVerified(code)
        }}
      />
    </section>
  )
}
