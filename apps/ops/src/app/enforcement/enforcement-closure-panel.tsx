'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import {
  ENFORCEMENT_CLOSURES_ENDPOINT,
  type EnforcementFilterParams,
  type EnforcementMessages,
  type EnforcementSnapshot,
  type EnforcementValidationErrorCode,
  filterActiveActions,
  type ReportClosureReceipt,
  validateAndCloseAbuseReportCase,
} from './enforcement-model'

export interface EnforcementClosurePanelProps {
  readonly copy: EnforcementMessages
  readonly snapshot: EnforcementSnapshot
  readonly filters: EnforcementFilterParams
  readonly canWrite: boolean
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
  readonly onSnapshotChange: (next: EnforcementSnapshot) => void
  readonly onAnnounce: (message: string) => void
  /** Set on the live page: every write is followed by a fresh read of the database. */
  readonly reloadAfterWrite?: () => Promise<void>
}

export function EnforcementClosurePanel({
  copy,
  snapshot,
  filters,
  canWrite,
  currentStaffId,
  currentStaffRole,
  viewportMode = 'auto',
  nowProvider,
  onSnapshotChange,
  onAnnounce,
  reloadAfterWrite,
}: EnforcementClosurePanelProps) {
  const sectionHeadingId = useId()
  const closureFormHeadingId = useId()
  const queueSelectId = useId()
  const actionSelectId = useId()
  const noteInputId = useId()
  const closureErrorId = useId()

  const [closureQueueSafeKey, setClosureQueueSafeKey] = useState<string>('')
  const [closureEnforcementSafeKey, setClosureEnforcementSafeKey] = useState<string>('')
  const [resolutionNote, setResolutionNote] = useState<string>('')
  const [closureError, setClosureError] = useState<{
    readonly errorCode: EnforcementValidationErrorCode
    readonly field: 'queueItem' | 'enforcementAction' | 'resolutionNote' | 'role'
  } | null>(null)
  const [submittingClosure, setSubmittingClosure] = useState(false)
  const [latestClosureReceipt, setLatestClosureReceipt] = useState<ReportClosureReceipt | null>(null)

  const queueSelectRef = useRef<HTMLSelectElement>(null)
  const actionSelectRef = useRef<HTMLSelectElement>(null)
  const noteInputRef = useRef<HTMLTextAreaElement>(null)

  const filteredActions = filterActiveActions(snapshot.activeActions, filters)
  const openQueueItems = snapshot.queueItems.filter((q) => q.status !== 'CLOSED')
  const activeEnforcementRecords = snapshot.activeActions.filter((a) => a.status === 'ACTIVE')

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopContainerClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileContainerClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

  async function handleClosureSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingClosure) return

    const nowMs = nowProvider ? nowProvider() : Date.now()
    const check = validateAndCloseAbuseReportCase({
      snapshot,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      queueItemSafeKey: closureQueueSafeKey,
      enforcementActionSafeKey: closureEnforcementSafeKey,
      resolutionNote,
      nowMs,
    })

    if (!check.ok) {
      setClosureError({ errorCode: check.errorCode, field: check.field })
      if (check.field === 'queueItem') queueSelectRef.current?.focus()
      else if (check.field === 'enforcementAction') actionSelectRef.current?.focus()
      else if (check.field === 'resolutionNote') noteInputRef.current?.focus()
      return
    }

    setSubmittingClosure(true)
    try {
      let receipt = check.closureReceipt
      if (typeof fetch === 'function') {
        const resp = await fetch(ENFORCEMENT_CLOSURES_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            closureRef: check.closureReceipt.closureRef,
            auditRef: check.closureReceipt.auditRef,
            queueShortRef: check.closureReceipt.queueShortRef,
            reportShortRef: check.closureReceipt.reportShortRef,
            enforcementShortRef: check.closureReceipt.enforcementShortRef,
            tenantShortRef: check.closureReceipt.tenantShortRef,
            resolutionNote: check.closureReceipt.resolutionNote,
          }),
        })
        if (!resp.ok) {
          setClosureError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
          return
        }
        // The page's own reference numbers are placeholders; show the ones for the stored record
        if (reloadAfterWrite) receipt = { ...receipt, ...((await resp.json()) as { closureRef: string; auditRef: string }) }
      }

      setClosureError(null)
      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(check.nextSnapshot))
      setLatestClosureReceipt(receipt)
      setClosureQueueSafeKey('')
      setClosureEnforcementSafeKey('')
      setResolutionNote('')
      onAnnounce(copy.liveAnnouncer.reportClosed)
    } catch {
      setClosureError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
    } finally {
      setSubmittingClosure(false)
    }
  }

  return (
    <section
      data-enforcement-closure-panel=""
      aria-labelledby={sectionHeadingId}
      className="min-w-0 space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={sectionHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.closure.sectionTitle}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.closure.sectionSubtitle}</p>
      </div>

      {filteredActions.length === 0 ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-xs text-ink-muted">{copy.closure.activeEmptyHint}</p>
      ) : (
        <>
          {showDesktopTable ? (
            <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
              <table className="w-full min-w-full border-collapse text-left text-sm">
                <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                  {copy.closure.activeTableCaption}
                </caption>
                <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3">
                      {copy.closure.cols.enforcementRef}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.closure.cols.auditRef}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.closure.cols.tenant}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.closure.cols.kind}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.closure.cols.policyCode}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.closure.cols.status}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.closure.cols.effectiveAt}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredActions.map((actItem) => (
                    <tr key={actItem.safeKey} data-active-enforcement={actItem.safeKey} className="align-top">
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-ink">{actItem.shortRef}</td>
                      <td className="px-4 py-3 font-mono text-xs text-ink-muted">{actItem.auditRef}</td>
                      <td className="px-4 py-3 text-xs text-ink">
                        <div className="font-mono font-medium">{actItem.tenantShortRef}</div>
                        <div className="text-ink-muted [overflow-wrap:anywhere]">{actItem.tenantName}</div>
                      </td>
                      <td className="px-4 py-3 text-xs font-medium text-ink">{copy.kinds[actItem.kind]}</td>
                      <td className="px-4 py-3 text-xs text-ink">{copy.categories[actItem.policyCode]}</td>
                      <td className="px-4 py-3 text-xs">
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-1 text-xs font-medium text-ok">
                          {copy.closure.activeStatusBadge}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-ink-muted">{actItem.effectiveAtUtc8}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {showMobileCards ? (
            <div className={`${mobileContainerClass} space-y-3`}>
              {filteredActions.map((actItem) => (
                <article
                  key={actItem.safeKey}
                  data-mobile-card="enforcement-action"
                  data-active-enforcement={actItem.safeKey}
                  className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-ink">
                      {actItem.shortRef} · {actItem.auditRef}
                    </span>
                    <span className="rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{copy.closure.activeStatusBadge}</span>
                  </div>
                  <div className="text-xs font-medium text-ink [overflow-wrap:anywhere]">
                    {actItem.tenantShortRef} · {actItem.tenantName}
                  </div>
                  <div className="text-xs text-ink-muted">
                    {copy.kinds[actItem.kind]} · {copy.categories[actItem.policyCode]}
                  </div>
                  <div className="font-mono text-xs text-ink-muted">{actItem.effectiveAtUtc8}</div>
                </article>
              ))}
            </div>
          ) : null}
        </>
      )}

      {canWrite ? (
        <form
          method="POST"
          action={ENFORCEMENT_CLOSURES_ENDPOINT}
          data-enforcement-closure-form=""
          aria-labelledby={closureFormHeadingId}
          onSubmit={handleClosureSubmit}
          className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted p-5"
        >
          <h3 id={closureFormHeadingId} className="type-h3 text-ink">
            {copy.closure.formTitle}
          </h3>

          {closureError ? (
            <div
              id={closureErrorId}
              role="alert"
              data-closure-error={closureError.errorCode}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[closureError.errorCode]}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <label htmlFor={queueSelectId} className="block text-xs font-medium text-ink">
                {copy.closure.queueSelectLabel}
              </label>
              <select
                id={queueSelectId}
                ref={queueSelectRef}
                name="closureQueueSafeKey"
                value={closureQueueSafeKey}
                aria-invalid={closureError?.field === 'queueItem' ? 'true' : 'false'}
                aria-describedby={closureError?.field === 'queueItem' ? closureErrorId : undefined}
                onChange={(e) => {
                  setClosureQueueSafeKey(e.target.value)
                  if (closureError?.field === 'queueItem') setClosureError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.closure.queueSelectPlaceholder}</option>
                {openQueueItems.map((q) => (
                  <option key={q.safeKey} value={q.safeKey}>
                    {q.shortRef} · {copy.categories[q.category]} ({q.boundTenantShortRef ?? copy.triage.unboundBadge})
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={actionSelectId} className="block text-xs font-medium text-ink">
                {copy.closure.enforcementSelectLabel}
              </label>
              <select
                id={actionSelectId}
                ref={actionSelectRef}
                name="closureEnforcementSafeKey"
                value={closureEnforcementSafeKey}
                aria-invalid={closureError?.field === 'enforcementAction' ? 'true' : 'false'}
                aria-describedby={closureError?.field === 'enforcementAction' ? closureErrorId : undefined}
                onChange={(e) => {
                  setClosureEnforcementSafeKey(e.target.value)
                  if (closureError?.field === 'enforcementAction') setClosureError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.closure.enforcementSelectPlaceholder}</option>
                {activeEnforcementRecords.map((actRecord) => (
                  <option key={actRecord.safeKey} value={actRecord.safeKey}>
                    {actRecord.shortRef} · {actRecord.tenantShortRef} · {copy.kinds[actRecord.kind]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={noteInputId} className="block text-xs font-medium text-ink">
              {copy.closure.resolutionNoteLabel}
            </label>
            <textarea
              id={noteInputId}
              ref={noteInputRef}
              name="resolutionNote"
              rows={2}
              value={resolutionNote}
              placeholder={copy.closure.resolutionNotePlaceholder}
              aria-invalid={closureError?.field === 'resolutionNote' ? 'true' : 'false'}
              aria-describedby={closureError?.field === 'resolutionNote' ? closureErrorId : undefined}
              onChange={(e) => {
                setResolutionNote(e.target.value)
                if (closureError?.field === 'resolutionNote') setClosureError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={submittingClosure}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 py-2.5 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {copy.closure.submitClosureButton}
            </button>
          </div>
        </form>
      ) : null}

      {latestClosureReceipt ? (
        <section
          data-enforcement-closure-receipt={latestClosureReceipt.closureRef}
          aria-label={copy.receipt.closureTitle}
          className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-ok bg-ok-soft p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-h3 font-semibold text-ok">{copy.receipt.closureTitle}</h3>
            <span className="font-mono text-xs font-semibold text-ink">
              {copy.receipt.closureRefLabel}: {latestClosureReceipt.closureRef} · {copy.receipt.auditRefLabel}: {latestClosureReceipt.auditRef}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 text-xs text-ink sm:grid-cols-2">
            <div>
              <span className="font-medium">{copy.receipt.queueRefLabel}: </span>
              <span className="font-mono">
                {latestClosureReceipt.queueShortRef} ({latestClosureReceipt.reportShortRef})
              </span>
            </div>
            <div>
              <span className="font-medium">{copy.receipt.enforcementRefLabel}: </span>
              <span className="font-mono">{latestClosureReceipt.enforcementShortRef}</span>
            </div>
            <div>
              <span className="font-medium">{copy.receipt.tenantLabel}: </span>
              <span>
                {latestClosureReceipt.tenantShortRef} · {latestClosureReceipt.tenantName}
              </span>
            </div>
            <div>
              <span className="font-medium">{copy.receipt.timestampLabel}: </span>
              <span className="font-mono">{latestClosureReceipt.closedAtUtc8}</span>
            </div>
          </div>

          <p className="rounded-[var(--radius-control)] bg-surface px-3 py-2 text-xs font-medium text-ink [overflow-wrap:anywhere]">
            {copy.receipt.singleAppealNotice}
          </p>
        </section>
      ) : null}
    </section>
  )
}
