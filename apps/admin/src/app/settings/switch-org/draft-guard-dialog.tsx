'use client'

import { type RefObject, useEffect, useId, useRef } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { OrgSwitchMessages, WorkspaceOrgRecord } from './org-switch-model'

export interface DraftGuardDialogProps {
  readonly open: boolean
  readonly currentWorkspaceName: string
  readonly targetWorkspace: WorkspaceOrgRecord | null
  readonly unsavedDraftLabel: string | null
  readonly submitting: boolean
  readonly copy: OrgSwitchMessages['draftDialog']
  readonly returnFocusRef?: RefObject<HTMLElement | null>
  readonly onCancel: () => void
  readonly onConfirmDiscardAndSwitch: () => void
}

/**
 * 切换工作区前的未保存草稿二次确认原生 <dialog>（遵循 MWG dialog / form-factor-adaptation）：
 * - 通过 showModal() 进入浏览器顶层，使用 aria-labelledby 关联标题，不附加冗余 role 或 aria-modal；
 * - 1440 居中模态卡片，390 移动端底部安全区全宽弹层（w-full，零横向溢出）；
 * - 支持 Escape 与取消按钮安全关闭并将焦点精准归还触发按钮，异步换签中防误关。
 */
export function DraftGuardDialog({
  open,
  currentWorkspaceName,
  targetWorkspace,
  unsavedDraftLabel,
  submitting,
  copy,
  returnFocusRef,
  onCancel,
  onConfirmDiscardAndSwitch,
}: DraftGuardDialogProps) {
  const uid = useId()
  const titleId = `switch-org-draft-title-${uid}`
  const descriptionId = `switch-org-draft-desc-${uid}`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const submittingRef = useRef(submitting)
  const onCancelRef = useRef(onCancel)

  submittingRef.current = submitting
  onCancelRef.current = onCancel

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        dialog.showModal()
        cancelBtnRef.current?.focus()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancelEvent = (event: Event) => {
      if (submittingRef.current) {
        event.preventDefault()
      }
    }

    const handleCloseEvent = () => {
      onCancelRef.current()
      const target = returnFocusRef?.current ?? previousFocusRef.current
      if (target?.isConnected && document.activeElement !== target) {
        target.focus()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !submittingRef.current && isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !submittingRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('cancel', handleCancelEvent)
    dialog.addEventListener('close', handleCloseEvent)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('cancel', handleCancelEvent)
      dialog.removeEventListener('close', handleCloseEvent)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [returnFocusRef])

  const targetDisplay = targetWorkspace ? `${targetWorkspace.name} (${targetWorkspace.orgCode})` : ''
  const draftDisplay = unsavedDraftLabel?.trim() ? unsavedDraftLabel : copy.defaultDraftSummary

  return (
    <dialog
      ref={dialogRef}
      data-slot="unsaved-draft-switch-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="m-auto w-full max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] [overscroll-behavior:contain] max-sm:mb-0 max-sm:mt-auto max-sm:max-w-none max-sm:rounded-b-none open:flex open:flex-col motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [text-wrap:balance] [overflow-wrap:anywhere]">
              {copy.title}
            </h2>
            <p id={descriptionId} className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">
              {copy.description}
            </p>
          </div>
          <button
            type="button"
            data-action="close-switch-dialog"
            disabled={submitting}
            onClick={() => {
              if (!submitting) dialogRef.current?.close()
            }}
            aria-label={copy.closeAriaLabel}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <dl className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2">
              <dt className="text-xs text-ink-muted">{copy.currentWorkspaceLabel}</dt>
              <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{currentWorkspaceName}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
              <dt className="text-xs text-ink-muted">{copy.targetWorkspaceLabel}</dt>
              <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{targetDisplay}</dd>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2">
              <dt className="text-xs text-ink-muted">{copy.draftSummaryLabel}</dt>
              <dd className="min-w-0 font-mono text-xs text-warn [overflow-wrap:anywhere]">{draftDisplay}</dd>
            </div>
          </dl>

          <ul className="space-y-1.5 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/50 p-3.5 text-sm leading-5 text-ink">
            <li className="[overflow-wrap:anywhere]">• {copy.consequence1}</li>
            <li className="[overflow-wrap:anywhere]">• {copy.consequence2}</li>
          </ul>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:flex-row sm:items-center sm:justify-end sm:pb-4">
          <Button
            ref={cancelBtnRef}
            type="button"
            variant="outline"
            data-action="cancel-switch-dialog"
            disabled={submitting}
            onClick={() => {
              if (!submitting) dialogRef.current?.close()
            }}
            className="min-h-11"
          >
            {copy.cancelButton}
          </Button>
          <Button
            type="button"
            variant="danger"
            data-action="confirm-discard-and-switch"
            disabled={submitting}
            aria-busy={submitting ? 'true' : undefined}
            onClick={onConfirmDiscardAndSwitch}
            className="min-h-11"
          >
            {submitting ? copy.confirmingButton : copy.confirmButton}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
