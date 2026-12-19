'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'
import { TicketDispositionPanel } from '../queues/five-queues-panel'
import type { OpsEmailChannelMode, OpsTicketRecord, OpsTicketStore } from '../queues/queues-tickets-model'
import { parseTicketStatus, type SupportTicketStatus } from './detail-state'
import { type BadgeTone, OpsModalDialog, ResponsiveTable, StatusBadge } from './primitives'

export { parseTicketStatus, type SupportTicketStatus }

const TICKET_STATUS_ORDER: readonly SupportTicketStatus[] = ['unassigned', 'in_progress', 'replied', 'email_failed_degraded']

const TICKET_STATUS_TONE: Record<SupportTicketStatus, BadgeTone> = {
  unassigned: 'neutral',
  in_progress: 'info',
  replied: 'ok',
  email_failed_degraded: 'danger',
}

export function TicketDetailWorkbench({
  ticketId,
  locale,
  tenantId,
  initialStatus = 'unassigned',
  initialTicket,
  ticketStore,
  currentStaffId,
  currentStaffDisplayName,
  emailChannelMode,
  nowMs,
}: {
  ticketId: string
  locale: string
  tenantId?: string
  initialStatus?: SupportTicketStatus
  initialTicket?: OpsTicketRecord
  ticketStore?: OpsTicketStore
  currentStaffId?: string
  currentStaffDisplayName?: string
  emailChannelMode?: OpsEmailChannelMode
  nowMs?: number
}) {
  const wb = locale === 'en' ? en.workbench : zhCN.workbench
  const td = wb.ticketDetail
  const linkedTenantId = tenantId && tenantId.trim() !== '' ? tenantId.trim() : 'tenant-lookup'

  const [status, setStatus] = useState<SupportTicketStatus>(initialStatus)
  const [claimModalOpen, setClaimModalOpen] = useState(false)
  const [claimNotice, setClaimNotice] = useState('')

  const [replyBody, setReplyBody] = useState('')
  const [replyError, setReplyError] = useState(false)
  const [replyModalOpen, setReplyModalOpen] = useState(false)
  const [replyNotice, setReplyNotice] = useState('')

  const [retryEmailModalOpen, setRetryEmailModalOpen] = useState(false)
  const [retryEmailNotice, setRetryEmailNotice] = useState('')

  const replyTextareaId = useId()
  const replyErrorId = useId()
  const replyTextareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setStatus(initialStatus)
  }, [initialStatus])

  const handleClaimConfirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setClaimNotice(td.claimModal.pendingNotice)
  }

  const handleReplyFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (replyBody.trim() === '') {
      setReplyError(true)
      replyTextareaRef.current?.focus()
      return
    }
    setReplyError(false)
    setReplyNotice('')
    setReplyModalOpen(true)
  }

  const handleReplyConfirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setReplyNotice(td.replyModal.pendingNotice)
  }

  const handleRetryEmailConfirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setRetryEmailNotice(td.retryEmailModal.pendingNotice)
  }

  return (
    <div data-ops-ticket-detail={ticketId} className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label={td.backToOverview} className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <a
            href="/"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 font-medium text-ink hover:bg-surface-hover"
          >
            ← {td.backToOverview}
          </a>
          <span aria-hidden="true">/</span>
          <span className="[overflow-wrap:anywhere] font-medium text-ink">
            {td.ticketIdLabel}: {ticketId}
          </span>
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone="info">{td.slaBadge}</StatusBadge>
          <StatusBadge tone="pending">{wb.common.pendingBadge}</StatusBadge>
        </div>
      </div>

      <section className="grid grid-cols-1 gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-ink-muted">{td.linkedTenantLabel}</p>
          <a
            href={`/tenants/${encodeURIComponent(linkedTenantId)}`}
            className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-brand underline-offset-2 hover:underline [overflow-wrap:anywhere]"
          >
            <span>{linkedTenantId}</span>
            <span className="text-xs">({td.openTenantLink})</span>
          </a>
        </div>

        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-ink-muted">{td.channelLabel}</p>
          <p className="text-sm text-ink">{td.channelValue}</p>
        </div>

        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-ink-muted">
            {td.categoryLabel} / {td.priorityLabel}
          </p>
          <p className="text-sm text-ink">
            {wb.common.emptyDash} · {wb.common.pendingBadge}
          </p>
        </div>

        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-ink-muted">{td.emailDeliveryLabel}</p>
          <p className="text-sm text-ink">{td.emailDeliveryByStatus[status]}</p>
        </div>
      </section>

      <section
        aria-labelledby="ops-ticket-workflow"
        data-ticket-status={status}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="ops-ticket-workflow" className="text-base font-semibold text-ink">
              {td.statusTitle}
            </h2>
            <p className="mt-1 text-sm text-ink-muted">{td.statusSubtitle}</p>
          </div>
          <StatusBadge tone={TICKET_STATUS_TONE[status]}>{td.statuses[status]}</StatusBadge>
        </div>

        <fieldset className="grid grid-cols-1 gap-2.5 border-0 p-0 sm:grid-cols-2 lg:grid-cols-4">
          <legend className="sr-only">{td.statusTitle}</legend>
          {TICKET_STATUS_ORDER.map((item) => {
            const active = status === item
            return (
              <button
                key={item}
                type="button"
                data-ticket-status-preview={item}
                aria-pressed={active}
                onClick={() => setStatus(item)}
                className={`ui-interactive flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3.5 py-2.5 text-left text-sm font-medium ${
                  active ? 'border-brand bg-brand-soft/60 text-ink' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                }`}
              >
                <span className="min-w-0 truncate">{td.statuses[item]}</span>
                <StatusBadge tone={TICKET_STATUS_TONE[item]}>{active ? '●' : '○'}</StatusBadge>
              </button>
            )
          })}
        </fieldset>

        {status === 'email_failed_degraded' ? (
          <div
            role="alert"
            data-email-degraded-alert=""
            className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft px-4 py-3.5 text-ink"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-danger">{td.degradedAlertTitle}</p>
                <p className="mt-1 text-sm leading-6 text-ink">{td.degradedAlertBody}</p>
              </div>
              <button
                type="button"
                data-ops-action="retry-email"
                onClick={() => {
                  setRetryEmailNotice('')
                  setRetryEmailModalOpen(true)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-3.5 text-sm font-medium text-danger hover:bg-surface-hover"
              >
                {td.retryEmailButton}
              </button>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            data-ops-action="claim-ticket"
            onClick={() => {
              setClaimNotice('')
              setClaimModalOpen(true)
            }}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {td.claimButton}
          </button>
        </div>
      </section>

      <TicketDispositionPanel
        locale={locale}
        ticketId={ticketId}
        tenantId={linkedTenantId}
        initialTicket={initialTicket}
        ticketStore={ticketStore}
        currentStaffId={currentStaffId}
        currentStaffDisplayName={currentStaffDisplayName}
        emailChannelMode={emailChannelMode}
        nowMs={nowMs}
      />

      <section
        aria-labelledby="ops-ticket-reply-heading"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <h2 id="ops-ticket-reply-heading" className="text-base font-semibold text-ink">
          {td.replySectionTitle}
        </h2>

        <form onSubmit={handleReplyFormSubmit} className="space-y-3" noValidate>
          <div>
            <label htmlFor={replyTextareaId} className="block text-xs font-medium text-ink-muted">
              {td.replyLabel}
            </label>
            <textarea
              ref={replyTextareaRef}
              id={replyTextareaId}
              name="replyBody"
              rows={4}
              required
              aria-invalid={replyError ? 'true' : 'false'}
              aria-describedby={replyError ? replyErrorId : undefined}
              value={replyBody}
              onChange={(e) => {
                setReplyBody(e.target.value)
                if (replyError && e.target.value.trim() !== '') setReplyError(false)
              }}
              placeholder={td.replyPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {replyError ? (
              <p id={replyErrorId} data-reply-error="" role="alert" className="mt-1 text-xs text-danger">
                {td.replyError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="submit"
              data-ops-action="reply-submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {td.replySubmitButton}
            </button>
          </div>
        </form>
      </section>

      <ResponsiveTable
        caption={td.timelineCaption}
        columns={[td.timelineCols.time, td.timelineCols.event, td.timelineCols.channel, td.timelineCols.status]}
        emptyMessage={td.timelineEmptyRow}
      />

      <OpsModalDialog
        open={claimModalOpen}
        onClose={() => setClaimModalOpen(false)}
        modalId="claim-ticket"
        title={td.claimModal.title}
        subtitle={td.claimModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleClaimConfirm} className="space-y-4">
          {claimNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {claimNotice}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside confirmation modals
              autoFocus
              onClick={() => setClaimModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {td.claimModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>

      <OpsModalDialog
        open={replyModalOpen}
        onClose={() => setReplyModalOpen(false)}
        modalId="reply-confirm"
        title={td.replyModal.title}
        subtitle={td.replyModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleReplyConfirm} className="space-y-4">
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="text-xs font-medium text-ink-muted">{td.replyModal.previewLabel}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-ink [overflow-wrap:anywhere]">{replyBody}</p>
          </div>

          {replyNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {replyNotice}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside confirmation modals
              autoFocus
              onClick={() => setReplyModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {td.replyModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>

      <OpsModalDialog
        open={retryEmailModalOpen}
        onClose={() => setRetryEmailModalOpen(false)}
        modalId="retry-email"
        title={td.retryEmailModal.title}
        subtitle={td.retryEmailModal.subtitle}
        closeLabel={wb.common.close}
      >
        <form onSubmit={handleRetryEmailConfirm} className="space-y-4">
          {retryEmailNotice ? (
            <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] bg-info-soft px-3 py-2 text-xs text-info">
              {retryEmailNotice}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe action inside confirmation modals
              autoFocus
              onClick={() => setRetryEmailModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {wb.common.cancel}
            </button>
            <button
              type="submit"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-on-brand hover:opacity-95"
            >
              {td.retryEmailModal.confirmButton}
            </button>
          </div>
        </form>
      </OpsModalDialog>
    </div>
  )
}
