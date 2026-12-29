'use client'

import { useId } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import type { NormalizedIssuedSampleDetail, NormalizedIssuedSampleRecord, RefundInvoiceMessages } from './wallet-refund-invoice-model'

export interface WalletIssuedSamplePanelProps {
  readonly copy: RefundInvoiceMessages
  readonly samples: readonly NormalizedIssuedSampleRecord[]
  readonly activeDetail: NormalizedIssuedSampleDetail | null
  readonly inspectingShortRef: string | null
  readonly loadError: string | null
  readonly onInspectSample: (sample: NormalizedIssuedSampleRecord) => void
}

/**
 * 已开具对账样票记录与 PDF 附件元数据安全预览面板（`record` / `preview` / `blocked` 三态）：
 * - `record`：展示历史已开具样票摘要与元数据核验触发器；
 * - `preview`：仅在服务端签名通过且附件 URL 满足受信 HTTPS 域名白名单时展示文件名、字节大小、SHA-256 摘要片段与受控下载；
 * - `blocked`：当附件状态为 blocked、签名未通过或 URL 非受信 HTTPS 白名单时，显式渲染安全拦截面板，且 DOM 中严格不渲染 `<a download>` 或任何不可信链接。
 */
export function WalletIssuedSamplePanel({ copy, samples, activeDetail, inspectingShortRef, loadError, onInspectSample }: WalletIssuedSamplePanelProps) {
  const headingId = useId()
  const sampleState: 'record' | 'preview' | 'blocked' = activeDetail ? activeDetail.viewState : 'record'

  return (
    <section
      aria-labelledby={headingId}
      data-section="issued-sample-preview"
      data-sample-state={sampleState}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.sample.sectionTitle}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.sample.sectionSubtitle}</p>
      </div>

      <div className="space-y-3">
        <h3 className="type-h3 text-ink">{copy.sample.listHeading}</h3>
        {samples.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-3 type-caption text-ink-muted">
            {copy.sample.emptyRecords}
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
            {samples.map((sample) => {
              const isInspecting = inspectingShortRef === sample.shortRef
              const isBlockedHint = sample.initialAttachmentStatus === 'blocked'
              return (
                <li key={sample.shortRef} data-sample-record={sample.shortRef} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="type-body-strong text-ink">{sample.sampleNo}</span>
                      <span
                        className={
                          isBlockedHint
                            ? 'inline-flex rounded-[var(--radius-pill)] bg-danger-soft px-2.5 py-0.5 type-caption font-medium text-danger'
                            : 'inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok'
                        }
                      >
                        {isBlockedHint ? copy.sample.statusBlockedBadge : copy.sample.statusReadyBadge}
                      </span>
                    </div>
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                      {sample.invoiceTitle} · <ReaderTime value={sample.issuedAt} />
                    </p>
                    <p className="type-body-strong tabular-nums text-ink">{sample.faceAmountDisplay}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    data-action="inspect-issued-sample"
                    data-sample-ref={sample.shortRef}
                    disabled={isInspecting}
                    onClick={() => onInspectSample(sample)}
                    className="min-h-11 w-full sm:w-auto"
                  >
                    {isInspecting ? copy.sample.inspectingBtn : copy.sample.inspectBtn}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {loadError ? (
        <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 type-caption text-danger">
          {loadError}
        </div>
      ) : null}

      {activeDetail && activeDetail.viewState === 'preview' && activeDetail.pdfMeta ? (
        <div data-sample-preview-panel="" className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <h3 className="type-h3 text-ink">{copy.sample.previewHeading}</h3>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <DataRow label={copy.sample.sampleNoLabel} value={activeDetail.sampleNo} />
            <DataRow label={copy.sample.issuedAtLabel} value={<ReaderTime value={activeDetail.issuedAt} />} />
            <DataRow label={copy.sample.titleLabel} value={activeDetail.invoiceTitle} />
            <DataRow label={copy.sample.faceAmountLabel} value={activeDetail.faceAmountDisplay} />
            <DataRow label={copy.sample.fileNameLabel} value={<span data-pdf-meta="file-name">{activeDetail.pdfMeta.fileName}</span>} />
            <DataRow label={copy.sample.byteSizeLabel} value={<span data-pdf-meta="byte-size">{activeDetail.pdfMeta.byteSizeDisplay}</span>} />
            <DataRow
              label={copy.sample.sha256Label}
              value={
                <span data-pdf-meta="sha256-snippet" className="font-mono text-xs">
                  {activeDetail.pdfMeta.sha256Snippet}
                </span>
              }
              className="sm:col-span-2"
            />
            <DataRow
              label={copy.sample.previewNoteLabel}
              value={<span data-pdf-meta="preview-note">{activeDetail.pdfMeta.previewNote || copy.sample.previewNoteFallback}</span>}
              className="sm:col-span-2"
            />
          </div>

          <div className="flex flex-wrap items-center pt-1">
            <a
              href={activeDetail.pdfMeta.safePreviewUrl}
              download={activeDetail.pdfMeta.fileName}
              rel="noopener noreferrer"
              data-action="download-trusted-sample-pdf"
              className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-brand bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong sm:w-auto"
            >
              {copy.sample.downloadTrustedPdfBtn}
            </a>
          </div>
        </div>
      ) : null}

      {activeDetail && activeDetail.viewState === 'blocked' ? (
        <div
          data-sample-blocked-panel=""
          role="alert"
          className="min-w-0 space-y-3.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-ink"
        >
          <div className="space-y-1">
            <h3 className="type-h3 text-danger [overflow-wrap:anywhere]">{copy.sample.blockedTitle}</h3>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.sample.blockedBody}</p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <DataRow label={copy.sample.sampleNoLabel} value={activeDetail.sampleNo} />
            <DataRow label={copy.sample.issuedAtLabel} value={<ReaderTime value={activeDetail.issuedAt} />} />
            <DataRow label={copy.sample.titleLabel} value={activeDetail.invoiceTitle} />
            <DataRow label={copy.sample.faceAmountLabel} value={activeDetail.faceAmountDisplay} />
            <DataRow
              label={copy.sample.blockedReasonLabel}
              value={activeDetail.blockReasonKind === 'ORIGIN_UNTRUSTED' ? copy.sample.blockedReasonOrigin : copy.sample.blockedReasonSignature}
              className="sm:col-span-2"
            />
          </div>
        </div>
      ) : null}
    </section>
  )
}
