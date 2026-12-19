'use client'

import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  type BatchAcceptedItem,
  type BatchPreflightReport,
  formatRedirectValidationError,
  preflightBatchRedirects,
  type RedirectRuleRecord,
  type RedirectsMessages,
} from './redirects-model'

export interface RedirectsBatchPanelProps {
  readonly copy: RedirectsMessages['batch']
  readonly errorsCopy: RedirectsMessages['errors']
  readonly existingRules: readonly RedirectRuleRecord[]
  readonly allowedHosts: readonly string[]
  readonly committing: boolean
  readonly onCommitAccepted: (items: readonly BatchAcceptedItem[]) => Promise<{ ok: true; receipt: string } | { ok: false; error: string }>
}

export function RedirectsBatchPanel({ copy, errorsCopy, existingRules, allowedHosts, committing, onCommitAccepted }: RedirectsBatchPanelProps) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const headingId = `batch-heading-${rawId}`
  const textareaId = `batch-input-${rawId}`
  const hintId = `batch-hint-${rawId}`
  const errorId = `batch-error-${rawId}`

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [rawInput, setRawInput] = useState('')
  const [report, setReport] = useState<BatchPreflightReport | null>(null)
  const [batchError, setBatchError] = useState<string | null>(null)
  const [batchReceipt, setBatchReceipt] = useState<string | null>(null)

  function handlePreflightSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBatchReceipt(null)
    if (!rawInput.trim()) {
      setBatchError(copy.emptyInputAlert)
      setReport(null)
      textareaRef.current?.focus()
      return
    }
    setBatchError(null)
    const nextReport = preflightBatchRedirects(rawInput, existingRules, { allowedHosts })
    setReport(nextReport)
  }

  async function handleCommit() {
    if (!report || report.acceptedCount === 0 || committing) return
    setBatchError(null)
    setBatchReceipt(null)
    const outcome = await onCommitAccepted(report.accepted)
    if (!outcome.ok) {
      setBatchError(outcome.error)
      return
    }
    setBatchReceipt(outcome.receipt)
    setReport(null)
    setRawInput('')
  }

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.title}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.subtitle}</p>
      </div>

      <form aria-labelledby={headingId} noValidate onSubmit={handlePreflightSubmit} className="min-w-0 space-y-3">
        <div className="min-w-0 space-y-1">
          <label htmlFor={textareaId} className="block type-caption font-semibold text-ink">
            {copy.inputLabel}
          </label>
          <p id={hintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
            {copy.inputHint}
          </p>
          <textarea
            ref={textareaRef}
            id={textareaId}
            name="batchCsv"
            rows={4}
            data-redirects-field="batch-input"
            placeholder={copy.inputPlaceholder}
            value={rawInput}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={batchError ? 'true' : 'false'}
            aria-describedby={batchError ? `${hintId} ${errorId}` : hintId}
            onChange={(e) => {
              setRawInput(e.target.value)
              if (batchError) setBatchError(null)
            }}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface p-3 font-mono text-sm text-ink aria-invalid:border-danger"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" data-redirects-action="run-preflight" disabled={committing} className="min-h-11">
            {copy.runPreflightBtn}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={committing}
            onClick={() => {
              setRawInput('')
              setReport(null)
              setBatchError(null)
              setBatchReceipt(null)
            }}
            className="min-h-11"
          >
            {copy.clearBatchBtn}
          </Button>
        </div>
      </form>

      {batchError ? (
        <p id={errorId} role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger">
          {batchError}
        </p>
      ) : null}

      {batchReceipt ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs text-ok">
          {batchReceipt}
        </p>
      ) : null}

      {report ? (
        <div data-redirects-batch-report="" className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3">
              <p className="type-caption text-ink-muted">{copy.metricTotal}</p>
              <p data-batch-metric="total" className="mt-1 type-h2 text-ink">
                {report.totalLines}
              </p>
            </div>
            <div className="min-w-0 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft/40 p-3">
              <p className="type-caption text-ok">{copy.metricAccepted}</p>
              <p data-batch-metric="accepted" className="mt-1 type-h2 text-ok">
                {report.acceptedCount}
              </p>
            </div>
            <div className="min-w-0 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft/40 p-3">
              <p className="type-caption text-danger">{copy.metricRejected}</p>
              <p data-batch-metric="rejected" className="mt-1 type-h2 text-danger">
                {report.rejectedCount}
              </p>
            </div>
            <div className="min-w-0 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/40 p-3">
              <p className="type-caption text-warn">{copy.metricWarnings}</p>
              <p data-batch-metric="warnings" className="mt-1 type-h2 text-warn">
                {report.warningCount}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              data-redirects-action="commit-batch"
              disabled={report.acceptedCount === 0 || committing}
              onClick={handleCommit}
              className="min-h-11"
            >
              {committing ? copy.committingBtn : copy.commitBatchBtn.replace('{count}', String(report.acceptedCount))}
            </Button>
          </div>

          {report.accepted.length > 0 ? (
            <div className="min-w-0 space-y-2">
              <h3 className="type-body-strong text-ink">{copy.acceptedHeading}</h3>
              <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-surface">
                {report.accepted.map((item) => (
                  <li key={`acc-${item.lineNumber}`} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                    <span className="font-mono text-ink [overflow-wrap:anywhere]">
                      #{item.lineNumber} · [{item.statusCode}] {item.from} → {item.to}
                    </span>
                    {item.isMultiHop ? (
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2 py-0.5 font-medium text-warn">
                        {item.hops} → {item.finalTarget}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {report.rejected.length > 0 ? (
            <div data-redirects-batch-rejected="" className="min-w-0 space-y-2">
              <h3 className="type-body-strong text-danger">{copy.rejectedHeading}</h3>
              <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-danger/30 bg-surface">
                {report.rejected.map((item) => (
                  <li key={`rej-${item.lineNumber}`} className="min-w-0 space-y-1 px-3.5 py-2.5 text-xs">
                    <p className="font-mono font-medium text-ink [overflow-wrap:anywhere]">
                      #{item.lineNumber} · {item.rawLine}
                    </p>
                    <p className="text-danger [overflow-wrap:anywhere]">{formatRedirectValidationError(errorsCopy, item.reasonCode, item.cyclePath)}</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
