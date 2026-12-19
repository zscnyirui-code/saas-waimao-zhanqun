'use client'

import { useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type zhMessages from './messages.zh-CN.json'
import { formatCopyTemplate, type TemplateSuiteSpec } from './template-center-model'

export interface TemplateSwitchDialogProps {
  readonly open: boolean
  readonly targetSuite: TemplateSuiteSpec | null
  readonly copy: typeof zhMessages
  readonly busy: boolean
  readonly errorMessage: string | null
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

/**
 * 原生 <dialog> 换用站点模板二次确认框（遵循现代 Web 指南 dialog / accessibility）：
 * - 统一使用 showModal() 打开顶层模态框，仅绑定 aria-labelledby 与 aria-describedby，不叠加冗余 role 或 aria-modal；
 * - 明确警告换用模板将重排页面草稿区块但不会直接对外发布；
 * - 500 失败时保持打开并保留所选目标模板，支持直接点击确认按钮重试。
 */
export function TemplateSwitchDialog({ open, targetSuite, copy, busy, errorMessage, onCancel, onConfirm }: TemplateSwitchDialogProps) {
  const uid = useId()
  const titleId = `tpl-switch-title-${uid}`
  const descId = `tpl-switch-desc-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const pressedOutsideRef = useRef(false)
  const busyRef = useRef(busy)
  const openRef = useRef(open)
  const onCancelRef = useRef(onCancel)

  busyRef.current = busy
  openRef.current = open
  onCancelRef.current = onCancel

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'any')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && targetSuite) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open, targetSuite])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (busyRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      dialog.returnValue = ''
      if (openRef.current) {
        onCancelRef.current()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !busyRef.current && isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !busyRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const suiteMeta = targetSuite ? copy.suites[targetSuite.suiteId as keyof typeof copy.suites] : null
  const suiteName = suiteMeta?.name ?? targetSuite?.suiteId ?? ''
  const industryLabel = targetSuite ? copy.industries[targetSuite.industry] : ''
  const toneLabel = targetSuite ? copy.filters.tones[targetSuite.tone] : ''

  const descriptionText = targetSuite
    ? formatCopyTemplate(copy.dialog.description, {
        suiteName,
        industry: industryLabel,
        tone: toneLabel,
      })
    : ''

  return (
    <dialog
      ref={dialogRef}
      data-dialog-kind="template-switch-confirm"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="m-auto w-full max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none"
    >
      <div ref={panelRef} className="min-w-0 space-y-5 p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink">
              {copy.dialog.title}
            </h2>
            <p id={descId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {descriptionText}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            aria-label={copy.dialog.closeAriaLabel}
            onClick={onCancel}
            className="min-h-11 min-w-11 shrink-0 px-2.5"
          >
            <Icon name="x" size={18} />
          </Button>
        </div>

        <div data-switch-warning="true" className="flex items-start gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <span aria-hidden="true" className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface text-warn">
            <Icon name="alertTriangle" size={16} />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-semibold text-warn">{copy.dialog.warningTitle}</p>
            <p className="text-sm leading-relaxed text-ink">{copy.dialog.warningBody}</p>
          </div>
        </div>

        {targetSuite ? (
          <dl className="grid min-w-0 grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm">
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs font-medium text-ink-muted">{copy.dialog.targetLabel}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">
                {suiteName} · {industryLabel} · {toneLabel}
              </dd>
            </div>
            <div className="min-w-0 space-y-0.5">
              <dt className="text-xs font-medium text-ink-muted">{copy.dialog.pagesScopeLabel}</dt>
              <dd className="text-xs leading-relaxed text-ink-muted">{copy.dialog.pagesScopeValue}</dd>
            </div>
          </dl>
        ) : null}

        {errorMessage ? (
          <div
            role="alert"
            data-switch-error="true"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger"
          >
            {errorMessage}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
          <Button type="button" variant="outline" data-dialog-action="cancel-switch" disabled={busy} onClick={onCancel} className="ui-press-outline min-h-11">
            {copy.dialog.cancel}
          </Button>
          <Button type="button" variant="default" data-dialog-action="confirm-switch" disabled={busy} onClick={onConfirm} className="ui-press-primary min-h-11">
            {busy ? copy.dialog.saving : copy.dialog.confirm}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
