'use client'

import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import en from './delivery-receipt-messages.en.json'
import zhCN from './delivery-receipt-messages.zh-CN.json'
import { partitionQaFindings, type ReleaseQaFindingView, type ReleaseQaReportBody, type ReleaseQaReportResponse } from './delivery-receipt-model'

export interface QaReportDrawerTarget {
  readonly releaseId: string
  readonly version: number
  readonly releaseStatus?: string
}

export interface QaReportDrawerProps {
  readonly locale: string
  readonly open: boolean
  readonly target: QaReportDrawerTarget | null
  readonly onOpenChange: (open: boolean) => void
  readonly returnFocusRef?: RefObject<HTMLElement | null>
}

type DrawerFetchState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly errorKind: 'not_found' | 'forbidden' | 'generic' }
  | { readonly kind: 'loaded'; readonly report: ReleaseQaReportBody | null }

export function QaReportDrawer({ locale, open, target, onOpenChange, returnFocusRef }: QaReportDrawerProps) {
  const lang = locale === 'en' ? 'en' : 'zh-CN'
  const d = (lang === 'en' ? en : zhCN).drawer

  const generatedId = useId()
  const dialogId = `qa-report-drawer-${generatedId}`
  const titleId = `${dialogId}-title`
  const descId = `${dialogId}-desc`
  const blockersHeadingId = `${dialogId}-blockers`
  const warningsHeadingId = `${dialogId}-warnings`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const onOpenChangeRef = useRef(onOpenChange)
  const requestSeqRef = useRef(0)

  onOpenChangeRef.current = onOpenChange

  const [fetchState, setFetchState] = useState<DrawerFetchState>({ kind: 'idle' })

  const loadReport = useCallback(async (releaseId: string) => {
    const seq = requestSeqRef.current + 1
    requestSeqRef.current = seq
    setFetchState({ kind: 'loading' })

    try {
      const res = await fetch(`/api/releases/${encodeURIComponent(releaseId)}/qa-report`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (requestSeqRef.current !== seq) return

      if (!res.ok) {
        const errorKind = res.status === 404 ? 'not_found' : res.status === 403 ? 'forbidden' : 'generic'
        setFetchState({ kind: 'error', errorKind })
        return
      }

      const payload = (await res.json()) as ReleaseQaReportResponse
      if (requestSeqRef.current !== seq) return
      setFetchState({ kind: 'loaded', report: payload.report ?? null })
    } catch {
      if (requestSeqRef.current !== seq) return
      setFetchState({ kind: 'error', errorKind: 'generic' })
    }
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open && target) {
      if (!dialog.open) {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        dialog.showModal()
      }
      void loadReport(target.releaseId)
    } else {
      requestSeqRef.current += 1
      if (dialog.open) {
        dialog.close()
      }
    }
  }, [open, target, loadReport])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const onCancel = (event: Event) => {
      if (!event.defaultPrevented) {
        queueMicrotask(() => {
          if (dialog.open) dialog.close()
        })
      }
    }

    const onClose = () => {
      onOpenChangeRef.current(false)
      const focusTarget = returnFocusRef?.current ?? previousFocusRef.current
      if (focusTarget?.isConnected && document.activeElement !== focusTarget) {
        focusTarget.focus()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
    }

    const onPointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutsidePanel(event)
    }

    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', onCancel)
    dialog.addEventListener('close', onClose)
    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('pointerup', onPointerUp)
    return () => {
      dialog.removeEventListener('cancel', onCancel)
      dialog.removeEventListener('close', onClose)
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('pointerup', onPointerUp)
    }
  }, [returnFocusRef])

  const versionText = target ? String(target.version) : '—'
  const titleText = d.title.replace('{version}', versionText)
  const partitioned = fetchState.kind === 'loaded' ? partitionQaFindings(fetchState.report) : null

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      data-qa-report-drawer=""
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="m-auto w-[min(36rem,calc(100vw-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] sm:my-0 sm:mr-0 sm:ml-auto sm:h-dvh sm:max-h-dvh sm:rounded-r-none max-sm:mb-0 max-sm:mt-auto max-sm:w-full max-sm:rounded-b-none open:flex open:flex-col motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
    >
      <div ref={panelRef} className="flex max-h-[88dvh] min-w-0 flex-1 flex-col sm:h-full sm:max-h-dvh">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={titleId} className="type-h2 text-ink">
                {titleText}
              </h2>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">{d.readOnlyBadge}</span>
            </div>
            <p id={descId} className="type-caption text-ink-muted">
              {d.subtitle}
            </p>
          </div>
          <button
            type="button"
            data-qa-drawer-action="close"
            aria-label={d.closeLabel}
            onClick={() => dialogRef.current?.close()}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {fetchState.kind === 'loading' ? (
            <div data-qa-drawer-state="loading" className="space-y-3">
              <progress aria-label={d.loadingLabel} className="sr-only" />
              <SkeletonLine className="h-6 w-44 max-w-full motion-reduce:animate-none" />
              <SkeletonCard lines={3} label={d.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
              <SkeletonCard lines={3} label={d.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
            </div>
          ) : null}

          {fetchState.kind === 'error' ? (
            <div data-qa-drawer-state="error" className="space-y-3">
              <div
                role="alert"
                data-qa-drawer-error=""
                className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
              >
                <p className="[overflow-wrap:anywhere]">
                  {fetchState.errorKind === 'not_found' ? d.errorNotFound : fetchState.errorKind === 'forbidden' ? d.errorForbidden : d.errorGeneric}
                </p>
                {target ? (
                  <Button type="button" variant="outline" data-qa-drawer-action="retry" className="min-h-11" onClick={() => void loadReport(target.releaseId)}>
                    {d.retryBtn}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {fetchState.kind === 'loaded' && partitioned ? (
            <div data-qa-drawer-state="loaded" className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-qa-report-status={partitioned.status}
                    className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                      partitioned.status === 'PASSED'
                        ? 'bg-ok-soft text-ok'
                        : partitioned.status === 'FAILED'
                          ? 'bg-danger-soft text-danger'
                          : partitioned.status === 'RUNNING'
                            ? 'bg-info-soft text-info'
                            : 'bg-surface-muted text-ink-muted'
                    }`}
                  >
                    {d.statusLabels[partitioned.status]}
                  </span>
                  {partitioned.source ? (
                    <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">
                      {partitioned.source === 'BOUND' ? d.sourceBound : d.sourceLatest}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums text-ink-muted">
                  <span>
                    {d.blockerCountLabel}: <strong className="font-semibold text-ink">{partitioned.blockingCount}</strong>
                  </span>
                  <span>
                    {d.warningCountLabel}: <strong className="font-semibold text-ink">{partitioned.warningCount}</strong>
                  </span>
                </div>
              </div>

              {partitioned.status === 'UNRECORDED' ? (
                <div data-qa-report-unrecorded="" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <p className="type-body-strong text-ink">{d.unrecordedTitle}</p>
                  <p className="type-caption text-ink-muted">{d.unrecordedBody}</p>
                </div>
              ) : null}

              {partitioned.status !== 'UNRECORDED' && partitioned.blockers.length === 0 && partitioned.warnings.length === 0 ? (
                <div data-qa-report-empty-passed="" className="space-y-1 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
                  <p className="type-body-strong text-ok">{d.passedEmptyTitle}</p>
                  <p className="type-caption text-ink">{d.passedEmptyBody}</p>
                </div>
              ) : null}

              {partitioned.blockers.length > 0 ? (
                <section data-qa-findings-group="BLOCKER" aria-labelledby={blockersHeadingId} className="min-w-0 space-y-2.5">
                  <h3 id={blockersHeadingId} className="type-h3 text-danger">
                    {d.blockersHeading}
                  </h3>
                  <QaFindingsList
                    items={partitioned.blockers}
                    severityLabel={d.severityBlocker}
                    localeAllLabel={d.localeAll}
                    pointerSiteWideLabel={d.pointerSiteWide}
                    tone="danger"
                  />
                </section>
              ) : null}

              {partitioned.warnings.length > 0 ? (
                <section data-qa-findings-group="WARNING" aria-labelledby={warningsHeadingId} className="min-w-0 space-y-2.5">
                  <h3 id={warningsHeadingId} className="type-h3 text-warn">
                    {d.warningsHeading}
                  </h3>
                  <QaFindingsList
                    items={partitioned.warnings}
                    severityLabel={d.severityWarning}
                    localeAllLabel={d.localeAll}
                    pointerSiteWideLabel={d.pointerSiteWide}
                    tone="warn"
                  />
                </section>
              ) : null}

              {partitioned.hasMore ? <p className="type-caption text-ink-muted">{d.truncatedNotice}</p> : null}
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-end border-t border-line bg-canvas px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
          <Button
            type="button"
            variant="outline"
            data-qa-drawer-action="footer-close"
            className="min-h-11 w-full sm:w-auto"
            onClick={() => dialogRef.current?.close()}
          >
            {d.closeBtn}
          </Button>
        </div>
      </div>
    </dialog>
  )
}

function QaFindingsList({
  items,
  severityLabel,
  localeAllLabel,
  pointerSiteWideLabel,
  tone,
}: {
  readonly items: readonly ReleaseQaFindingView[]
  readonly severityLabel: string
  readonly localeAllLabel: string
  readonly pointerSiteWideLabel: string
  readonly tone: 'danger' | 'warn'
}) {
  const cardTone = tone === 'danger' ? 'border-danger/30 bg-danger-soft' : 'border-warn/30 bg-warn-soft'
  const pillTone = tone === 'danger' ? 'bg-surface text-danger border border-danger/30' : 'bg-surface text-warn border border-warn/30'

  return (
    <ul className="space-y-2.5">
      {items.map((item) => (
        <li
          key={item.id}
          data-qa-finding-item=""
          data-qa-finding-severity={item.severity}
          className={`min-w-0 space-y-1.5 rounded-[var(--radius-control)] border p-3.5 ${cardTone}`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 type-caption font-medium ${pillTone}`}>{severityLabel}</span>
            <code data-qa-finding-code="" className="font-mono text-xs font-semibold text-ink [overflow-wrap:anywhere]">
              {item.code}
            </code>
          </div>
          <p data-qa-finding-location="" className="font-mono type-caption text-ink-muted [overflow-wrap:anywhere]">
            <span>{item.locale ?? localeAllLabel}</span>
            <span> · </span>
            <span>{item.pointer ?? pointerSiteWideLabel}</span>
          </p>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{item.message}</p>
        </li>
      ))}
    </ul>
  )
}
