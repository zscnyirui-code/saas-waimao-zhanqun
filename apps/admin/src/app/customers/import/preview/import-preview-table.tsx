'use client'

import { useId } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  type ActiveTargetField,
  EDITABLE_CONTACT_FIELDS,
  type EvaluatedImportRow,
  formatTemplate,
  type ImportPreviewMessages,
  type ImportResultRow,
  isNotImported,
  type MappedContactFields,
  type RowFieldErrorCode,
  savedCountryCode,
} from './import-preview-model'

function StatusPill({
  status,
  copy,
}: {
  readonly status: 'valid' | 'imported' | 'skipped_duplicate' | 'validation_failed'
  readonly copy: ImportPreviewMessages
}) {
  if (status === 'imported' || status === 'valid') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-1 type-caption font-medium text-ok">
        <Icon name="check" size={14} />
        <span>{copy.statuses[status]}</span>
      </span>
    )
  }
  if (status === 'skipped_duplicate') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-1 type-caption font-medium text-warn">
        <Icon name="clock" size={14} />
        <span>{copy.statuses.skipped_duplicate}</span>
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-danger-soft px-2.5 py-1 type-caption font-medium text-danger">
      <Icon name="alertTriangle" size={14} />
      <span>{copy.statuses.validation_failed}</span>
    </span>
  )
}

function summarizeRowIssues(
  row: {
    readonly status: 'valid' | 'imported' | 'skipped_duplicate' | 'validation_failed'
    readonly duplicateOfRowNumber: number | null
    readonly fieldErrors: Readonly<Partial<Record<ActiveTargetField, RowFieldErrorCode>>>
    readonly serverReason: string | null
  },
  copy: ImportPreviewMessages,
): string | null {
  if (row.status === 'imported') {
    return copy.reasons.importedOk
  }
  if (row.status === 'skipped_duplicate') {
    if (row.duplicateOfRowNumber !== null) {
      return formatTemplate(copy.reasons.duplicateInFile, { firstRow: row.duplicateOfRowNumber })
    }
    return row.serverReason ?? copy.reasons.duplicateExisting
  }
  if (row.status === 'validation_failed') {
    const messages: string[] = []
    for (const key of EDITABLE_CONTACT_FIELDS) {
      const code = row.fieldErrors[key]
      if (code) {
        messages.push(copy.fieldErrors[code])
      }
    }
    if (row.serverReason) {
      messages.push(row.serverReason)
    }
    return messages.length > 0 ? messages.join(' ') : copy.reasons.fixRequired
  }
  return null
}

export interface PreviewStructuredTableProps {
  readonly copy: ImportPreviewMessages
  readonly previewRows: readonly EvaluatedImportRow[]
  readonly totalRowCount: number
  readonly previewTruncated: boolean
  readonly validRowCount: number
  readonly duplicateRowCount: number
  readonly invalidRowCount: number
  readonly busy: boolean
  readonly busyAction: 'dryRun' | 'import' | 'retry' | null
  readonly permissionBlocked: boolean
  readonly dryRunBannerText: string | null
  readonly onDryRun: () => void
  readonly onSubmitImport: () => void
}

function NotImported({ copy, field, value }: { copy: ImportPreviewMessages; field: ActiveTargetField; value: string }) {
  if (isNotImported(field, value)) return <span className="block type-caption text-warn">{copy.preview.notImported}</span>
  const code = field === 'country' ? savedCountryCode(value) : null
  return code ? <span className="block type-caption text-ink-muted">{formatTemplate(copy.preview.savedAs, { code })}</span> : null
}

export function PreviewStructuredTable({
  copy,
  previewRows,
  totalRowCount,
  previewTruncated,
  validRowCount,
  duplicateRowCount,
  invalidRowCount,
  busy,
  busyAction,
  permissionBlocked,
  dryRunBannerText,
  onDryRun,
  onSubmitImport,
}: PreviewStructuredTableProps) {
  const rawUid = useId()
  const cleanUid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '') || 'prv'
  const headingId = `preview-heading-${cleanUid}`

  const summaryText = formatTemplate(previewTruncated ? copy.preview.showingTruncatedSummary : copy.preview.showingAllSummary, {
    total: totalRowCount,
    preview: previewRows.length,
  })

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.preview.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.preview.sectionSubtitle}</p>
          <p data-slot="storage-note" className="type-caption text-ink-muted [overflow-wrap:anywhere]">
            {copy.preview.storageNote}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" data-action="dry-run-preflight" className="min-h-11" disabled={busy || permissionBlocked} onClick={onDryRun}>
            {busyAction === 'dryRun' ? copy.preview.actions.dryRunBusy : copy.preview.actions.dryRun}
          </Button>
          <Button type="button" data-action="submit-import" className="min-h-11" disabled={busy || permissionBlocked} onClick={onSubmitImport}>
            {busyAction === 'import' ? copy.preview.actions.submitBusy : copy.preview.actions.submitImport}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3">
        <p data-slot="preview-count-summary" className="min-w-0 type-body-strong text-ink [overflow-wrap:anywhere]">
          {summaryText}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-1 type-caption font-medium text-ok">
            <span>{copy.preview.statsValid}:</span>
            <span className="tabular-nums">{validRowCount}</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-1 type-caption font-medium text-warn">
            <span>{copy.preview.statsDuplicate}:</span>
            <span className="tabular-nums">{duplicateRowCount}</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-danger-soft px-2.5 py-1 type-caption font-medium text-danger">
            <span>{copy.preview.statsInvalid}:</span>
            <span className="tabular-nums">{invalidRowCount}</span>
          </span>
        </div>
      </div>

      {dryRunBannerText ? (
        <div
          data-slot="dry-run-banner"
          role="status"
          className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-brand bg-brand-soft p-3.5 text-ink"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-brand">
            <Icon name="check" size={16} />
          </span>
          <p className="min-w-0 type-body [overflow-wrap:anywhere]">{dryRunBannerText}</p>
        </div>
      ) : null}

      {/* 桌面端语义化前 20 行预览表（MWG responsive-table） */}
      <div className="hidden overflow-x-auto rounded-[var(--radius-control)] border border-line md:block">
        <table data-slot="preview-desktop-table" className="w-full border-collapse text-left">
          <caption className="sr-only">{copy.preview.tableCaption}</caption>
          <thead>
            <tr className="border-b border-line bg-surface-muted">
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.rowNumber}
              </th>
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.status}
              </th>
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.email}
              </th>
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.name}
              </th>
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.company}
              </th>
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.country}
              </th>
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.phone}
              </th>
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.sourceNote}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {previewRows.map((row) => {
              const issue = summarizeRowIssues(row, copy)
              return (
                <tr
                  key={row.rowNumber}
                  data-preview-row=""
                  data-row-number={row.rowNumber}
                  data-row-status={row.status}
                  className={row.status === 'validation_failed' ? 'bg-danger-soft/30' : 'bg-surface'}
                >
                  <th scope="row" className="px-3 py-3 align-top type-body-strong tabular-nums text-ink">
                    #{row.rowNumber}
                  </th>
                  <td className="px-3 py-3 align-top">
                    <div className="min-w-0 space-y-1">
                      <StatusPill status={row.status} copy={copy} />
                      {issue ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{issue}</p> : null}
                    </div>
                  </td>
                  <td className="px-3 py-3 align-top type-body text-ink [overflow-wrap:anywhere]">{row.fields.email || copy.preview.emptyCell}</td>
                  <td className="px-3 py-3 align-top type-body text-ink [overflow-wrap:anywhere]">{row.fields.name || copy.preview.emptyCell}</td>
                  <td className="px-3 py-3 align-top type-body text-ink-muted [overflow-wrap:anywhere]">{row.fields.company || copy.preview.emptyCell}</td>
                  <td className="px-3 py-3 align-top type-body text-ink-muted [overflow-wrap:anywhere]">
                    {row.fields.country || copy.preview.emptyCell}
                    <NotImported copy={copy} field="country" value={row.fields.country} />
                  </td>
                  <td className="px-3 py-3 align-top type-body text-ink-muted [overflow-wrap:anywhere]">
                    {row.fields.phone || copy.preview.emptyCell}
                    <NotImported copy={copy} field="phone" value={row.fields.phone} />
                  </td>
                  <td className="px-3 py-3 align-top type-body text-ink-muted [overflow-wrap:anywhere]">
                    {row.fields.sourceNote || copy.preview.emptyCell}
                    <NotImported copy={copy} field="sourceNote" value={row.fields.sourceNote} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* 390px 移动端堆叠卡片视图（零横向溢出） */}
      <div data-slot="preview-mobile-cards" className="grid grid-cols-1 gap-3 md:hidden">
        {previewRows.map((row) => {
          const issue = summarizeRowIssues(row, copy)
          return (
            <article
              key={row.rowNumber}
              data-slot="preview-mobile-card"
              data-row-number={row.rowNumber}
              data-row-status={row.status}
              className={`min-w-0 space-y-2.5 rounded-[var(--radius-control)] border p-4 ${
                row.status === 'validation_failed' ? 'border-danger bg-danger-soft/20' : 'border-line bg-surface'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="type-body-strong tabular-nums text-ink">{formatTemplate(copy.preview.rowLabel, { row: row.rowNumber })}</span>
                <StatusPill status={row.status} copy={copy} />
              </div>
              {issue ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{issue}</p> : null}
              <dl className="grid grid-cols-1 gap-2 border-t border-line pt-2.5">
                {EDITABLE_CONTACT_FIELDS.map((field) => (
                  <div key={field} className="min-w-0">
                    <dt className="type-caption font-medium text-ink-muted">{copy.preview.columns[field]}</dt>
                    <dd className="type-body text-ink [overflow-wrap:anywhere]">
                      {row.fields[field] || copy.preview.emptyCell}
                      <NotImported copy={copy} field={field} value={row.fields[field]} />
                    </dd>
                  </div>
                ))}
              </dl>
            </article>
          )
        })}
      </div>
    </section>
  )
}

export interface ImportReceiptSummary {
  readonly newlyImported: number
  readonly newlySkipped: number
  readonly totalImported: number
  readonly remainingFailed: number
  readonly batchRef: string | null
}

export interface ImportResultsTableProps {
  readonly copy: ImportPreviewMessages
  readonly rows: readonly ImportResultRow[]
  readonly draftEdits: Readonly<Record<number, Partial<MappedContactFields>>>
  readonly busy: boolean
  readonly busyAction: 'dryRun' | 'import' | 'retry' | null
  readonly permissionBlocked: boolean
  readonly receipt: ImportReceiptSummary | null
  readonly retryBlockedAlert: boolean
  readonly onDraftFieldChange: (rowNumber: number, field: ActiveTargetField, value: string) => void
  readonly onRetryAllFailed: () => void
  readonly onRetrySingleRow: (rowNumber: number) => void
}

function resolveInputPropsForField(field: ActiveTargetField): {
  type: 'email' | 'tel' | 'text'
  autoComplete: string
  spellCheck?: boolean
} {
  if (field === 'email') return { type: 'email', autoComplete: 'off', spellCheck: false }
  if (field === 'phone') return { type: 'tel', autoComplete: 'off', spellCheck: false }
  return { type: 'text', autoComplete: 'off' }
}

export function ImportResultsTable({
  copy,
  rows,
  draftEdits,
  busy,
  busyAction,
  permissionBlocked,
  receipt,
  retryBlockedAlert,
  onDraftFieldChange,
  onRetryAllFailed,
  onRetrySingleRow,
}: ImportResultsTableProps) {
  const rawUid = useId()
  const cleanUid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '') || 'res'
  const headingId = `results-heading-${cleanUid}`

  const importedCount = rows.filter((r) => r.status === 'imported').length
  const skippedCount = rows.filter((r) => r.status === 'skipped_duplicate').length
  const failedCount = rows.filter((r) => r.status === 'validation_failed').length

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.results.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.results.sectionSubtitle}</p>
        </div>

        <Button
          type="button"
          data-action="retry-failed-rows"
          className="min-h-11"
          disabled={busy || permissionBlocked || failedCount === 0}
          onClick={onRetryAllFailed}
        >
          {busyAction === 'retry' ? copy.results.retryFailedBusy : copy.results.retryFailedAll}
        </Button>
      </div>

      {receipt ? (
        <div data-slot="import-receipt" role="status" className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-ok bg-ok-soft p-4 text-ink">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="inline-flex items-center gap-1.5 type-body-strong text-ok">
              <Icon name="check" size={16} />
              <span>{copy.results.receiptTitle}</span>
            </p>
            {receipt.batchRef ? (
              <span className="rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 font-mono type-caption text-ink">
                {copy.results.receiptBatchRef}: {receipt.batchRef}
              </span>
            ) : null}
          </div>
          <p className="type-body text-ink [overflow-wrap:anywhere]">
            {formatTemplate(copy.results.receiptSummary, {
              newlyImported: receipt.newlyImported,
              newlySkipped: receipt.newlySkipped,
              totalImported: receipt.totalImported,
              remainingFailed: receipt.remainingFailed,
            })}
          </p>
        </div>
      ) : null}

      <div data-slot="results-summary" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3">
          <p className="type-caption text-ink-muted">{copy.results.kpiImported}</p>
          <p className="type-metric text-ok">{importedCount}</p>
        </div>
        <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3">
          <p className="type-caption text-ink-muted">{copy.results.kpiSkipped}</p>
          <p className="type-metric text-warn">{skippedCount}</p>
        </div>
        <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3">
          <p className="type-caption text-ink-muted">{copy.results.kpiFailed}</p>
          <p className="type-metric text-danger">{failedCount}</p>
        </div>
      </div>

      {retryBlockedAlert ? (
        <div role="alert" className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3.5 text-ink">
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
            <Icon name="alertTriangle" size={16} />
          </span>
          <p className="min-w-0 type-body [overflow-wrap:anywhere]">{copy.results.retryValidationBlocked}</p>
        </div>
      ) : null}

      {/* 桌面端语义化逐行导入结果与行内修正表 */}
      <div className="hidden overflow-x-auto rounded-[var(--radius-control)] border border-line md:block">
        <table data-slot="results-desktop-table" className="w-full border-collapse text-left">
          <caption className="sr-only">{copy.results.tableCaption}</caption>
          <thead>
            <tr className="border-b border-line bg-surface-muted">
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.rowNumber}
              </th>
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.status}
              </th>
              {EDITABLE_CONTACT_FIELDS.map((field) => (
                <th key={field} scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                  {copy.preview.columns[field]}
                </th>
              ))}
              <th scope="col" className="px-3 py-3 type-caption font-semibold text-ink-muted">
                {copy.preview.columns.action}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => {
              const isFailed = row.status === 'validation_failed'
              const issue = summarizeRowIssues(row, copy)
              const draft = draftEdits[row.rowNumber]

              return (
                <tr
                  key={row.rowNumber}
                  data-result-row=""
                  data-row-number={row.rowNumber}
                  data-row-status={row.status}
                  className={isFailed ? 'bg-danger-soft/20' : 'bg-surface'}
                >
                  <th scope="row" className="px-3 py-3 align-top type-body-strong tabular-nums text-ink">
                    #{row.rowNumber}
                  </th>
                  <td className="px-3 py-3 align-top">
                    <div className="min-w-0 max-w-xs space-y-1">
                      <StatusPill status={row.status} copy={copy} />
                      {issue ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{issue}</p> : null}
                    </div>
                  </td>

                  {EDITABLE_CONTACT_FIELDS.map((field) => {
                    if (!isFailed) {
                      return (
                        <td key={field} className="px-3 py-3 align-top type-body text-ink [overflow-wrap:anywhere]">
                          {row.fields[field] || copy.preview.emptyCell}
                          <NotImported copy={copy} field={field} value={row.fields[field]} />
                        </td>
                      )
                    }

                    const currentVal = draft?.[field] ?? row.fields[field]
                    const errCode = row.fieldErrors[field]
                    const inputId = `${cleanUid}-desk-r${row.rowNumber}-${field}`
                    const errId = `${inputId}-err`
                    const meta = resolveInputPropsForField(field)

                    return (
                      <td key={field} className="px-2.5 py-2.5 align-top">
                        <div className="min-w-0 space-y-1">
                          <label htmlFor={inputId} className="sr-only">
                            {formatTemplate(copy.preview.rowLabel, { row: row.rowNumber })} {copy.preview.columns[field]}
                          </label>
                          <input
                            id={inputId}
                            name={`desk-row-${row.rowNumber}-${field}`}
                            type={meta.type}
                            autoComplete={meta.autoComplete}
                            spellCheck={meta.spellCheck}
                            value={currentVal}
                            disabled={busy || permissionBlocked}
                            data-inline-view="desktop"
                            data-row-number={row.rowNumber}
                            data-inline-field={field}
                            aria-invalid={errCode ? 'true' : undefined}
                            aria-describedby={errCode ? errId : undefined}
                            onChange={(e) => onDraftFieldChange(row.rowNumber, field, e.currentTarget.value)}
                            className="ui-interactive min-h-11 w-full min-w-[9rem] rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted aria-invalid:border-danger"
                          />
                          {errCode ? (
                            <p id={errId} className="type-caption text-danger [overflow-wrap:anywhere]">
                              {copy.fieldErrors[errCode]}
                            </p>
                          ) : null}
                        </div>
                      </td>
                    )
                  })}

                  <td className="px-3 py-3 align-top">
                    {isFailed ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-action="retry-single-row"
                        data-row-number={row.rowNumber}
                        className="min-h-11"
                        disabled={busy || permissionBlocked}
                        onClick={() => onRetrySingleRow(row.rowNumber)}
                      >
                        {copy.results.retrySingleRow}
                      </Button>
                    ) : (
                      <span className="type-caption text-ink-subtle">{copy.results.lockedNoAction}</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* 390px 移动端卡片化逐行结果与行内修正视图 */}
      <div data-slot="results-mobile-cards" className="grid grid-cols-1 gap-3 md:hidden">
        {rows.map((row) => {
          const isFailed = row.status === 'validation_failed'
          const issue = summarizeRowIssues(row, copy)
          const draft = draftEdits[row.rowNumber]

          return (
            <article
              key={row.rowNumber}
              data-slot="result-mobile-card"
              data-row-number={row.rowNumber}
              data-row-status={row.status}
              className={`min-w-0 space-y-3 rounded-[var(--radius-control)] border p-4 ${
                isFailed ? 'border-danger bg-danger-soft/20' : 'border-line bg-surface'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="type-body-strong tabular-nums text-ink">{formatTemplate(copy.preview.rowLabel, { row: row.rowNumber })}</span>
                <StatusPill status={row.status} copy={copy} />
              </div>

              {issue ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{issue}</p> : null}

              {isFailed ? (
                <div className="space-y-3 border-t border-line pt-3">
                  {EDITABLE_CONTACT_FIELDS.map((field) => {
                    const currentVal = draft?.[field] ?? row.fields[field]
                    const errCode = row.fieldErrors[field]
                    const inputId = `${cleanUid}-mob-r${row.rowNumber}-${field}`
                    const errId = `${inputId}-err`
                    const meta = resolveInputPropsForField(field)

                    return (
                      <div key={field} className="flex min-w-0 flex-col gap-1">
                        <label htmlFor={inputId} className="type-caption font-medium text-ink">
                          {copy.preview.columns[field]}
                        </label>
                        <input
                          id={inputId}
                          name={`mob-row-${row.rowNumber}-${field}`}
                          type={meta.type}
                          autoComplete={meta.autoComplete}
                          spellCheck={meta.spellCheck}
                          value={currentVal}
                          disabled={busy || permissionBlocked}
                          data-inline-view="mobile"
                          data-row-number={row.rowNumber}
                          data-inline-field={field}
                          aria-invalid={errCode ? 'true' : undefined}
                          aria-describedby={errCode ? errId : undefined}
                          onChange={(e) => onDraftFieldChange(row.rowNumber, field, e.currentTarget.value)}
                          className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted aria-invalid:border-danger"
                        />
                        {errCode ? (
                          <p id={errId} className="type-caption text-danger [overflow-wrap:anywhere]">
                            {copy.fieldErrors[errCode]}
                          </p>
                        ) : null}
                      </div>
                    )
                  })}
                  <Button
                    type="button"
                    variant="outline"
                    data-action="retry-single-row"
                    data-row-number={row.rowNumber}
                    className="min-h-11 w-full"
                    disabled={busy || permissionBlocked}
                    onClick={() => onRetrySingleRow(row.rowNumber)}
                  >
                    {copy.results.retrySingleRow}
                  </Button>
                </div>
              ) : (
                <dl className="grid grid-cols-1 gap-2 border-t border-line pt-2.5">
                  {EDITABLE_CONTACT_FIELDS.map((field) => (
                    <div key={field} className="min-w-0">
                      <dt className="type-caption font-medium text-ink-muted">{copy.preview.columns[field]}</dt>
                      <dd className="type-body text-ink [overflow-wrap:anywhere]">
                        {row.fields[field] || copy.preview.emptyCell}
                        <NotImported copy={copy} field={field} value={row.fields[field]} />
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}
