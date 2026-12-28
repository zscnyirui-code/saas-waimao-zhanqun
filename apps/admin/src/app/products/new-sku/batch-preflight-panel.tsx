'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import type zhMessages from './messages.zh-CN.json'
import {
  type BatchAnomalyCode,
  type BatchPreflightRowResult,
  type BatchRowVerdict,
  type BatchSkuCandidateRow,
  buildStandardBatchTemplateRows,
  evaluateBatchSkuPreflight,
  formatBatchRowsAsTsv,
  parseBatchImportText,
  redactUuidRef,
  resolveIndustryPackRule,
  sanitizeDisplayText,
} from './new-sku-model'

type Messages = typeof zhMessages

export interface BatchPreflightPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: Messages
  readonly activePackCode: string
}

function verdictBadgeClass(verdict: BatchRowVerdict): string {
  if (verdict === 'QUALIFIED') {
    return 'border-ok/30 bg-ok-soft text-ok'
  }
  if (verdict === 'BELOW_THRESHOLD') {
    return 'border-warn/30 bg-warn-soft text-warn'
  }
  return 'border-danger/30 bg-danger-soft text-danger'
}

export function BatchPreflightPanel({ locale, copy, activePackCode }: BatchPreflightPanelProps) {
  const [rawImportText, setRawImportText] = useState('')
  const [stagedRows, setStagedRows] = useState<readonly BatchSkuCandidateRow[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [batchReceiptRef, setBatchReceiptRef] = useState<{ batchRef: string; count: number } | null>(null)
  const [batchDegraded, setBatchDegraded] = useState(false)
  const [batchError, setBatchError] = useState(false)
  const [existing, setExisting] = useState<{ skus: ReadonlySet<string>; slugs: ReadonlySet<string> }>({ skus: new Set(), slugs: new Set() })
  const [refusedRows, setRefusedRows] = useState('')
  const [categories, setCategories] = useState<readonly { id: string; nameZh: string }[]>([])
  const [categoryId, setCategoryId] = useState('')

  const summary = useMemo(() => evaluateBatchSkuPreflight(stagedRows, activePackCode, existing), [stagedRows, activePackCode, existing])

  // What the workspace already holds. When this cannot be read, saving still refuses those rows by name.
  const loadCatalog = async (): Promise<void> => {
    try {
      const res = await fetch('/api/merchant/products', { method: 'GET', cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        products?: readonly { sku: string | null; slug: string }[]
        categories?: readonly { id: string; nameZh: string }[]
      }
      setExisting({
        skus: new Set((data.products ?? []).flatMap((p) => (p.sku ? [p.sku] : []))),
        slugs: new Set((data.products ?? []).map((p) => p.slug)),
      })
      setCategories(data.categories ?? [])
    } catch {
      // as above
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once when the panel opens; parsing reads it again
  useEffect(() => {
    void loadCatalog()
  }, [])

  const describeRowReasons = (row: BatchPreflightRowResult): string => {
    if (row.verdict === 'QUALIFIED') {
      return copy.batch.readySummary
    }
    const parts: string[] = []
    for (const anomaly of row.anomalies as readonly BatchAnomalyCode[]) {
      const label = copy.batch.anomalies[anomaly]
      if (label) parts.push(label)
    }
    for (const missing of row.completeness.missingItems.slice(0, 4)) {
      const reasonText = copy.single.reasons[missing.reasonCode]
      if (reasonText && !parts.includes(reasonText)) {
        parts.push(reasonText)
      }
    }
    if (row.candidate.copyTitleEn.trim().length === 0) {
      const missingCopy = copy.batch.anomalies.missing_copy_title
      if (!parts.includes(missingCopy)) parts.push(missingCopy)
    }
    return parts.join(' · ')
  }

  const resolvePackLabel = (packCode: string): string => {
    const rule = resolveIndustryPackRule(packCode)
    return locale === 'en' ? rule.labelEn : rule.labelZh
  }

  const handleLoadTemplate = (): void => {
    const tpl = buildStandardBatchTemplateRows(activePackCode)
    setRawImportText(formatBatchRowsAsTsv(tpl))
    setRefusedRows('')
    setStagedRows(tpl)
    setBatchReceiptRef(null)
    setBatchDegraded(false)
    setBatchError(false)
  }

  const handleParseText = (text = rawImportText): void => {
    void loadCatalog()
    const parsed = parseBatchImportText(text, activePackCode)
    setStagedRows(parsed)
    setRefusedRows('')
    setBatchReceiptRef(null)
    setBatchDegraded(false)
    setBatchError(false)
  }

  const handleClearBatch = (): void => {
    setRawImportText('')
    setStagedRows([])
    setRefusedRows('')
    setBatchReceiptRef(null)
    setBatchDegraded(false)
    setBatchError(false)
  }

  const handleSubmitQualifiedBatch = async (): Promise<void> => {
    if (summary.qualifiedCount === 0 || submitting) return
    setSubmitting(true)
    setBatchReceiptRef(null)
    setBatchDegraded(false)
    setBatchError(false)
    setRefusedRows('')

    try {
      // 严格仅发送 summary.publishPayload（仅含 QUALIFIED 条目，绝不混入 BELOW_THRESHOLD 或 FIELD_ANOMALY）
      const response = await fetch('/api/merchant/products/batch-publish', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...summary.publishPayload, ...(categoryId ? { categoryId } : {}) }),
      })

      if (response.status === 404 || response.status === 501) {
        setBatchDegraded(true)
        return
      }

      if (!response.ok) {
        const refused = (await response.json().catch(() => null)) as { existing?: readonly { sku: string; slug?: string }[] } | null
        const taken = refused?.existing
        if (taken?.length) {
          setRefusedRows(taken.map((row) => sanitizeDisplayText(row.sku)).join(', '))
          setExisting((prev) => ({
            skus: new Set([...prev.skus, ...taken.filter((row) => !row.slug).map((row) => row.sku)]),
            slugs: new Set([...prev.slugs, ...taken.flatMap((row) => (row.slug ? [row.slug] : []))]),
          }))
          return
        }
        setBatchError(true)
        return
      }

      const data = (await response.json().catch(() => ({}))) as { batchId?: string; publishedCount?: number }
      const batchRef = redactUuidRef(data.batchId ?? `batch-${summary.qualifiedCount}`, 'BAT')
      const count = typeof data.publishedCount === 'number' ? data.publishedCount : summary.qualifiedCount
      setBatchReceiptRef({ batchRef, count })
    } catch {
      setBatchError(true)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="space-y-1">
          <h2 className="text-lg font-bold text-ink">{copy.batch.heading}</h2>
          <p className="text-sm text-ink-muted">{copy.batch.description}</p>
        </div>

        <div className="space-y-2">
          <label htmlFor="batch-import-textarea" className="block text-sm font-medium text-ink">
            {copy.batch.inputLabel}
          </label>
          <p id="batch-import-hint" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
            {copy.batch.inputHint}
          </p>
          <textarea
            id="batch-import-textarea"
            name="batchImportRaw"
            rows={4}
            value={rawImportText}
            aria-describedby="batch-import-hint"
            placeholder={copy.batch.inputPlaceholder}
            onChange={(e) => setRawImportText(e.target.value)}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-subtle"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" data-action="load-batch-template" onClick={handleLoadTemplate} className="min-h-11">
            {copy.batch.loadTemplateBtn}
          </Button>
          <Button type="button" variant="secondary" data-action="parse-batch-import" onClick={() => handleParseText()} className="min-h-11">
            {copy.batch.parseBtn}
          </Button>
          <label className="flex min-h-11 flex-wrap items-center gap-2 text-sm text-ink">
            {copy.batch.fileLabel}
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (!file) return
                void file.text().then((text) => {
                  setRawImportText(text)
                  handleParseText(text)
                })
              }}
              className="max-w-full text-xs"
            />
          </label>
          {stagedRows.length > 0 && (
            <Button type="button" variant="ghost" data-action="clear-batch-import" onClick={handleClearBatch} className="min-h-11">
              {copy.batch.clearBtn}
            </Button>
          )}
        </div>
      </section>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-3.5 shadow-[var(--shadow-card)]">
          <p className="text-xs text-ink-muted">{copy.batch.statsTotal}</p>
          <p data-batch-total="" className="mt-1 text-2xl font-bold tabular-nums text-ink">
            {summary.totalCount}
          </p>
        </div>
        <div className="min-w-0 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-3.5">
          <p className="text-xs font-medium text-ok">{copy.batch.statsQualified}</p>
          <p data-batch-qualified="" className="mt-1 text-2xl font-bold tabular-nums text-ok">
            {summary.qualifiedCount}
          </p>
        </div>
        <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-3.5 shadow-[var(--shadow-card)]">
          <p className="text-xs text-ink-muted">{copy.batch.statsHeld}</p>
          <p data-batch-held="" className="mt-1 text-2xl font-bold tabular-nums text-ink">
            {summary.heldCount}
          </p>
        </div>
        <div className="min-w-0 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-3.5">
          <p className="text-xs font-medium text-warn">{copy.batch.statsBelow}</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-warn">{summary.belowThresholdCount}</p>
        </div>
        <div className="col-span-2 min-w-0 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-3.5 sm:col-span-1">
          <p className="text-xs font-medium text-danger">{copy.batch.statsAnomaly}</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-danger">{summary.anomalyCount}</p>
        </div>
      </div>

      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        {summary.rows.length === 0 ? (
          <p role="status" className="text-sm text-ink-muted">
            {copy.batch.emptyStaging}
          </p>
        ) : (
          <>
            {/* 桌面端语义化响应式表格 */}
            <div className="hidden overflow-x-auto md:block">
              <table data-batch-preflight-table="" className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">{copy.batch.tableCaption}</caption>
                <thead>
                  <tr className="border-b border-line text-xs font-medium text-ink-muted">
                    <th scope="col" className="py-2.5 pr-4">
                      {copy.batch.colSku}
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      {copy.batch.colName}
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      {copy.batch.colScore}
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      {copy.batch.colVerdict}
                    </th>
                    <th scope="col" className="py-2.5 pl-3">
                      {copy.batch.colReasons}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {summary.rows.map((row) => (
                    <tr key={row.rowId} data-batch-row-sku={sanitizeDisplayText(row.candidate.sku || row.rowId)} data-batch-verdict={row.verdict}>
                      <th scope="row" className="py-3 pr-4 align-top font-medium text-ink [overflow-wrap:anywhere]">
                        <div>{sanitizeDisplayText(row.candidate.sku || '—')}</div>
                        <div className="mt-0.5 font-mono text-xs font-normal text-ink-muted">{sanitizeDisplayText(row.candidate.slug || '—')}</div>
                      </th>
                      <td className="px-3 py-3 align-top text-ink [overflow-wrap:anywhere]">
                        <div>{sanitizeDisplayText(row.candidate.nameZh || '—')}</div>
                        <div className="mt-0.5 text-xs text-ink-muted">{resolvePackLabel(row.completeness.packCode)}</div>
                      </td>
                      <td className="px-3 py-3 align-top font-medium tabular-nums text-ink">
                        {row.completeness.score} / {row.completeness.threshold}
                      </td>
                      <td className="px-3 py-3 align-top">
                        <span
                          className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${verdictBadgeClass(row.verdict)}`}
                        >
                          {copy.batch.verdicts[row.verdict]}
                        </span>
                      </td>
                      <td className="py-3 pl-3 align-top text-xs text-ink-muted [overflow-wrap:anywhere]">{describeRowReasons(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* 390px 移动端堆叠卡片视图（零横向溢出） */}
            <div data-batch-mobile-cards="" className="space-y-3 md:hidden">
              {summary.rows.map((row) => (
                <article
                  key={row.rowId}
                  data-mobile-batch-verdict={row.verdict}
                  className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-ink [overflow-wrap:anywhere]">{sanitizeDisplayText(row.candidate.sku || '—')}</p>
                    <span
                      className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${verdictBadgeClass(row.verdict)}`}
                    >
                      {copy.batch.verdicts[row.verdict]}
                    </span>
                  </div>
                  <p className="text-sm text-ink [overflow-wrap:anywhere]">{sanitizeDisplayText(row.candidate.nameZh || '—')}</p>
                  <p className="text-xs tabular-nums text-ink-muted">
                    {copy.batch.colScore}: {row.completeness.score} / {row.completeness.threshold} · {resolvePackLabel(row.completeness.packCode)}
                  </p>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{describeRowReasons(row)}</p>
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      <section data-batch-copy-preview="" className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-base font-bold text-ink">{copy.batch.previewHeading}</h3>
            <p className="text-xs text-ink-muted">{copy.batch.previewSubtitle}</p>
          </div>
          <Button
            type="button"
            data-action="submit-qualified-batch"
            disabled={summary.qualifiedCount === 0 || submitting}
            aria-busy={submitting || undefined}
            onClick={() => void handleSubmitQualifiedBatch()}
            className="min-h-11"
          >
            {submitting ? copy.batch.submittingBatchBtn : copy.batch.submitBatchBtn}
          </Button>
        </div>

        {categories.length > 0 && (
          <label className="flex flex-wrap items-center gap-2 text-sm text-ink">
            {copy.batch.categoryLabel}
            <select
              name="batchCategoryId"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
            >
              <option value="">{copy.batch.noCategory}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameZh}
                </option>
              ))}
            </select>
          </label>
        )}

        {refusedRows && (
          <div
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger [overflow-wrap:anywhere]"
          >
            {copy.batch.refusedExisting}
            {refusedRows}
          </div>
        )}

        {batchReceiptRef && (
          <div role="status" data-batch-publish-receipt="" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-sm text-ok">
            <p className="font-medium [overflow-wrap:anywhere]">
              {copy.batch.batchReceiptPrefix}
              {batchReceiptRef.batchRef} · {copy.batch.batchReceiptCount}
              {batchReceiptRef.count}
            </p>
            <p className="mt-1 text-ink">
              {copy.batch.receiptFactsNotice}{' '}
              <a href="/facts" className="inline-flex min-h-11 items-center font-medium text-brand underline">
                {copy.batch.receiptFactsLink}
              </a>
            </p>
          </div>
        )}

        {batchDegraded && (
          <div
            role="status"
            data-batch-publish-degraded="true"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-sm text-warn"
          >
            {copy.batch.batchDegradedNotice}
          </div>
        )}

        {batchError && (
          <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
            {copy.batch.batchErrorNotice}
          </div>
        )}

        {summary.qualifiedRows.length === 0 ? (
          <p role="status" className="text-sm text-ink-muted">
            {copy.batch.previewEmpty}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {summary.qualifiedRows.map(({ candidate, completeness }) => (
              <article
                key={candidate.rowId}
                data-preview-sku={sanitizeDisplayText(candidate.sku)}
                className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink [overflow-wrap:anywhere]">{sanitizeDisplayText(candidate.sku)}</span>
                  <span className="rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 text-xs font-medium tabular-nums text-ok">
                    {completeness.score} {copy.packBar.pointsUnit}
                  </span>
                </div>
                <dl className="space-y-1.5 text-xs">
                  <div className="min-w-0">
                    <dt className="text-ink-muted">{copy.batch.previewCopyEnLabel}</dt>
                    <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                      {sanitizeDisplayText(candidate.copyTitleEn) || copy.batch.previewCopyUnset}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-ink-muted">{copy.batch.previewCopyZhCnLabel}</dt>
                    <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                      {sanitizeDisplayText(candidate.copyTitleZhCn) || copy.batch.previewCopyUnset}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-ink-muted">{copy.batch.previewCopyZhTwLabel}</dt>
                    <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                      {sanitizeDisplayText(candidate.copyTitleZhTw) || copy.batch.previewCopyUnset}
                    </dd>
                  </div>
                </dl>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
