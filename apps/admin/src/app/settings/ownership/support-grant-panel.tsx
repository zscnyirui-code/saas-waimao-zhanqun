'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  type ActiveSupportGrant,
  type EndedSupportGrantReceipt,
  formatUtcTimestamp,
  type OwnershipSupportMessages,
  redactRawUuid,
  SUPPORT_ACCESS_SCOPE,
  SUPPORT_DURATION_PRESETS,
  type SupportGrantLifecycleState,
  validateSupportGrantInitiation,
} from './ownership-support-model'

export interface SupportGrantPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: OwnershipSupportMessages
  readonly backendConnected: boolean
  readonly loading: boolean
  readonly loadError: boolean
  readonly lifecycle: SupportGrantLifecycleState
  readonly activeGrant: ActiveSupportGrant | null
  readonly endedGrant: EndedSupportGrantReceipt | null
  readonly actionError: string | null
  readonly actionPendingNotice: string | null
  readonly onRetry: () => void
  readonly onGrantAccess: (input: { durationMinutes: number; accessMode: 'READ_ONLY'; ticketRef: string | null }) => Promise<void>
  readonly onRevokeAccess: (grant: ActiveSupportGrant) => Promise<void>
  readonly onPrepareNewGrant: () => void
}

export function SupportGrantPanel({
  locale,
  copy,
  backendConnected,
  loading,
  loadError,
  lifecycle,
  activeGrant,
  endedGrant,
  actionError,
  actionPendingNotice,
  onRetry,
  onGrantAccess,
  onRevokeAccess,
  onPrepareNewGrant,
}: SupportGrantPanelProps) {
  const t = copy.support
  const abuse = copy.abuseGuide
  const durationInputId = useId()
  const durationHintId = `${durationInputId}-hint`
  const ticketInputId = useId()
  const presetBaseId = useId()

  const [durationText, setDurationText] = useState('60')
  const [ticketRefText, setTicketRefText] = useState('')
  const [validationError, setValidationError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [revokingInline, setRevokingInline] = useState(false)

  const resolvePresetLabel = (minutes: number): string => {
    if (minutes === 30) return t.preset30Label
    if (minutes === 120) return t.preset120Label
    return t.preset60Label
  }

  const resolveValidationMessage = (code: 'INVALID_DURATION' | 'DURATION_EXCEEDS_MAX' | 'SCOPE_MUST_BE_READ_ONLY'): string => {
    switch (code) {
      case 'INVALID_DURATION':
        return t.errorInvalidDuration
      case 'DURATION_EXCEEDS_MAX':
        return t.errorDurationExceedsMax
      case 'SCOPE_MUST_BE_READ_ONLY':
        return t.errorScopeReadOnly
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return

    const trimmedDuration = durationText.trim()
    const parsedMinutes = /^\d+$/.test(trimmedDuration) ? Number.parseInt(trimmedDuration, 10) : Number.NaN
    const check = validateSupportGrantInitiation({
      durationMinutes: parsedMinutes,
      accessMode: SUPPORT_ACCESS_SCOPE,
    })

    if (!check.ok) {
      setValidationError(resolveValidationMessage(check.errorCode))
      return
    }

    setValidationError(null)
    setSubmitting(true)
    try {
      const cleanedTicket = ticketRefText.trim() ? redactRawUuid(ticketRefText.trim(), 'TKT') : null
      await onGrantAccess({
        durationMinutes: check.durationMinutes,
        accessMode: check.accessMode,
        ticketRef: cleanedTicket,
      })
      setTicketRefText('')
    } finally {
      setSubmitting(false)
    }
  }

  const handleInlineRevoke = async () => {
    if (!activeGrant || revokingInline) return
    setRevokingInline(true)
    try {
      await onRevokeAccess(activeGrant)
    } finally {
      setRevokingInline(false)
    }
  }

  const displayedError = validationError ?? actionError

  return (
    <div className="min-w-0 space-y-6">
      <section
        data-slot="support-grant-panel"
        aria-labelledby="support-grant-heading"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="support-grant-heading" className="type-h2 text-ink">
                {t.heading}
              </h2>
              <span
                data-slot="support-scope-readonly"
                className="inline-flex items-center rounded-[var(--radius-pill)] border border-info/25 bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info"
              >
                {t.readOnlyLockBadge}
              </span>
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                {t.maxDurationBadge}
              </span>
            </div>
            <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
          </div>
        </div>

        {loadError ? (
          <div
            role="alert"
            data-slot="support-load-error"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium">{t.loadErrorTitle}</p>
              <p className="text-xs text-ink-muted">{t.loadErrorBody}</p>
            </div>
            <Button type="button" variant="outline" data-action="retry-support" onClick={onRetry} className="min-h-11">
              {t.retryButton}
            </Button>
          </div>
        ) : null}

        {!backendConnected && !loadError ? (
          <div
            role="status"
            data-slot="support-backend-pending"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
          >
            <p className="font-medium text-warn">{t.backendPendingTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{t.backendPendingBody}</p>
          </div>
        ) : null}

        {actionPendingNotice ? (
          <div
            role="status"
            data-slot="support-action-pending"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn"
          >
            {actionPendingNotice}
          </div>
        ) : null}

        {displayedError ? (
          <div
            role="alert"
            data-slot="support-grant-error"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            {displayedError}
          </div>
        ) : null}

        {lifecycle === 'NO_ACCESS' ? (
          <div role="status" data-slot="support-grant-noaccess" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-base font-semibold text-ink">{t.noAccessTitle}</p>
              {endedGrant ? <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{endedGrant.code}</span> : null}
            </div>
            <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">
              {endedGrant?.reason === 'REVOKED' ? t.noAccessRevokedBody : t.noAccessExpiredBody}
            </p>
            {endedGrant ? (
              <p className="text-xs text-ink-muted">
                {t.noAccessEndedAtLabel}: {formatUtcTimestamp(endedGrant.endedAt, locale, endedGrant.endedAt)}
              </p>
            ) : null}
            <p className="text-xs text-ink-muted">{t.noAccessAuditHint}</p>
            <div className="pt-1">
              <Button type="button" variant="outline" data-action="prepare-new-support-grant" onClick={onPrepareNewGrant} className="min-h-11">
                {t.prepareNewGrantButton}
              </Button>
            </div>
          </div>
        ) : null}

        {lifecycle === 'LIVE' && activeGrant ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-canvas p-4">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-ink">{t.liveCardTitle}</p>
                <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{activeGrant.code}</span>
              </div>
              <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.liveCardBody}</p>
            </div>
            <Button
              type="button"
              variant="danger"
              data-action="revoke-support-grant-inline"
              disabled={revokingInline}
              aria-busy={revokingInline ? 'true' : undefined}
              onClick={() => void handleInlineRevoke()}
              className="min-h-11"
            >
              {revokingInline ? copy.liveBanner.revokingButton : copy.liveBanner.revokeButton}
            </Button>
          </div>
        ) : null}

        {lifecycle === 'IDLE' ? (
          <form
            data-slot="support-grant-form"
            aria-labelledby="support-grant-heading"
            onSubmit={(event) => void handleSubmit(event)}
            noValidate
            className="space-y-4"
          >
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-ink">{t.durationLegend}</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {SUPPORT_DURATION_PRESETS.map((minutes) => {
                  const radioId = `${presetBaseId}-${minutes}`
                  const isSelected = durationText.trim() === String(minutes)
                  return (
                    <label
                      key={minutes}
                      htmlFor={radioId}
                      className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-sm ${
                        isSelected ? 'border-brand bg-brand-soft font-medium text-ink' : 'border-line bg-canvas text-ink'
                      }`}
                    >
                      <input
                        id={radioId}
                        type="radio"
                        name="supportDurationPreset"
                        value={String(minutes)}
                        checked={isSelected}
                        disabled={submitting || loading}
                        onChange={() => {
                          setDurationText(String(minutes))
                          setValidationError(null)
                        }}
                        className="size-4 shrink-0"
                      />
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{resolvePresetLabel(minutes)}</span>
                    </label>
                  )
                })}
              </div>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor={durationInputId} className="block text-sm font-medium text-ink">
                  {t.customMinutesLabel}
                </label>
                <input
                  id={durationInputId}
                  name="durationMinutes"
                  data-field="support-duration-minutes"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={durationText}
                  disabled={submitting || loading}
                  aria-invalid={validationError ? 'true' : 'false'}
                  aria-describedby={durationHintId}
                  onChange={(event) => {
                    setDurationText(event.target.value)
                    setValidationError(null)
                  }}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink"
                />
                <p id={durationHintId} className="text-xs leading-5 text-ink-muted">
                  {t.customMinutesHint}
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={ticketInputId} className="block text-sm font-medium text-ink">
                  {t.ticketRefLabel}
                </label>
                <input
                  id={ticketInputId}
                  name="ticketRef"
                  data-field="support-ticket-ref"
                  type="text"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={64}
                  placeholder={t.ticketRefPlaceholder}
                  value={ticketRefText}
                  disabled={submitting || loading}
                  onChange={(event) => setTicketRefText(event.target.value)}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle"
                />
              </div>
            </div>

            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <p className="text-xs font-medium text-ink-muted">{t.scopeFieldLabel}</p>
              <p className="mt-1 text-sm font-semibold text-ink">{t.scopeReadOnlyTitle}</p>
              <p className="mt-1 text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.scopeReadOnlyDesc}</p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="submit"
                data-action="grant-support-access"
                disabled={submitting || loading}
                aria-busy={submitting ? 'true' : undefined}
                className="min-h-11"
              >
                {submitting ? t.grantSubmittingButton : t.grantSubmitButton}
              </Button>
            </div>
          </form>
        ) : null}
      </section>

      <aside
        data-slot="ox11-abuse-report-guide"
        aria-labelledby="abuse-report-guide-heading"
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="space-y-1">
          <h2 id="abuse-report-guide-heading" className="text-base font-semibold text-ink">
            {abuse.heading}
          </h2>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{abuse.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button asChild variant="outline" className="min-h-11">
            <Link data-action="ox11-support-tickets" href="/settings/tickets">
              {abuse.supportTicketButton}
            </Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link data-action="ox11-public-abuse-report" href="/report">
              {abuse.publicReportButton}
            </Link>
          </Button>
        </div>
      </aside>
    </div>
  )
}
