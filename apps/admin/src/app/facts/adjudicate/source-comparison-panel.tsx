'use client'

import { type ReactNode, type RefObject, useId } from 'react'
import { Button } from '@/components/ui/button'
import { shownFactValue } from '@/lib/fact-value-text'
import { EvidenceUpload } from './evidence-upload'
import {
  type AdjudicableFactRow,
  type AdjudicationConflictGroup,
  type ConfirmableOutcome,
  formatFactReferenceCode,
  type StoredEvidenceView,
  scrubUuidText,
} from './fact-adjudicate-model'
import type zhCN from './messages.zh-CN.json'

type AdjudicateMessages = typeof zhCN

export interface EvidenceFileOption {
  readonly id: string
  readonly fileName: string
}

/** Stored evidence in words. A new attachment has not been checked by anyone, and says so. */
export function evidenceLine(item: StoredEvidenceView, copy: AdjudicateMessages): string {
  const status =
    item.checkStatus === 'PASSED' ? copy.evidence.statusPassed : item.checkStatus === 'FAILED' ? copy.evidence.statusFailed : copy.evidence.statusPending
  return [scrubUuidText(item.reference), scrubUuidText(item.fileName, copy.evidence.fileGone), status].join(' · ')
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—'
  return scrubUuidText(iso.slice(0, 16).replace('T', ' '))
}

function resolveStatusLabel(status: string, copy: AdjudicateMessages): string {
  const upper = status.trim().toUpperCase()
  if (upper === 'CONFIRMED') return copy.status.CONFIRMED
  if (upper === 'EXPIRED') return copy.status.EXPIRED
  if (upper === 'REJECTED') return copy.status.REJECTED
  if (upper === 'SUPERSEDED') return copy.status.SUPERSEDED
  return copy.status.DRAFT
}

function resolveSubjectTypeLabel(subjectType: string, copy: AdjudicateMessages): string {
  const upper = subjectType.trim().toUpperCase()
  if (upper === 'COMPANY') return copy.subjectType.COMPANY
  if (upper === 'PRODUCT') return copy.subjectType.PRODUCT
  if (upper === 'BRAND') return copy.subjectType.BRAND
  if (upper === 'FACTORY') return copy.subjectType.FACTORY
  return copy.subjectType.OTHER
}

function SourceEntryCard({
  slot,
  title,
  subtitle,
  emptyText,
  fact,
  copy,
  locale,
}: {
  locale: string
  slot: 'source-a' | 'source-b'
  title: string
  subtitle: string
  emptyText: string
  fact: AdjudicableFactRow | null
  copy: AdjudicateMessages
}) {
  const isSourceA = slot === 'source-a'

  return (
    <article
      data-source-card={slot}
      className={`flex flex-col justify-between rounded-[var(--radius-card)] border p-4 shadow-[var(--shadow-card)] ${
        isSourceA ? 'border-brand/40 bg-surface' : 'border-line bg-surface-muted/50'
      }`}
    >
      <div className="space-y-3">
        <header className="space-y-1 border-b border-line pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">{title}</h3>
            {fact ? (
              <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 font-mono text-xs text-ink-muted">
                {formatFactReferenceCode(fact.id)}
              </span>
            ) : null}
          </div>
          <p className="type-caption text-ink-muted">{subtitle}</p>
        </header>

        {fact ? (
          <div className="space-y-3">
            <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
              <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{shownFactValue(scrubUuidText(fact.valueDisplay), locale)}</p>
              {fact.sourceExcerpt ? <p className="mt-1.5 text-xs text-ink-muted [overflow-wrap:anywhere]">{scrubUuidText(fact.sourceExcerpt)}</p> : null}
            </div>

            {fact.evidence?.map((item) => (
              <p key={item.id} data-card-evidence="" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                {evidenceLine(item, copy)}
              </p>
            ))}

            <dl className="grid grid-cols-2 gap-2.5 text-xs">
              <div>
                <dt className="text-ink-subtle">{copy.comparison.referenceLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{formatFactReferenceCode(fact.id)}</dd>
              </div>
              <div>
                <dt className="text-ink-subtle">{copy.comparison.updatedLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">{formatTimestamp(fact.updatedAtIso)}</dd>
              </div>
              <div>
                <dt className="text-ink-subtle">{copy.comparison.validUntilLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">{fact.validUntil ? scrubUuidText(fact.validUntil) : copy.comparison.noExpiry}</dd>
              </div>
              <div>
                <dt className="text-ink-subtle">{copy.comparison.sourceDocumentLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">
                  {fact.sourceFileName
                    ? `${scrubUuidText(fact.sourceFileName)}${
                        typeof fact.sourcePage === 'number' ? ` (${copy.comparison.sourcePageUnit.replace('{page}', String(fact.sourcePage))})` : ''
                      }`
                    : fact.origin
                      ? (copy.origin[fact.origin as keyof typeof copy.origin] ?? fact.origin)
                      : resolveStatusLabel(fact.status, copy)}
                </dd>
              </div>
            </dl>
          </div>
        ) : (
          <p className="rounded-[var(--radius-control)] border border-dashed border-line bg-surface p-4 text-xs text-ink-muted">{emptyText}</p>
        )}
      </div>
    </article>
  )
}

export function SourceComparisonPanel({
  group,
  attributeName,
  onUploaded,
  certificateFields,
  evidenceRef,
  evidenceError,
  evidenceInputRef,
  picksFile,
  files,
  fileId,
  fileError,
  fileSelectRef,
  onFileChange,
  submitting,
  copy,
  onEvidenceChange,
  onRequestConfirm,
  onRequestReject,
  onDefer,
  canWrite = true,
  locale = 'zh-CN',
}: {
  group: AdjudicationConflictGroup | null
  attributeName: string
  onUploaded: (groupKey: string, fileId: string) => Promise<void>
  /** the B2-09 fields, for a certification claim */
  certificateFields?: ReactNode
  evidenceRef: string
  evidenceError: boolean
  evidenceInputRef: RefObject<HTMLInputElement | null>
  picksFile: boolean
  files: readonly EvidenceFileOption[]
  fileId: string
  fileError: boolean
  fileSelectRef: RefObject<HTMLSelectElement | null>
  onFileChange: (fileId: string) => void
  submitting: boolean
  copy: AdjudicateMessages
  onEvidenceChange: (value: string) => void
  onRequestConfirm: (outcome: ConfirmableOutcome) => void
  onRequestReject: () => void
  onDefer: () => void
  canWrite?: boolean
  readonly locale?: string
}) {
  const evidenceInputId = useId()
  const evidenceErrorId = useId()
  const fileSelectId = useId()
  const fileErrorId = useId()

  if (!group) {
    return (
      <section data-comparison-panel="empty" className="rounded-[var(--radius-card)] border border-line bg-surface p-6 text-center shadow-[var(--shadow-card)]">
        <p className="type-body text-ink-muted">{copy.comparison.selectPrompt}</p>
      </section>
    )
  }

  const riskBadgeClass =
    group.riskLevel === 'HIGH'
      ? 'border-danger/40 bg-danger/10 text-danger'
      : group.riskLevel === 'MEDIUM'
        ? 'border-warning/40 bg-warning/10 text-warning'
        : 'border-line bg-surface-muted text-ink-muted'

  const categoryLabel = copy.highRiskCategory[group.highRiskCategory]
  const evidenceHint =
    group.highRiskCategory === 'origin' ? copy.evidence.originHint : certificateFields ? copy.evidence.certificateRecordHint : copy.evidence.certificationHint

  return (
    <section data-comparison-panel="active" className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${riskBadgeClass}`}>{copy.risk[group.riskLevel]}</span>
            <span className="rounded-full border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink">
              {resolveSubjectTypeLabel(group.subjectType, copy)}
            </span>
            <span className="text-xs text-ink-muted">{attributeName}</span>
          </div>
          <h2 className="type-h2 text-ink">{group.subjectLabel}</h2>
          <p className="type-caption text-ink-muted">{categoryLabel}</p>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SourceEntryCard
          locale={locale}
          slot="source-a"
          title={copy.comparison.sourceATitle}
          subtitle={copy.comparison.sourceASubtitle}
          emptyText={copy.comparison.sourceAEmpty}
          fact={group.sourceA}
          copy={copy}
        />
        <SourceEntryCard
          locale={locale}
          slot="source-b"
          title={copy.comparison.sourceBTitle}
          subtitle={copy.comparison.sourceBSubtitle}
          emptyText={copy.comparison.sourceBEmpty}
          fact={group.sourceB}
          copy={copy}
        />
      </div>

      {canWrite ? (
        <>
          <div
            data-high-risk-guard={group.requiresEvidence ? 'required' : 'optional'}
            data-high-risk-category={group.highRiskCategory}
            className={`space-y-2.5 rounded-[var(--radius-control)] border p-4 ${
              group.requiresEvidence ? 'border-warning/40 bg-warning/5' : 'border-line bg-surface-muted/40'
            }`}
          >
            {group.requiresEvidence ? (
              <div className="space-y-1">
                <p className="text-xs font-semibold text-ink">{copy.evidence.guardTitle}</p>
                <p className="text-xs text-ink-muted">{evidenceHint}</p>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={evidenceInputId} className="block text-xs font-medium text-ink">
                {group.requiresEvidence ? copy.evidence.inputLabel : copy.evidence.optionalInputLabel}
              </label>
              <input
                ref={evidenceInputRef}
                id={evidenceInputId}
                type="text"
                data-evidence-input=""
                value={evidenceRef}
                disabled={submitting}
                aria-required={group.requiresEvidence ? 'true' : undefined}
                aria-invalid={evidenceError ? 'true' : undefined}
                aria-describedby={evidenceError ? evidenceErrorId : undefined}
                placeholder={copy.evidence.placeholder}
                onChange={(e) => onEvidenceChange(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm text-ink placeholder:text-ink-subtle focus:border-brand focus:outline-none"
              />
              {evidenceError ? (
                <p id={evidenceErrorId} role="alert" data-evidence-error="true" className="text-xs font-medium text-danger">
                  {copy.evidence.errorMissing}
                </p>
              ) : null}
              {!group.requiresEvidence && (group.sourceA?.origin || group.sourceB?.origin) ? (
                <p className="text-xs text-ink-subtle">{copy.evidence.optionalNotSaved}</p>
              ) : null}
            </div>

            {picksFile ? (
              <div className="space-y-1.5">
                <label htmlFor={fileSelectId} className="block text-xs font-medium text-ink">
                  {copy.evidence.fileLabel}
                </label>
                <select
                  ref={fileSelectRef}
                  id={fileSelectId}
                  data-evidence-file=""
                  value={fileId}
                  disabled={submitting}
                  aria-required="true"
                  aria-invalid={fileError ? 'true' : undefined}
                  aria-describedby={fileError ? fileErrorId : undefined}
                  onChange={(e) => onFileChange(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm text-ink focus:border-brand"
                >
                  <option value="">{copy.evidence.filePlaceholder}</option>
                  {files.map((file) => (
                    <option key={file.id} value={file.id}>
                      {scrubUuidText(file.fileName)}
                    </option>
                  ))}
                </select>
                {fileError ? (
                  <p id={fileErrorId} role="alert" data-evidence-error="true" className="text-xs font-medium text-danger">
                    {copy.evidence.errorMissingFile}
                  </p>
                ) : null}
                <EvidenceUpload
                  key={group.groupKey}
                  locale={locale}
                  copy={copy}
                  disabled={submitting}
                  onUploaded={(fileId) => onUploaded(group.groupKey, fileId)}
                />
              </div>
            ) : null}
            {certificateFields}
          </div>

          <div className="space-y-2 border-t border-line pt-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="default"
                data-adjudicate-action="adopt-a"
                disabled={submitting || !group.sourceA}
                onClick={() => onRequestConfirm('adopt-a')}
                className="ui-press-primary min-h-11"
              >
                {group.hasValueConflict ? copy.actions.adoptA : group.requiresEvidence ? copy.actions.confirmEvidence : copy.actions.confirmValue}
              </Button>

              <Button
                type="button"
                variant="outline"
                data-adjudicate-action="adopt-b"
                disabled={submitting || !group.sourceB}
                onClick={() => onRequestConfirm('adopt-b')}
                className="min-h-11"
              >
                {copy.actions.adoptB}
              </Button>

              <Button
                type="button"
                variant="outline"
                data-adjudicate-action="keep-both"
                disabled={submitting || !group.canKeepBoth}
                title={!group.canKeepBoth ? copy.actions.keepBothDisabledHint : undefined}
                onClick={() => onRequestConfirm('keep-both')}
                className="min-h-11"
              >
                {copy.actions.keepBoth}
              </Button>

              <Button
                type="button"
                variant="outline"
                data-adjudicate-action="reject"
                disabled={submitting || !group.sourceA || Boolean(group.sourceA.origin && group.sourceA.status.toUpperCase() !== 'DRAFT')}
                onClick={onRequestReject}
                className="min-h-11"
              >
                {copy.actions.reject}
              </Button>

              <Button
                type="button"
                variant="ghost"
                data-adjudicate-action="defer"
                disabled={submitting}
                onClick={onDefer}
                className="min-h-11 border border-line"
              >
                {copy.actions.defer}
              </Button>
            </div>
            {!group.canKeepBoth ? <p className="type-caption text-ink-subtle">{copy.actions.keepBothDisabledHint}</p> : null}
          </div>
        </>
      ) : null}
    </section>
  )
}
