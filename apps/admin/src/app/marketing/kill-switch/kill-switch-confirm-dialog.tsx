'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { killSwitchCopy } from './kill-switch-copy'
import type { KillSwitchScope, PauseImpactPreview } from './kill-switch-model'

function useModalDialogLifecycle(options: { readonly open: boolean; readonly submitting: boolean; readonly onClose: () => void }) {
  const { open, submitting, onClose } = options
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const pressedOutsideRef = useRef(false)
  const openPropRef = useRef(open)
  const submittingRef = useRef(submitting)
  const onCloseRef = useRef(onClose)

  openPropRef.current = open
  submittingRef.current = submitting
  onCloseRef.current = onClose

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', 'any')
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close()
      } else {
        dialog.removeAttribute('open')
      }
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleClose = () => {
      dialog.returnValue = ''
      if (openPropRef.current && !submittingRef.current) {
        onCloseRef.current()
      }
    }

    const handleCancel = (event: Event) => {
      if (submittingRef.current) {
        event.preventDefault()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (!submittingRef.current && pressedOutsideRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const requestClose = () => {
    if (submittingRef.current) return
    const dialog = dialogRef.current
    if (dialog?.open && typeof dialog.close === 'function') {
      dialog.close()
    }
    onCloseRef.current()
  }

  return { dialogRef, panelRef, requestClose }
}

function resolveDialogClasses(viewportMode: 'auto' | 'desktop' | 'mobile') {
  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'
  return cn(
    'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
    isForcedMobile
      ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
      : isForcedDesktop
        ? 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
        : 'm-auto w-[min(36rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
  )
}

export interface KillSwitchPauseConfirmDialogProps {
  /** Server-backed page: name and count only what the switch stops. */
  readonly live?: boolean
  readonly open: boolean
  readonly locale: EnabledAdminLocale
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly impact: PauseImpactPreview
  readonly submitting: boolean
  readonly onClose: () => void
  readonly onConfirmPause: () => void
}

export function KillSwitchPauseConfirmDialog({
  open,
  locale,
  viewportMode = 'auto',
  live = false,
  impact,
  submitting,
  onClose,
  onConfirmPause,
}: KillSwitchPauseConfirmDialogProps) {
  const copy = killSwitchCopy(locale, live)
  const uid = useId()
  const titleId = `ks-pause-dialog-title-${uid}`
  const descId = `ks-pause-dialog-desc-${uid}`
  const { dialogRef, panelRef, requestClose } = useModalDialogLifecycle({
    open,
    submitting,
    onClose,
  })

  const scopeCopy = copy.scopeSection.options[impact.scope]
  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  return (
    <dialog ref={dialogRef} data-dialog-kind="pause-confirm" aria-labelledby={titleId} aria-describedby={descId} className={resolveDialogClasses(viewportMode)}>
      <div ref={panelRef} className="flex max-h-[88dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.pauseDialog.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {copy.pauseDialog.description}
            </p>
          </div>
          <button
            type="button"
            aria-label={copy.pauseDialog.closeAriaLabel}
            disabled={submitting}
            onClick={requestClose}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-3">
            <p className="text-xs font-medium text-warn">{copy.pauseDialog.selectedScopeLabel}</p>
            <p className="mt-0.5 text-sm font-semibold text-ink [overflow-wrap:anywhere]">{scopeCopy.title}</p>
            <p className="mt-1 text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{scopeCopy.keptSummary}</p>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wide text-ink-muted uppercase">{copy.pauseDialog.metricsHeading}</h3>
            <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div data-dialog-metric="social" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
                <dt className="text-xs text-ink-muted">{copy.pauseDialog.socialCountLabel}</dt>
                <dd className="mt-1 text-lg font-semibold text-ink">
                  {impact.affectedSocialCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
                </dd>
              </div>
              {live ? null : (
                <div data-dialog-metric="follow-up" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
                  <dt className="text-xs text-ink-muted">{copy.pauseDialog.followUpCountLabel}</dt>
                  <dd className="mt-1 text-lg font-semibold text-ink">
                    {impact.affectedFollowUpCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
                  </dd>
                </div>
              )}
              {live ? null : (
                <div data-dialog-metric="weekly-report" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
                  <dt className="text-xs text-ink-muted">{copy.pauseDialog.weeklyReportCountLabel}</dt>
                  <dd className="mt-1 text-lg font-semibold text-ink">
                    {impact.affectedWeeklyReportCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
                  </dd>
                </div>
              )}
              <div data-dialog-metric="total" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5">
                <dt className="text-xs font-medium text-danger">{copy.pauseDialog.totalCountLabel}</dt>
                <dd className="mt-1 text-lg font-semibold text-danger">
                  {impact.totalAffectedCount} <span className="text-xs font-normal text-danger">{copy.previewSection.metrics.unit}</span>
                </dd>
              </div>
            </dl>
          </div>

          <p className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs leading-relaxed text-ok">
            {copy.pauseDialog.safetyReminder}
          </p>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button type="button" variant="outline" data-action="cancel-pause" disabled={submitting} onClick={requestClose} className="ui-press-outline min-h-11">
            {copy.pauseDialog.cancelBtn}
          </Button>
          <Button
            type="button"
            variant="danger"
            data-action="confirm-pause"
            disabled={submitting}
            aria-busy={submitting ? 'true' : undefined}
            onClick={onConfirmPause}
            className="min-h-11"
          >
            {submitting ? copy.pauseDialog.submittingBtn : copy.pauseDialog.confirmBtn}
          </Button>
        </div>
      </div>
    </dialog>
  )
}

export interface KillSwitchResumeConfirmDialogProps {
  /** Server-backed page: name and count only what the switch stops. */
  readonly live?: boolean
  readonly open: boolean
  readonly locale: EnabledAdminLocale
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly activeScope: KillSwitchScope
  readonly resumableCount: number
  readonly withdrawnCount: number
  readonly submitting: boolean
  readonly onClose: () => void
  readonly onConfirmResume: () => void
}

export function KillSwitchResumeConfirmDialog({
  open,
  locale,
  viewportMode = 'auto',
  live = false,
  activeScope,
  resumableCount,
  withdrawnCount,
  submitting,
  onClose,
  onConfirmResume,
}: KillSwitchResumeConfirmDialogProps) {
  const copy = killSwitchCopy(locale, live)
  const uid = useId()
  const titleId = `ks-resume-dialog-title-${uid}`
  const descId = `ks-resume-dialog-desc-${uid}`
  const { dialogRef, panelRef, requestClose } = useModalDialogLifecycle({
    open,
    submitting,
    onClose,
  })

  const scopeCopy = copy.scopeSection.options[activeScope]
  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="resume-confirm"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={resolveDialogClasses(viewportMode)}
    >
      <div ref={panelRef} className="flex max-h-[88dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.resumeDialog.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {copy.resumeDialog.description}
            </p>
          </div>
          <button
            type="button"
            aria-label={copy.resumeDialog.closeAriaLabel}
            disabled={submitting}
            onClick={requestClose}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3">
            <p className="text-xs text-ink-muted">{copy.resumeDialog.currentScopeLabel}</p>
            <p className="mt-0.5 text-sm font-semibold text-ink [overflow-wrap:anywhere]">{scopeCopy.title}</p>
          </div>

          <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div data-resume-metric="resumable" className="rounded-[var(--radius-control)] border border-brand/30 bg-brand-soft px-3.5 py-2.5">
              <dt className="text-xs font-medium text-brand">{copy.resumeDialog.resumableCountLabel}</dt>
              <dd className="mt-1 text-lg font-semibold text-ink">
                {resumableCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
              </dd>
            </div>
            <div data-resume-metric="withdrawn" className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
              <dt className="text-xs text-ink-muted">{copy.resumeDialog.withdrawnCountLabel}</dt>
              <dd className="mt-1 text-lg font-semibold text-ink">
                {withdrawnCount} <span className="text-xs font-normal text-ink-muted">{copy.previewSection.metrics.unit}</span>
              </dd>
            </div>
          </dl>

          <div
            data-resume-withdrawn-guard="true"
            className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-3.5 py-3"
          >
            <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
              <Icon name="alertTriangle" size={16} />
            </span>
            <p className="min-w-0 flex-1 text-xs font-medium leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.resumeDialog.withdrawnNonResendNotice}</p>
          </div>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <Button
            type="button"
            variant="outline"
            data-action="cancel-resume"
            disabled={submitting}
            onClick={requestClose}
            className="ui-press-outline min-h-11"
          >
            {copy.resumeDialog.cancelBtn}
          </Button>
          <Button
            type="button"
            variant="default"
            data-action="confirm-resume"
            disabled={submitting}
            aria-busy={submitting ? 'true' : undefined}
            onClick={onConfirmResume}
            className="ui-press-primary min-h-11"
          >
            {submitting ? copy.resumeDialog.submittingBtn : copy.resumeDialog.confirmBtn}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
