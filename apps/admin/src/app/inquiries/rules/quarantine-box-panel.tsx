'use client'

import Link from 'next/link'
import { useId, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { InquiryRulesDialog } from './inquiry-rules-dialog'
import {
  buildQuarantineReleaseEndpoint,
  buildQuarantineSpamEndpoint,
  classifyHttpFailureStatus,
  type InquiryRulesMessages,
  type NormalizedQuarantineInquiry,
  type NormalizedSuppressionRecord,
  normalizeSuppressionRecord,
  type QuarantineRiskTier,
  type ResourceSectionState,
} from './inquiry-rules-model'

export interface QuarantineBoxPanelProps {
  readonly copy: InquiryRulesMessages['quarantine']
  readonly sectionState: ResourceSectionState
  readonly items: readonly NormalizedQuarantineInquiry[]
  readonly readOnly: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onReload: () => void
  readonly onItemRemoved: (safeKey: string) => void
  readonly onSuppressionSynced: (record: NormalizedSuppressionRecord) => void
  readonly onAnnounce: (message: string) => void
}

function riskBadgeClass(tier: QuarantineRiskTier): string {
  if (tier === 'HIGH') return 'border-danger/30 bg-danger-soft text-danger'
  if (tier === 'MEDIUM') return 'border-warn/30 bg-warn-soft text-warn'
  if (tier === 'LOW') return 'border-info/30 bg-info-soft text-info'
  return 'border-line bg-surface-muted text-ink-muted'
}

function formatRiskBadgeLabel(item: NormalizedQuarantineInquiry, riskCopy: InquiryRulesMessages['quarantine']['riskTier']): string {
  if (item.riskScore === null || item.riskTier === 'UNKNOWN') {
    return riskCopy.UNKNOWN
  }
  return `${riskCopy[item.riskTier]} · ${item.riskScore} ${riskCopy.scoreSuffix}`
}

export function QuarantineBoxPanel({
  copy,
  sectionState,
  items,
  readOnly,
  viewportMode = 'auto',
  onReload,
  onItemRemoved,
  onSuppressionSynced,
  onAnnounce,
}: QuarantineBoxPanelProps) {
  const headingId = useId()
  const checkboxId = useId()

  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<{
    readonly kind: 'released' | 'spam'
    readonly shortRef: string
    readonly syncedSuppression: boolean
  } | null>(null)
  const [mutationNotice, setMutationNotice] = useState<{
    readonly kind: 'not_connected' | 'forbidden' | 'error'
    readonly message: string
  } | null>(null)

  const [spamTarget, setSpamTarget] = useState<NormalizedQuarantineInquiry | null>(null)
  const [addToSuppression, setAddToSuppression] = useState(false)
  const [submittingSpam, setSubmittingSpam] = useState(false)

  const handleRelease = async (item: NormalizedQuarantineInquiry) => {
    if (readOnly || busyKey) return
    setBusyKey(item.safeKey)
    setMutationNotice(null)
    setReceipt(null)

    try {
      const res = await fetch(buildQuarantineReleaseEndpoint(item.rawId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sourceBox: 'quarantine', targetBox: 'inbox' }),
      })

      if (!res.ok) {
        const gone = res.status === 404 || res.status === 409
        const failureKind = gone ? 'error' : classifyHttpFailureStatus(res.status)
        const msg = gone
          ? copy.mutationGone
          : failureKind === 'not_connected'
            ? copy.mutationNotConnected
            : failureKind === 'forbidden'
              ? copy.mutationForbidden
              : copy.mutationError
        setMutationNotice({ kind: failureKind, message: msg })
        return
      }

      onItemRemoved(item.safeKey)
      setReceipt({ kind: 'released', shortRef: item.shortRef, syncedSuppression: false })
      onAnnounce(`${copy.releasedReceiptPrefix} ${item.shortRef}`)
    } catch {
      setMutationNotice({ kind: 'error', message: copy.mutationError })
    } finally {
      setBusyKey(null)
    }
  }

  const openSpamDialog = (item: NormalizedQuarantineInquiry) => {
    if (readOnly || busyKey) return
    setMutationNotice(null)
    setAddToSuppression(false)
    setSpamTarget(item)
  }

  const handleConfirmSpam = async () => {
    if (!spamTarget || submittingSpam) return
    setSubmittingSpam(true)
    setMutationNotice(null)
    setReceipt(null)

    try {
      const res = await fetch(buildQuarantineSpamEndpoint(spamTarget.rawId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          sourceBox: 'quarantine',
          confirmSpam: true,
          addToSuppression,
        }),
      })

      if (!res.ok) {
        const gone = res.status === 404 || res.status === 409
        const failureKind = gone ? 'error' : classifyHttpFailureStatus(res.status)
        const msg = gone
          ? copy.mutationGone
          : failureKind === 'not_connected'
            ? copy.mutationNotConnected
            : failureKind === 'forbidden'
              ? copy.mutationForbidden
              : copy.mutationError
        setSpamTarget(null)
        setMutationNotice({ kind: failureKind, message: msg })
        return
      }

      let syncedRecord: NormalizedSuppressionRecord | null = null
      try {
        const payload = (await res.json()) as {
          suppression?: unknown
          suppressionAdded?: boolean
        }
        if (payload?.suppression) {
          syncedRecord = normalizeSuppressionRecord(payload.suppression)
        } else if (addToSuppression && payload?.suppressionAdded !== false) {
          syncedRecord = normalizeSuppressionRecord({
            id: `spam-sup-${spamTarget.rawId}`,
            maskedHint: spamTarget.senderDomain ? `***@${spamTarget.senderDomain}` : '',
            reason: 'SPAM_COMPLAINT',
            createdAtIso: new Date().toISOString(),
          })
        }
      } catch {
        if (addToSuppression) {
          syncedRecord = normalizeSuppressionRecord({
            id: `spam-sup-${spamTarget.rawId}`,
            maskedHint: spamTarget.senderDomain ? `***@${spamTarget.senderDomain}` : '',
            reason: 'SPAM_COMPLAINT',
            createdAtIso: new Date().toISOString(),
          })
        }
      }

      const targetKey = spamTarget.safeKey
      const targetRef = spamTarget.shortRef
      const didSync = Boolean(addToSuppression && syncedRecord)

      setSpamTarget(null)
      onItemRemoved(targetKey)
      if (syncedRecord) {
        onSuppressionSynced(syncedRecord)
      }
      setReceipt({
        kind: 'spam',
        shortRef: targetRef,
        syncedSuppression: didSync,
      })
      onAnnounce(`${didSync ? copy.spamReceiptWithSuppression : copy.spamReceiptPrefix} ${targetRef}`)
    } catch {
      setMutationNotice({ kind: 'error', message: copy.mutationError })
    } finally {
      setSubmittingSpam(false)
    }
  }

  return (
    <section
      data-panel="quarantine"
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

      {receipt ? (
        <div
          data-quarantine-receipt={receipt.kind}
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 text-ok"
        >
          <p className="min-w-0 flex-1 type-body-strong [overflow-wrap:anywhere]">
            {receipt.kind === 'released'
              ? `${copy.releasedReceiptPrefix} ${receipt.shortRef}`
              : `${receipt.syncedSuppression ? copy.spamReceiptWithSuppression : copy.spamReceiptPrefix} ${receipt.shortRef}`}
          </p>
          {receipt.kind === 'released' ? (
            <Button asChild variant="outline" size="sm" className="min-h-11 bg-surface text-ink">
              <Link href="/inquiries" className="min-h-11">
                {copy.openMainInboxLink}
              </Link>
            </Button>
          ) : null}
        </div>
      ) : null}

      {mutationNotice ? (
        <div
          data-quarantine-mutation-honest={mutationNotice.kind === 'not_connected' ? 'not-connected' : undefined}
          role={mutationNotice.kind === 'not_connected' ? 'status' : 'alert'}
          className={cn(
            'rounded-[var(--radius-control)] border px-4 py-3 type-body [overflow-wrap:anywhere]',
            mutationNotice.kind === 'not_connected' ? 'border-warn/30 bg-warn-soft text-warn' : 'border-danger/30 bg-danger-soft text-danger',
          )}
        >
          {mutationNotice.message}
        </div>
      ) : null}

      {sectionState === 'loading' ? (
        <SkeletonTable rows={3} columns={5} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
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
          <div>
            <Button type="button" variant="outline" data-quarantine-action="retry" onClick={onReload} className="min-h-11 bg-surface">
              {copy.recheckBtn}
            </Button>
          </div>
        </div>
      ) : sectionState === 'error' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <div className="space-y-1">
            <h3 className="type-h3 text-danger [overflow-wrap:anywhere]">{copy.errorTitle}</h3>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.errorDescription}</p>
          </div>
          <Button type="button" variant="default" data-quarantine-action="retry" onClick={onReload} className="min-h-11">
            {copy.retryBtn}
          </Button>
        </div>
      ) : sectionState === 'forbidden' ? (
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.forbiddenTitle}</h3>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.forbiddenDescription}</p>
        </div>
      ) : sectionState === 'empty' ? (
        <div data-empty-state="quarantine" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-center">
          <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.emptyTitle}</h3>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.emptyDescription}</p>
        </div>
      ) : (
        <>
          <div data-layout="desktop-table" className="hidden overflow-x-auto rounded-[var(--radius-control)] border border-line md:block">
            <table data-slot="quarantine-table" className="w-full border-collapse text-left">
              <caption className="sr-only">{copy.table.caption}</caption>
              <thead>
                <tr className="border-b border-line bg-surface-muted">
                  <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                    {copy.table.colRefAndRegion}
                  </th>
                  <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                    {copy.table.colBuyerSummary}
                  </th>
                  <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                    {copy.table.colHitReason}
                  </th>
                  <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                    {copy.table.colReceivedAt}
                  </th>
                  <th scope="col" className="px-3.5 py-3 type-caption font-semibold text-ink-muted">
                    {copy.table.colActions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.map((item) => {
                  const isBusy = busyKey === item.safeKey
                  return (
                    <tr key={item.safeKey} data-quarantine-row={item.safeKey} className="hover:bg-surface-hover">
                      <th scope="row" className="px-3.5 py-3 align-top font-normal">
                        <div className="space-y-1">
                          <span className="block font-mono text-xs font-semibold text-ink">{item.shortRef}</span>
                          <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-canvas px-2 py-0.5 text-xs font-medium text-ink-muted">
                            {item.sourceRegion}
                          </span>
                        </div>
                      </th>
                      <td className="max-w-xs px-3.5 py-3 align-top type-body text-ink [overflow-wrap:anywhere]">{item.buyerMaskedSummary}</td>
                      <td className="max-w-xs px-3.5 py-3 align-top">
                        <div className="space-y-1">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium',
                              riskBadgeClass(item.riskTier),
                            )}
                          >
                            {formatRiskBadgeLabel(item, copy.riskTier)}
                          </span>
                          <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.hitReasons[item.hitReasonCode]}</p>
                          {item.hitReasonDetail ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{item.hitReasonDetail}</p> : null}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-3 align-top font-mono text-xs text-ink-muted">
                        <ReaderTime value={item.receivedAtDisplay} />
                      </td>
                      <td className="px-3.5 py-3 align-top">
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-quarantine-action="release"
                            data-quarantine-key={item.safeKey}
                            disabled={readOnly || isBusy}
                            onClick={() => void handleRelease(item)}
                            className="min-h-11"
                          >
                            {isBusy ? copy.releasingBtn : copy.releaseBtn}
                          </Button>
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            data-quarantine-action="open-spam-dialog"
                            data-quarantine-key={item.safeKey}
                            disabled={readOnly || isBusy}
                            onClick={() => openSpamDialog(item)}
                            className="min-h-11"
                          >
                            {copy.confirmSpamBtn}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div data-layout="mobile-cards" className="min-w-0 space-y-3 md:hidden">
            {items.map((item) => {
              const isBusy = busyKey === item.safeKey
              return (
                <article
                  key={item.safeKey}
                  data-quarantine-card={item.safeKey}
                  className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{item.shortRef}</span>
                      <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 text-xs text-ink-muted">{item.sourceRegion}</span>
                    </div>
                    <span
                      className={cn(
                        'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium',
                        riskBadgeClass(item.riskTier),
                      )}
                    >
                      {formatRiskBadgeLabel(item, copy.riskTier)}
                    </span>
                  </div>

                  <p className="type-body text-ink [overflow-wrap:anywhere]">{item.buyerMaskedSummary}</p>

                  <div className="space-y-0.5">
                    <p className="type-caption font-medium text-ink [overflow-wrap:anywhere]">{copy.hitReasons[item.hitReasonCode]}</p>
                    {item.hitReasonDetail ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{item.hitReasonDetail}</p> : null}
                    <p className="font-mono text-xs text-ink-subtle">
                      <ReaderTime value={item.receivedAtDisplay} />
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Button
                      type="button"
                      variant="outline"
                      data-quarantine-action="release"
                      data-quarantine-key={item.safeKey}
                      disabled={readOnly || isBusy}
                      onClick={() => void handleRelease(item)}
                      className="min-h-11 w-full"
                    >
                      {isBusy ? copy.releasingBtn : copy.releaseBtn}
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      data-quarantine-action="open-spam-dialog"
                      data-quarantine-key={item.safeKey}
                      disabled={readOnly || isBusy}
                      onClick={() => openSpamDialog(item)}
                      className="min-h-11 w-full"
                    >
                      {copy.confirmSpamBtn}
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        </>
      )}

      <InquiryRulesDialog
        id="quarantine-confirm-spam-dialog"
        open={spamTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !submittingSpam) {
            setSpamTarget(null)
          }
        }}
        title={copy.spamDialog.title}
        description={copy.spamDialog.description}
        closeLabel={copy.spamDialog.closeLabel}
        preventDismiss={submittingSpam}
        viewportMode={viewportMode}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-quarantine-action="cancel-spam"
              disabled={submittingSpam}
              onClick={() => setSpamTarget(null)}
              className="min-h-11"
            >
              {copy.spamDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              variant="danger"
              data-quarantine-action="confirm-spam"
              disabled={submittingSpam}
              onClick={() => void handleConfirmSpam()}
              className="min-h-11"
            >
              {submittingSpam ? copy.spamDialog.submittingBtn : copy.spamDialog.confirmBtn}
            </Button>
          </>
        }
      >
        {spamTarget ? (
          <div className="min-w-0 space-y-4">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <DataRow label={copy.spamDialog.refLabel} value={spamTarget.shortRef} />
              <DataRow label={copy.spamDialog.regionLabel} value={spamTarget.sourceRegion} />
              <DataRow
                label={copy.spamDialog.riskLabel}
                value={spamTarget.riskScore === null ? copy.riskTier.UNKNOWN : `${spamTarget.riskScore} ${copy.riskTier.scoreSuffix}`}
              />
              <DataRow label={copy.spamDialog.summaryLabel} value={spamTarget.buyerMaskedSummary} className="sm:col-span-3" />
            </div>

            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <label htmlFor={checkboxId} className="flex min-h-11 cursor-pointer items-start gap-3">
                <input
                  id={checkboxId}
                  type="checkbox"
                  name="addToSuppression"
                  checked={addToSuppression}
                  disabled={submittingSpam}
                  onChange={(event) => setAddToSuppression(event.target.checked)}
                  className="mt-1 size-4 shrink-0 rounded border-line-strong"
                />
                <span className="min-w-0 space-y-1">
                  <span className="block type-body-strong text-ink [overflow-wrap:anywhere]">{copy.spamDialog.syncSuppressionLabel}</span>
                  <span className="block type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.spamDialog.syncSuppressionHint}</span>
                </span>
              </label>
            </div>
          </div>
        ) : null}
      </InquiryRulesDialog>
    </section>
  )
}
