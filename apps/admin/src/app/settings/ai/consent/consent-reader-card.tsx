'use client'

import { type RefObject, type UIEvent, useId } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { type AiConsentSnapshot, type AiConsentStatus, canSignAiConsent } from './ai-consent-model'
import type zhMessages from './messages.zh-CN.json'

export type AiConsentCopy = typeof zhMessages

const STATUS_BADGE_CLASS: Record<AiConsentStatus, string> = {
  UNSIGNED: 'bg-surface-muted text-ink-muted border border-line',
  UPGRADE_REQUIRED: 'bg-warn-soft text-warn border border-warn/25',
  SIGNED: 'bg-ok-soft text-ok border border-ok/25',
  REVOKED: 'bg-danger-soft text-danger border border-danger/25',
}

const CLAUSE_KEYS = ['scope', 'zeroRetention', 'routingBoundary', 'subprocessors', 'withdrawal'] as const

export interface ConsentReaderCardProps {
  readonly copy: AiConsentCopy
  readonly snapshot: AiConsentSnapshot
  readonly scrolledToBottom: boolean
  readonly scrollPercent: number
  readonly acknowledged: boolean
  readonly submitting: boolean
  readonly actionError: string | null
  readonly modalOpen?: boolean
  readonly withdrawTriggerRef: RefObject<HTMLButtonElement | null>
  readonly onReaderScroll: (event: UIEvent<HTMLDivElement>) => void
  readonly onAcknowledgeChange: (checked: boolean) => void
  readonly onRequestSign: () => void
  readonly onRequestWithdraw: () => void
}

export function ConsentReaderCard({
  copy,
  snapshot,
  scrolledToBottom,
  scrollPercent,
  acknowledged,
  submitting,
  actionError,
  modalOpen = false,
  withdrawTriggerRef,
  onReaderScroll,
  onAcknowledgeChange,
  onRequestSign,
  onRequestWithdraw,
}: ConsentReaderCardProps) {
  const ackCheckboxId = useId()
  const disabledHintId = useId()

  const canSign = canSignAiConsent({
    legalTemplateFinalized: snapshot.legalTemplateFinalized,
    scrolledToBottom,
    acknowledged,
    isOwner: snapshot.isOwner,
    status: snapshot.status,
    submitting,
  })

  const disabledReason = !snapshot.legalTemplateFinalized
    ? copy.reader.disabledReasonDraft
    : !snapshot.isOwner
      ? copy.reader.disabledReasonReadonly
      : snapshot.status === 'SIGNED'
        ? copy.reader.disabledReasonAlreadySigned
        : !scrolledToBottom
          ? copy.reader.disabledReasonScroll
          : !acknowledged
            ? copy.reader.disabledReasonAcknowledge
            : null

  return (
    <section
      data-consent-status={snapshot.status}
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex items-center rounded-[var(--radius-pill)] px-3 py-1 text-xs font-medium ${STATUS_BADGE_CLASS[snapshot.status]}`}>
              {copy.statusBadges[snapshot.status]}
            </span>

            {!snapshot.legalTemplateFinalized ? (
              <span
                data-watermark="b010-draft"
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-dashed border-warn bg-warn-soft px-3 py-1 font-mono text-xs font-semibold tracking-wide text-warn"
              >
                <Icon name="alertTriangle" size={14} />
                {copy.draftWatermarkBadge}
              </span>
            ) : null}
          </div>

          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.reader.heading}</h2>
        </div>

        <span
          data-scroll-complete={scrolledToBottom ? 'true' : 'false'}
          className={`inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] px-3 py-1 text-xs font-medium tabular-nums ${
            scrolledToBottom ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'
          }`}
        >
          <Icon name={scrolledToBottom ? 'check' : 'clock'} size={14} />
          {scrolledToBottom ? copy.reader.scrollCompleteBadge : copy.reader.scrollPendingBadge.replace('{percent}', String(scrollPercent))}
        </span>
      </div>

      {!snapshot.legalTemplateFinalized ? (
        <div role="note" data-b010-banner="unfinalized" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <p className="text-sm font-semibold text-warn">{copy.draftBannerTitle}</p>
          <p className="mt-1 text-sm leading-relaxed text-ink">{copy.draftBannerBody}</p>
        </div>
      ) : null}

      {!snapshot.isOwner ? (
        <div
          role="note"
          data-readonly-member="true"
          className="rounded-[var(--radius-control)] border border-line-strong bg-surface-muted px-4 py-3 text-sm text-ink-muted"
        >
          {copy.readonlyMemberBanner}
        </div>
      ) : null}

      {snapshot.status === 'REVOKED' && snapshot.formattedWithdrawnAt ? (
        <div role="status" data-consent-revoked="true" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <p className="text-sm font-semibold text-danger">{copy.revoked.heading}</p>
          <p className="mt-1 text-sm leading-relaxed text-ink">{copy.revoked.body.replace('{time}', snapshot.formattedWithdrawnAt)}</p>
        </div>
      ) : null}

      <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3">
        <p className="text-xs font-medium text-ink-muted">{copy.reader.scopeSummaryLabel}</p>
        <p className="mt-1 text-sm text-ink [overflow-wrap:anywhere]">{copy.reader.scopeSummaryValue}</p>
      </div>

      <div className="relative">
        <div
          data-consent-reader="viewport"
          onScroll={onReaderScroll}
          className="max-h-80 space-y-4 overflow-y-auto rounded-[var(--radius-control)] border border-line-strong bg-canvas p-4 md:p-5"
        >
          {CLAUSE_KEYS.map((clauseKey) => {
            const clause = copy.reader.clauses[clauseKey]
            return (
              <article key={clauseKey} className="space-y-1.5 border-b border-line pb-4 last:border-b-0 last:pb-0">
                <h3 className="text-sm font-semibold text-ink">{clause.title}</h3>
                <p className="text-sm leading-relaxed text-ink-muted">{clause.body}</p>
              </article>
            )
          })}
        </div>
      </div>

      {snapshot.status === 'SIGNED' && snapshot.receipt ? (
        <div data-consent-receipt="signed" className="space-y-4 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ok">{copy.receipt.heading}</h3>
            <span className="rounded-[var(--radius-control)] bg-surface px-2.5 py-1 font-mono text-xs font-medium text-ink">
              {snapshot.receipt.receiptCode}
            </span>
          </div>

          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-ink-muted">{copy.receipt.versionLabel}</dt>
              <dd className="mt-0.5 font-mono font-semibold text-ink">{snapshot.receipt.version}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-muted">{copy.receipt.signedAtLabel}</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-ink">{snapshot.receipt.formattedSignedAt}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-muted">{copy.receipt.timeZoneLabel}</dt>
              <dd className="mt-0.5 font-mono text-ink">{snapshot.receipt.tenantTimeZone}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-muted">{copy.receipt.signerLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">{snapshot.receipt.signerDisplayName}</dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center justify-end border-t border-line pt-3">
            <Button
              ref={withdrawTriggerRef}
              type="button"
              variant="outline"
              data-action="open-withdraw-dialog"
              disabled={!snapshot.isOwner || submitting}
              onClick={onRequestWithdraw}
              className="ui-press-outline min-h-11"
            >
              {copy.receipt.withdrawButton}
            </Button>
          </div>
        </div>
      ) : null}

      {actionError ? (
        <p
          role={modalOpen ? 'note' : 'alert'}
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
        >
          {actionError}
        </p>
      ) : null}

      <div className="space-y-3 border-t border-line pt-4">
        <label htmlFor={ackCheckboxId} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-ink">
          <input
            id={ackCheckboxId}
            type="checkbox"
            data-field="consent-acknowledge"
            checked={acknowledged}
            disabled={!snapshot.isOwner || snapshot.status === 'SIGNED' || submitting}
            onChange={(event) => onAcknowledgeChange(event.target.checked)}
            className="size-4 shrink-0 accent-brand"
          />
          <span className="leading-snug">{copy.reader.acknowledgeLabel}</span>
        </label>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {disabledReason ? (
            <p id={disabledHintId} className="min-w-0 flex-1 text-xs text-ink-muted">
              {disabledReason}
            </p>
          ) : (
            <span />
          )}

          <Button
            type="button"
            variant="default"
            data-action="open-sign-stepup"
            disabled={!canSign}
            aria-describedby={disabledReason ? disabledHintId : undefined}
            onClick={onRequestSign}
            className="ui-press-primary min-h-11"
          >
            {submitting ? copy.reader.signingButton : copy.reader.signButton}
          </Button>
        </div>
      </div>
    </section>
  )
}
