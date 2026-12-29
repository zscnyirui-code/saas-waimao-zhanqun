'use client'

import { useId } from 'react'
import type { NormalizedOwnRequest, RefundInvoiceMessages } from './wallet-refund-invoice-model'

/** What this workspace has already sent, with the status staff last set. */
export function WalletOwnRequestsPanel({ copy, locale, requests }: { copy: RefundInvoiceMessages; locale: string; requests: readonly NormalizedOwnRequest[] }) {
  const headingId = useId()
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const statuses = copy.requests.statuses as Readonly<Record<string, string>>
  const refundNext = copy.requests.refundNext as Readonly<Record<string, string>>
  return (
    <section
      aria-labelledby={headingId}
      data-section="own-requests"
      className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
        {copy.requests.sectionTitle}
      </h2>
      {requests.length === 0 ? (
        <p className="type-caption text-ink-muted">{copy.requests.empty}</p>
      ) : (
        <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
          {requests.map((r) => (
            <li key={`${r.number}-${r.submittedAt}`} data-own-request={r.number} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="type-body-strong text-ink [overflow-wrap:anywhere]">
                  {copy.requests.kinds[r.kind]} · {r.number}
                </p>
                <p className="type-caption text-ink-muted">
                  <time dateTime={r.submittedAt}>{format.format(new Date(r.submittedAt))}</time>
                </p>
                {r.detail ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{r.detail}</p> : null}
                {r.decided ? (
                  <p data-refund-decided="" className="type-caption tabular-nums text-ink [overflow-wrap:anywhere]">
                    {(r.status === 'PAID' ? copy.requests.decidedPaid : copy.requests.decidedApproved)
                      .replace('{taken}', r.amountDisplay ?? '')
                      .replace('{fee}', r.decided.fee)
                      .replace('{transfer}', r.decided.transfer)}
                  </p>
                ) : null}
                {r.kind === 'REFUND' && refundNext[r.status] ? (
                  <p data-refund-next="" className="type-caption text-ink [overflow-wrap:anywhere]">
                    {refundNext[r.status]}
                  </p>
                ) : null}
              </div>
              <div className="space-y-1 text-right">
                {r.amountDisplay ? <p className="type-body-strong tabular-nums text-ink">{r.amountDisplay}</p> : null}
                <p data-own-request-status={r.status} className="type-caption font-medium text-ink">
                  {statuses[r.status] ?? r.status}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
