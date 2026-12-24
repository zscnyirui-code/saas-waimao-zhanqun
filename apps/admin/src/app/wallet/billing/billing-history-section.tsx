'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import type zhMessages from './messages.zh-CN.json'
import {
  type BillingDocumentFilter,
  type BillingDocumentRecord,
  type BillingDocumentStatus,
  type BillingSortKey,
  type BillingSortState,
  formatBillingCents,
  type MonthlyBillingSummary,
} from './wallet-billing-model'

export type WalletBillingMessages = typeof zhMessages

export interface BillingHistorySectionProps {
  readonly locale: EnabledAdminLocale
  readonly copy: WalletBillingMessages
  readonly balanceCents: number | null
  readonly currency?: string
  readonly balanceNote?: string
  readonly ledgerConnected: boolean
  readonly availablePeriods: readonly string[]
  readonly selectedPeriod: string
  readonly onSelectPeriod: (period: string) => void
  readonly filterKind: BillingDocumentFilter
  readonly onSelectFilterKind: (kind: BillingDocumentFilter) => void
  readonly sortState: BillingSortState
  readonly onToggleSort: (key: BillingSortKey) => void
  readonly summary: MonthlyBillingSummary
  readonly documents: readonly BillingDocumentRecord[]
  readonly onInspectDocument: (doc: BillingDocumentRecord) => void
  readonly onOpenDispute: (doc: BillingDocumentRecord) => void
}

function getStatusPillClasses(status: BillingDocumentStatus): string {
  switch (status) {
    case 'ISSUED':
      return 'bg-ok-soft text-ok'
    case 'ATTACHMENT_BLOCKED':
      return 'bg-danger-soft text-danger'
    case 'DISPUTED':
    case 'PENDING_REVIEW':
      return 'bg-warn-soft text-warn'
    default:
      return 'bg-surface-muted text-ink-muted'
  }
}

export function BillingHistorySection({
  locale,
  copy,
  balanceCents,
  currency,
  balanceNote,
  ledgerConnected,
  availablePeriods,
  selectedPeriod,
  onSelectPeriod,
  filterKind,
  onSelectFilterKind,
  sortState,
  onToggleSort,
  summary,
  documents,
  onInspectDocument,
  onOpenDispute,
}: BillingHistorySectionProps) {
  const baseId = useId()
  const periodSelectId = `${baseId}-period-select`
  const tableCaptionId = `${baseId}-billing-table-caption`
  const headingId = `${baseId}-history-heading`

  const renderSortableTh = (key: BillingSortKey, label: string) => {
    const isActive = sortState.key === key && sortState.direction !== 'none'
    const ariaSort = isActive ? (sortState.direction === 'asc' ? 'ascending' : 'descending') : undefined
    return (
      <th scope="col" data-sort-col={key} aria-sort={ariaSort} className="bg-surface-muted p-0 text-left type-body-strong">
        <button
          type="button"
          onClick={() => onToggleSort(key)}
          className={`ui-interactive inline-flex min-h-11 w-full items-center gap-1.5 px-3 py-2 text-left hover:bg-surface-hover ${
            isActive ? 'text-ink' : 'text-ink-muted hover:text-ink'
          }`}
        >
          <span>{label}</span>
          <svg
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 16 16"
            width={14}
            height={14}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0"
          >
            <path d="M5 6.5 8 3.5l3 3" className={isActive && sortState.direction === 'asc' ? 'text-ink opacity-100' : 'text-ink-subtle opacity-50'} />
            <path d="M5 9.5 8 12.5l3-3" className={isActive && sortState.direction === 'desc' ? 'text-ink opacity-100' : 'text-ink-subtle opacity-50'} />
          </svg>
        </button>
      </th>
    )
  }

  return (
    <div className="min-w-0 space-y-6">
      {/* 月度汇总 4 张指标卡 */}
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <li className="flex min-w-0 flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
          <span className="type-body text-ink-muted">{copy.summary.balanceLabel}</span>
          <p data-billing-metric="balance" className="type-metric text-ink">
            {typeof balanceCents === 'number' ? formatBillingCents(balanceCents, locale, currency) : copy.summary.unconnectedValue}
          </p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
            {balanceNote ?? (typeof balanceCents === 'number' ? copy.summary.balanceConnectedHint : copy.summary.unconnectedHint)}
          </p>
        </li>

        <li className="flex min-w-0 flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
          <span className="type-body text-ink-muted">{copy.summary.modelUsageLabel}</span>
          <p data-billing-metric="model-usage" className="type-metric text-ink">
            {ledgerConnected ? formatBillingCents(summary.modelUsageCents, locale, currency) : copy.summary.unconnectedValue}
          </p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{ledgerConnected ? copy.summary.modelUsageHint : copy.summary.unconnectedHint}</p>
        </li>

        <li className="flex min-w-0 flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
          <span className="type-body text-ink-muted">{copy.summary.passThroughLabel}</span>
          <p data-billing-metric="pass-through" className="type-metric text-ink">
            {ledgerConnected ? formatBillingCents(summary.passThroughCents, locale, currency) : copy.summary.unconnectedValue}
          </p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
            {ledgerConnected ? copy.summary.passThroughHint : copy.summary.unconnectedHint}
          </p>
        </li>

        <li className="flex min-w-0 flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4 shadow-[var(--shadow-card)]">
          <span className="type-body text-ink-muted">{copy.summary.netSettlementLabel}</span>
          <p data-billing-metric="net-settlement" className="type-metric text-ink">
            {ledgerConnected ? formatBillingCents(summary.netSettlementCents, locale, currency) : copy.summary.unconnectedValue}
          </p>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
            {ledgerConnected ? copy.summary.netSettlementHint : copy.summary.unconnectedHint}
          </p>
        </li>
      </ul>

      {/* 月度账单与发票引用历史表 */}
      <section
        aria-labelledby={headingId}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.history.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.history.sectionSubtitle}</p>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={periodSelectId} className="type-body-strong text-ink">
                {copy.history.periodSelectLabel}
              </label>
              <select
                id={periodSelectId}
                data-control="period-select"
                value={selectedPeriod}
                onChange={(e) => onSelectPeriod(e.target.value)}
                className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand"
              >
                {availablePeriods.map((period) => (
                  <option key={period} value={period}>
                    {period}
                  </option>
                ))}
              </select>
            </div>

            <fieldset className="flex flex-wrap items-center gap-1.5 border-0 p-0">
              <legend className="sr-only">{copy.history.filterGroupAria}</legend>
              {(
                [
                  { kind: 'all', label: copy.history.filterAll },
                  { kind: 'official_invoice', label: copy.history.filterOfficial },
                  { kind: 'sample_statement', label: copy.history.filterSample },
                ] as const
              ).map((opt) => {
                const pressed = filterKind === opt.kind
                return (
                  <button
                    key={opt.kind}
                    type="button"
                    data-filter-kind={opt.kind}
                    aria-pressed={pressed}
                    onClick={() => onSelectFilterKind(opt.kind)}
                    className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3 py-2 text-sm font-medium ${
                      pressed ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:border-line-strong hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </fieldset>
          </div>
        </div>

        <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
          <table className="w-full min-w-[44rem] border-collapse text-left">
            <caption id={tableCaptionId} className="sr-only">
              {copy.history.tableCaption}
            </caption>
            <thead className="border-b border-line bg-surface-muted">
              <tr>
                {renderSortableTh('issuedDate', copy.history.colDate)}
                {renderSortableTh('kind', copy.history.colKind)}
                <th scope="col" className="bg-surface-muted px-3 py-2.5 type-body-strong text-ink-muted">
                  {copy.history.colTitle}
                </th>
                {renderSortableTh('amountCents', copy.history.colAmount)}
                {renderSortableTh('status', copy.history.colStatus)}
                <th scope="col" className="bg-surface-muted px-3 py-2.5 type-body-strong text-ink-muted">
                  {copy.history.colActions}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line bg-surface">
              {!ledgerConnected ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center type-body text-ink-muted">
                    {copy.history.unconnectedRow}
                  </td>
                </tr>
              ) : documents.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center type-body text-ink-muted">
                    {copy.history.emptyFilteredRow}
                  </td>
                </tr>
              ) : (
                documents.map((doc) => {
                  const isOfficial = doc.kind === 'official_invoice'
                  return (
                    <tr
                      key={doc.shortRef}
                      data-doc-row={doc.shortRef}
                      data-doc-kind={doc.kind}
                      data-doc-status={doc.status}
                      className="align-top hover:bg-surface-hover"
                    >
                      <td className="whitespace-nowrap px-3 py-3 type-body text-ink">
                        <time dateTime={doc.issuedDate}>{doc.issuedDate}</time>
                      </td>

                      <td className="space-y-1 px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isOfficial ? (
                            <span
                              data-badge="official-invoice"
                              className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 type-caption font-medium text-info"
                            >
                              {copy.history.badgeOfficial}
                            </span>
                          ) : (
                            <span
                              data-badge="sample-statement"
                              className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 type-caption font-medium text-warn"
                            >
                              {copy.history.badgeSample}
                            </span>
                          )}
                          <span className="type-caption font-medium text-ink-muted">{doc.shortRef}</span>
                        </div>

                        {isOfficial ? (
                          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                            {doc.officialInvoiceRef ? `${copy.history.officialRefPrefix}${doc.officialInvoiceRef}` : copy.history.officialRefPending}
                          </p>
                        ) : (
                          <div className="space-y-0.5">
                            <p className="type-caption font-medium text-warn [overflow-wrap:anywhere]">{copy.history.sampleDisclaimer}</p>
                            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.history.noTaxInvoiceNo}</p>
                          </div>
                        )}
                      </td>

                      <td className="max-w-xs px-3 py-3 type-body text-ink [overflow-wrap:anywhere]">{doc.title}</td>

                      <td className="whitespace-nowrap px-3 py-3 type-body-strong text-ink">{formatBillingCents(doc.amountCents, locale, currency)}</td>

                      <td className="space-y-1.5 px-3 py-3">
                        <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium ${getStatusPillClasses(doc.status)}`}>
                          {copy.history.statusLabels[doc.status]}
                        </span>

                        {isOfficial ? (
                          doc.canDownloadAttachment && doc.safeAttachmentUrl ? (
                            <div>
                              <a
                                href={doc.safeAttachmentUrl}
                                download
                                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-2 py-1 type-caption font-medium text-brand underline hover:text-ink"
                              >
                                {copy.history.downloadTrustedPdf}
                              </a>
                            </div>
                          ) : !doc.attachmentTrusted || doc.status === 'ATTACHMENT_BLOCKED' ? (
                            <p data-attachment-state="blocked" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                              {copy.history.attachmentBlockedBadge}
                            </p>
                          ) : null
                        ) : null}
                      </td>

                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-action="inspect-doc"
                            aria-label={`${copy.history.inspectBtn} ${doc.shortRef}`}
                            onClick={() => onInspectDocument(doc)}
                            className="min-h-11"
                          >
                            {copy.history.inspectBtn}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-action="open-dispute"
                            aria-label={`${copy.history.disputeBtn} ${doc.shortRef}`}
                            onClick={() => onOpenDispute(doc)}
                            className="min-h-11"
                          >
                            {copy.history.disputeBtn}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
