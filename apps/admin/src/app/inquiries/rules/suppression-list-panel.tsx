'use client'

import { useId, useMemo, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { InquiryRulesDialog } from './inquiry-rules-dialog'
import {
  classifyHttpFailureStatus,
  filterSuppressionRecords,
  type InquiryRulesMessages,
  type NormalizedSuppressionRecord,
  type ResourceSectionState,
  SUPPRESSIONS_ENDPOINT,
  type SuppressionReasonCode,
} from './inquiry-rules-model'

export interface SuppressionListPanelProps {
  readonly copy: InquiryRulesMessages['suppressions']
  readonly sectionState: ResourceSectionState
  readonly items: readonly NormalizedSuppressionRecord[]
  readonly readOnly: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onReload: () => void
  readonly onItemRemoved: (safeKey: string) => void
  readonly onAnnounce: (message: string) => void
}

function reasonBadgeClass(reason: SuppressionReasonCode): string {
  if (reason === 'SPAM_COMPLAINT') return 'border-danger/30 bg-danger-soft text-danger'
  if (reason === 'HARD_BOUNCE') return 'border-warn/30 bg-warn-soft text-warn'
  if (reason === 'GDPR_ERASURE_TOMBSTONE') return 'border-brand/30 bg-brand-soft text-brand'
  return 'border-info/30 bg-info-soft text-info'
}

export function SuppressionListPanel({
  copy,
  sectionState,
  items,
  readOnly,
  viewportMode = 'auto',
  onReload,
  onItemRemoved,
  onAnnounce,
}: SuppressionListPanelProps) {
  const headingId = useId()
  const searchHeadingId = useId()
  const searchInputId = useId()

  const [keyword, setKeyword] = useState('')
  const [removeTarget, setRemoveTarget] = useState<NormalizedSuppressionRecord | null>(null)
  const [removing, setRemoving] = useState(false)
  const [removedReceiptRef, setRemovedReceiptRef] = useState<string | null>(null)
  const [deleteNotice, setDeleteNotice] = useState<{
    readonly kind: 'not_connected' | 'forbidden' | 'error'
    readonly message: string
  } | null>(null)

  const filteredItems = useMemo(() => filterSuppressionRecords(items, keyword), [items, keyword])

  const handleConfirmRemove = async () => {
    if (!removeTarget || removing) return
    setRemoving(true)
    setDeleteNotice(null)
    setRemovedReceiptRef(null)

    try {
      const res = await fetch(SUPPRESSIONS_ENDPOINT, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          id: removeTarget.rawId,
          recipientEmailSha256: removeTarget.rawSha256,
        }),
      })

      if (!res.ok) {
        const failureKind = classifyHttpFailureStatus(res.status)
        const message = failureKind === 'not_connected' ? copy.deleteNotConnected : failureKind === 'forbidden' ? copy.deleteForbidden : copy.deleteError
        setRemoveTarget(null)
        setDeleteNotice({ kind: failureKind, message })
        return
      }

      const targetKey = removeTarget.safeKey
      const targetRef = removeTarget.shortRef
      setRemoveTarget(null)
      onItemRemoved(targetKey)
      setRemovedReceiptRef(targetRef)
      onAnnounce(`${copy.removedReceiptPrefix} ${targetRef}`)
    } catch {
      setDeleteNotice({ kind: 'error', message: copy.deleteError })
    } finally {
      setRemoving(false)
    }
  }

  return (
    <section
      data-panel="suppressions"
      data-section-state={sectionState}
      aria-labelledby={headingId}
      aria-busy={sectionState === 'loading' ? 'true' : undefined}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.sectionTitle}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.sectionSubtitle}</p>
      </div>

      {removedReceiptRef ? (
        <div
          data-suppressions-receipt="removed"
          role="status"
          className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 type-body-strong text-ok [overflow-wrap:anywhere]"
        >
          {copy.removedReceiptPrefix} {removedReceiptRef}
        </div>
      ) : null}

      {deleteNotice ? (
        <div
          data-suppressions-delete-honest={deleteNotice.kind === 'not_connected' ? 'not-connected' : undefined}
          role={deleteNotice.kind === 'not_connected' ? 'status' : 'alert'}
          className={cn(
            'rounded-[var(--radius-control)] border px-4 py-3 type-body [overflow-wrap:anywhere]',
            deleteNotice.kind === 'not_connected' ? 'border-warn/30 bg-warn-soft text-warn' : 'border-danger/30 bg-danger-soft text-danger',
          )}
        >
          {deleteNotice.message}
        </div>
      ) : null}

      {sectionState === 'loading' ? (
        <SkeletonTable rows={3} columns={4} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
      ) : sectionState === 'not_connected' ? (
        <div data-honest-state="not-connected" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notConnectedTitle}</h3>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.notConnectedDescription}</p>
            </div>
          </div>
          <Button type="button" variant="outline" data-suppressions-action="retry" onClick={onReload} className="min-h-11 bg-surface">
            {copy.recheckBtn}
          </Button>
        </div>
      ) : sectionState === 'error' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <div className="space-y-1">
            <h3 className="type-h3 text-danger [overflow-wrap:anywhere]">{copy.errorTitle}</h3>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.errorDescription}</p>
          </div>
          <Button type="button" variant="default" data-suppressions-action="retry" onClick={onReload} className="min-h-11">
            {copy.retryBtn}
          </Button>
        </div>
      ) : sectionState === 'forbidden' ? (
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.forbiddenTitle}</h3>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.forbiddenDescription}</p>
        </div>
      ) : sectionState === 'empty' ? (
        <div data-empty-state="suppressions" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-center">
          <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.emptyTitle}</h3>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.emptyDescription}</p>
        </div>
      ) : (
        <div className="min-w-0 space-y-4">
          <search>
            <form
              aria-labelledby={searchHeadingId}
              method="GET"
              action={SUPPRESSIONS_ENDPOINT}
              onSubmit={(event) => event.preventDefault()}
              className="grid grid-cols-1 items-end gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 md:grid-cols-12"
            >
              <span id={searchHeadingId} className="sr-only">
                {copy.search.heading}
              </span>
              <div className="min-w-0 space-y-1 md:col-span-9">
                <label htmlFor={searchInputId} className="block type-caption font-semibold text-ink">
                  {copy.search.keywordLabel}
                </label>
                <input
                  id={searchInputId}
                  type="search"
                  name="suppressionKeyword"
                  value={keyword}
                  placeholder={copy.search.keywordPlaceholder}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid="false"
                  onChange={(event) => setKeyword(event.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                />
              </div>
              <div className="md:col-span-3">
                <Button type="button" variant="outline" data-suppressions-action="clear-filter" onClick={() => setKeyword('')} className="min-h-11 w-full">
                  {copy.search.clearBtn}
                </Button>
              </div>
            </form>
          </search>

          {filteredItems.length === 0 ? (
            <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-center">
              <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.filteredEmptyTitle}</h3>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.filteredEmptyDescription}</p>
            </div>
          ) : (
            <>
              <div data-layout="desktop-table" className="hidden overflow-x-auto rounded-[var(--radius-control)] border border-line md:block">
                <table data-slot="suppressions-table" className="w-full border-collapse text-left">
                  <caption className="sr-only">{copy.table.caption}</caption>
                  <thead>
                    <tr className="border-b border-line bg-surface-muted">
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colTarget}
                      </th>
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colReason}
                      </th>
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colCreatedAt}
                      </th>
                      <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                        {copy.table.colActions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredItems.map((item) => (
                      <tr key={item.safeKey} data-suppression-row={item.safeKey} className="hover:bg-surface-hover">
                        <th scope="row" className="px-3.5 py-3 align-top font-normal">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-ink">{item.shortRef}</span>
                              <span className="type-body-strong text-ink [overflow-wrap:anywhere]">
                                {item.maskedIdentifier || copy.table.privacyRedactedTag}
                              </span>
                            </div>
                            <span className="block font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{item.fingerprintDisplay}</span>
                          </div>
                        </th>
                        <td className="px-3.5 py-3 align-top">
                          <span
                            className={cn(
                              'inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium [overflow-wrap:anywhere]',
                              reasonBadgeClass(item.reason),
                            )}
                          >
                            {copy.reasons[item.reason]}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3.5 py-3 align-top font-mono text-xs text-ink-muted">
                          <ReaderTime value={item.createdAtDisplay} />
                        </td>
                        <td className="px-3.5 py-3 align-top">
                          {item.removable === false ? null : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-suppressions-action="open-remove-dialog"
                              data-suppression-key={item.safeKey}
                              disabled={readOnly}
                              onClick={() => {
                                setDeleteNotice(null)
                                setRemoveTarget(item)
                              }}
                              className="min-h-11 text-danger"
                            >
                              {copy.table.removeBtn}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div data-layout="mobile-cards" className="min-w-0 space-y-3 md:hidden">
                {filteredItems.map((item) => (
                  <article
                    key={item.safeKey}
                    data-suppression-card={item.safeKey}
                    className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{item.shortRef}</span>
                      <span className={cn('inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium', reasonBadgeClass(item.reason))}>
                        {copy.reasons[item.reason]}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{item.maskedIdentifier || copy.table.privacyRedactedTag}</p>
                      <p className="font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{item.fingerprintDisplay}</p>
                      <p className="font-mono text-xs text-ink-subtle">
                        <ReaderTime value={item.createdAtDisplay} />
                      </p>
                    </div>

                    {item.removable === false ? null : (
                      <Button
                        type="button"
                        variant="outline"
                        data-suppressions-action="open-remove-dialog"
                        data-suppression-key={item.safeKey}
                        disabled={readOnly}
                        onClick={() => {
                          setDeleteNotice(null)
                          setRemoveTarget(item)
                        }}
                        className="min-h-11 w-full text-danger"
                      >
                        {copy.table.removeBtn}
                      </Button>
                    )}
                  </article>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <InquiryRulesDialog
        id="suppression-remove-confirm-dialog"
        open={removeTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !removing) {
            setRemoveTarget(null)
          }
        }}
        title={copy.removeDialog.title}
        description={copy.removeDialog.description}
        closeLabel={copy.removeDialog.closeLabel}
        preventDismiss={removing}
        viewportMode={viewportMode}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-suppressions-action="cancel-remove"
              disabled={removing}
              onClick={() => setRemoveTarget(null)}
              className="min-h-11"
            >
              {copy.removeDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              variant="danger"
              data-suppressions-action="confirm-remove"
              disabled={removing}
              onClick={() => void handleConfirmRemove()}
              className="min-h-11"
            >
              {removing ? copy.removeDialog.removingBtn : copy.removeDialog.confirmBtn}
            </Button>
          </>
        }
      >
        {removeTarget ? (
          <div className="min-w-0 space-y-4">
            <div
              data-suppression-risk-warning="true"
              className="flex items-start gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
            >
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                <Icon name="alertTriangle" size={18} />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.removeDialog.riskWarningTitle}</p>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.removeDialog.riskWarningBody}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <DataRow label={copy.removeDialog.refLabel} value={removeTarget.shortRef} />
              <DataRow label={copy.removeDialog.createdAtLabel} value={<ReaderTime value={removeTarget.createdAtDisplay} />} />
              <DataRow
                label={copy.removeDialog.fingerprintLabel}
                value={
                  removeTarget.maskedIdentifier ? `${removeTarget.maskedIdentifier} (${removeTarget.fingerprintDisplay})` : removeTarget.fingerprintDisplay
                }
                className="sm:col-span-2"
              />
              <DataRow label={copy.removeDialog.reasonLabel} value={copy.reasons[removeTarget.reason]} className="sm:col-span-2" />
            </div>
          </div>
        ) : null}
      </InquiryRulesDialog>
    </section>
  )
}
