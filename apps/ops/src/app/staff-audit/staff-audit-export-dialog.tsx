'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import {
  createStaffActionIdempotencyKey,
  formatActionTypeLabel,
  type StaffAuditFilterState,
  type StaffAuditMessages,
  validateStaffActionReason,
} from './staff-audit-model'

export interface StaffAuditExportDialogProps {
  readonly id?: string
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly copy: StaffAuditMessages
  readonly activeFilters: StaffAuditFilterState
  readonly submitting?: boolean
  readonly serverErrorCode?: 'reason_required' | 'reason_too_long' | 'forbidden' | 'export_failed' | null
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onSubmitExport: (payload: { readonly reason: string; readonly idempotencyKey: string }) => Promise<void> | void
}

/**
 * 遵循现代 Web 指南（MWG: dialog / forms）的原生模态 <dialog> 审计 CSV 导出确认框：
 * - 通过 showModal() / close() 管理顶层模态、背景惰性化与 Escape 关闭；
 * - 依赖原生 <dialog> 模态语义，搭配 aria-labelledby，不添加冗余对话框属性；
 * - 每次弹窗打开生成幂等键并带提交态防连点锁，强制校验 4..2000 字导出原因。
 */
export function StaffAuditExportDialog({
  id,
  open,
  onOpenChange,
  copy,
  activeFilters,
  submitting = false,
  serverErrorCode = null,
  viewportMode = 'auto',
  onSubmitExport,
}: StaffAuditExportDialogProps) {
  const generatedId = useId()
  const dialogId = id || `staff-audit-export-dialog-${generatedId}`
  const titleId = `${dialogId}-title`
  const descId = `${dialogId}-desc`
  const reasonInputId = `${dialogId}-reason`
  const reasonHintId = `${dialogId}-reason-hint`
  const reasonErrorId = `${dialogId}-reason-error`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const reasonRef = useRef<HTMLTextAreaElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const submittingLockRef = useRef(false)
  const preventDismissRef = useRef(submitting)
  const onOpenChangeRef = useRef(onOpenChange)

  const [reasonDraft, setReasonDraft] = useState('')
  const [localErrorCode, setLocalErrorCode] = useState<'reason_required' | 'reason_too_long' | null>(null)
  const [idempotencyKey, setIdempotencyKey] = useState(() => createStaffActionIdempotencyKey('audit-export'))

  preventDismissRef.current = submitting
  onOpenChangeRef.current = onOpenChange

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', submitting ? 'none' : 'any')
  }, [submitting])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        setReasonDraft('')
        setLocalErrorCode(null)
        setIdempotencyKey(createStaffActionIdempotencyKey('audit-export'))
        submittingLockRef.current = false
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        }
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleCancel = (event: Event) => {
      if (preventDismissRef.current) {
        event.preventDefault()
      }
    }

    const handleClose = () => {
      dialog.returnValue = ''
      submittingLockRef.current = false
      onOpenChangeRef.current(false)
      const prev = previousFocusRef.current
      if (prev?.isConnected && document.activeElement !== prev) {
        prev.focus()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      return rect.width > 0 && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    }

    const handlePointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = !preventDismissRef.current && isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && !preventDismissRef.current && isOutsidePanel(event)) {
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

  const activeErrorCode = localErrorCode ?? serverErrorCode
  const activeErrorMessage = activeErrorCode ? copy.errors[activeErrorCode] : null

  const filterTokens: string[] = []
  if (activeFilters.operatorQuery) filterTokens.push(`${copy.filters.operatorLabel}: ${activeFilters.operatorQuery}`)
  if (activeFilters.tenantId) filterTokens.push(`${copy.filters.tenantLabel}: ${activeFilters.tenantId}`)
  if (activeFilters.actionType && activeFilters.actionType !== 'ALL') {
    filterTokens.push(`${copy.filters.actionTypeLabel}: ${formatActionTypeLabel(activeFilters.actionType, copy)}`)
  }
  if (activeFilters.startTime) filterTokens.push(`${copy.filters.startTimeLabel}: ${activeFilters.startTime}`)
  if (activeFilters.endTime) filterTokens.push(`${copy.filters.endTimeLabel}: ${activeFilters.endTime}`)
  if (activeFilters.requestId) filterTokens.push(`${copy.filters.requestIdLabel}: ${activeFilters.requestId}`)

  async function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || submittingLockRef.current) return

    const validation = validateStaffActionReason(reasonDraft)
    if (!validation.ok) {
      setLocalErrorCode(validation.code)
      reasonRef.current?.focus()
      return
    }

    setLocalErrorCode(null)
    submittingLockRef.current = true
    try {
      await onSubmitExport({
        reason: validation.reason,
        idempotencyKey,
      })
    } finally {
      submittingLockRef.current = false
    }
  }

  const layoutClass =
    viewportMode === 'mobile'
      ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
      : viewportMode === 'desktop'
        ? 'm-auto w-[min(34rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
        : 'm-auto w-[min(34rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]'

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      data-overlay-mode={viewportMode}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className={`ops-modal max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain ${layoutClass}`}
    >
      <div ref={panelRef} className="flex max-h-[85dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.exportDialog.title}
            </h2>
            <p id={descId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.exportDialog.description}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            aria-label={copy.exportDialog.closeButton}
            onClick={() => {
              if (!submitting) dialogRef.current?.close()
            }}
            className="ui-interactive ui-press-outline inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
          >
            {copy.exportDialog.closeButton}
          </button>
        </div>

        <form data-audit-export-form="" noValidate onSubmit={handleFormSubmit} className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 py-2.5">
            <p className="text-xs font-medium text-ink">{copy.exportDialog.scopeLabel}</p>
            <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
              {filterTokens.length > 0 ? filterTokens.join(' · ') : copy.exportDialog.allScopeSummary}
            </p>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={reasonInputId} className="block text-xs font-medium text-ink">
              {copy.exportDialog.reasonLabel}
            </label>
            <textarea
              id={reasonInputId}
              ref={reasonRef}
              name="exportReason"
              data-audit-export-reason=""
              rows={3}
              required
              minLength={4}
              maxLength={2000}
              disabled={submitting}
              value={reasonDraft}
              placeholder={copy.exportDialog.reasonPlaceholder}
              aria-invalid={activeErrorMessage ? 'true' : 'false'}
              aria-describedby={activeErrorMessage ? `${reasonHintId} ${reasonErrorId}` : reasonHintId}
              onChange={(e) => {
                setReasonDraft(e.target.value)
                // The server binds a key to its reason, so an edited reason is a new request
                setIdempotencyKey(createStaffActionIdempotencyKey('audit-export'))
                if (localErrorCode && e.target.value.trim().length >= 4 && e.target.value.trim().length <= 2000) {
                  setLocalErrorCode(null)
                }
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink disabled:opacity-60"
            />
            <p id={reasonHintId} className="text-xs text-ink-muted [overflow-wrap:anywhere]">
              {copy.exportDialog.reasonHint}
            </p>
            {activeErrorMessage ? (
              <p id={reasonErrorId} data-audit-export-error="" role="alert" className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                {activeErrorMessage}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                if (!submitting) dialogRef.current?.close()
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
            >
              {copy.exportDialog.cancelButton}
            </button>
            <button
              type="submit"
              data-audit-export-submit=""
              disabled={submitting}
              aria-busy={submitting}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-55"
            >
              {submitting ? copy.exportDialog.submittingButton : copy.exportDialog.submitButton}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  )
}
