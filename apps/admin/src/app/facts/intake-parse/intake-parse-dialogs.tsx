'use client'

import { useEffect, useId, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { shownFactValue } from '@/lib/fact-value-text'
import { type IntakeCandidateFact, type SoleEvidenceImpactReport, scrubUuidText } from './intake-parse-model'
import type zhCN from './messages.zh-CN.json'

type IntakeMessages = typeof zhCN

export interface DowngradeUnverifiedDialogProps {
  readonly open: boolean
  readonly targetFact: IntakeCandidateFact | null
  readonly impact: SoleEvidenceImpactReport | null
  readonly submitting: boolean
  readonly copy: IntakeMessages
  readonly locale?: string
  readonly onClose: () => void
  readonly onConfirmDowngrade: () => void
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function DowngradeUnverifiedDialog({
  open,
  targetFact,
  impact,
  submitting,
  copy,
  locale = 'zh-CN',
  onClose,
  onConfirmDowngrade,
}: DowngradeUnverifiedDialogProps) {
  const titleId = useId()
  const descId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const pressedOutsideRef = useRef(false)
  const openPropRef = useRef(open)
  const onCloseRef = useRef(onClose)

  openPropRef.current = open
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
      if (!wasOpenRef.current) {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      }
      wasOpenRef.current = true
      if (!dialog.hasAttribute('open')) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      if (!dialog.contains(document.activeElement)) {
        const safeBtn = dialog.querySelector<HTMLElement>('[data-dialog-cancel="downgrade"]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
        safeBtn?.focus()
      }
    } else {
      if (dialog.hasAttribute('open')) {
        if (typeof dialog.close === 'function') {
          dialog.close()
        } else {
          dialog.removeAttribute('open')
        }
      }
      if (wasOpenRef.current) {
        wasOpenRef.current = false
        const opener = openerRef.current
        openerRef.current = null
        if (opener && document.contains(opener) && document.activeElement !== opener) {
          opener.focus()
        }
      }
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleNativeClose = () => {
      dialog.returnValue = ''
      if (openPropRef.current) {
        onCloseRef.current()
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
      if (pressedOutsideRef.current && isOutsidePanel(event)) {
        if (typeof dialog.close === 'function') dialog.close()
        else dialog.removeAttribute('open')
        onCloseRef.current()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('close', handleNativeClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('close', handleNativeClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const pageCount = impact?.pages.length ?? 0
  const quoteCount = impact?.quotes.length ?? 0
  const impactLine = copy.downgradeDialog.impactSummary.replace('{pageCount}', String(pageCount)).replace('{quoteCount}', String(quoteCount))

  return (
    <dialog
      ref={dialogRef}
      data-downgrade-dialog=""
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          onClose()
        }
      }}
      className="m-auto w-[min(calc(100%-2rem),32rem)] max-w-full rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim"
    >
      <div ref={panelRef} className="space-y-4 p-5">
        <header className="space-y-1.5 border-b border-line pb-3">
          <h3 id={titleId} className="type-h2 text-ink">
            {copy.downgradeDialog.title}
          </h3>
          <p id={descId} className="type-body text-ink-muted">
            {copy.downgradeDialog.description}
          </p>
        </header>

        {open && targetFact ? (
          <div className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5 text-sm">
            <div className="space-y-0.5">
              <p className="type-caption text-ink-muted">{copy.downgradeDialog.factLabel}</p>
              <p className="font-medium text-ink [overflow-wrap:anywhere]">
                <span className="font-mono text-xs text-brand">{scrubUuidText(targetFact.attributeKey)}</span>
                {' · '}
                {shownFactValue(scrubUuidText(targetFact.valueDisplay), locale)}
              </p>
            </div>
            <p className="border-t border-line pt-2 text-xs text-warn">{impactLine}</p>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line pt-3.5">
          <Button type="button" variant="outline" data-dialog-cancel="downgrade" disabled={submitting} onClick={onClose} className="min-h-11">
            {copy.downgradeDialog.cancel}
          </Button>
          <Button
            type="button"
            variant="default"
            data-dialog-confirm="downgrade"
            disabled={submitting}
            onClick={onConfirmDowngrade}
            className="ui-press-primary min-h-11"
          >
            {submitting ? copy.downgradeDialog.submitting : copy.downgradeDialog.confirm}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
