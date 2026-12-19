'use client'

import { useEffect, useId, useRef } from 'react'
import type {
  KybCaseLifecycleStatus,
  KybReviewMessages,
  KybRiskLevel,
  KybSupplementChecklistCode,
  KybVersionConflictState,
  KybVersionDiffRow,
} from './kyb-review-model'

export interface KybVersionCompareDialogProps {
  readonly id?: string
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly copy: KybReviewMessages
  readonly conflict: KybVersionConflictState | null
  readonly onReloadLatest: () => void
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

function formatLocalizedDiffValue(row: KybVersionDiffRow, rawVal: string, copy: KybReviewMessages): string {
  if (row.fieldKey === 'lifecycleStatus') {
    const map = copy.lifecycleStatuses as Record<string, string>
    return map[rawVal as KybCaseLifecycleStatus] ?? rawVal
  }
  if (row.fieldKey === 'riskLevel') {
    const map = copy.riskLevels as Record<string, string>
    return map[rawVal as KybRiskLevel] ?? rawVal
  }
  if (row.fieldKey === 'screeningSummary') {
    return rawVal === 'UNCONNECTED' ? copy.detail.screeningUnconnectedBanner : rawVal
  }
  if (row.fieldKey === 'requestedSupplements') {
    if (!rawVal || rawVal === '—') return copy.conflict.dialog.noneSupplement
    const itemMap = copy.decisions.supplementItems as Record<string, string>
    return rawVal
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((code) => itemMap[code as KybSupplementChecklistCode] ?? code)
      .join(' · ')
  }
  return rawVal
}

/**
 * 遵循现代 Web 指南（MWG: dialog）的原生模态版本对比 <dialog>：
 * - 使用 showModal() / close() 管理顶层模态，依赖浏览器原生语义，不手写冗余对话框角色属性；
 * - 支持 Escape 与遮罩关闭，关闭时重置 returnValue 并将焦点精准归还触发按钮；
 * - 1440 桌面视口渲染语义对比表格，390 移动视口切换为纵向差异卡片实现零横向溢出。
 */
export function KybVersionCompareDialog({
  id = 'kyb-version-compare-dialog',
  open,
  onOpenChange,
  copy,
  conflict,
  onReloadLatest,
  viewportMode = 'auto',
}: KybVersionCompareDialogProps) {
  const generatedId = useId()
  const dialogId = id || `kyb-version-compare-${generatedId}`
  const titleId = `${dialogId}-title`
  const descId = `${dialogId}-desc`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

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
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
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

    const handleClose = () => {
      dialog.returnValue = ''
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
      pressedOutsideRef.current = isOutsidePanel(event)
    }

    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('pointerup', handlePointerUp)
    return () => {
      dialog.removeEventListener('close', handleClose)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('pointerup', handlePointerUp)
    }
  }, [])

  const layoutClass =
    viewportMode === 'mobile'
      ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
      : viewportMode === 'desktop'
        ? 'm-auto w-[min(56rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
        : 'm-auto w-[min(56rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]'

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopContainerClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileContainerClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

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
              {copy.conflict.dialog.title}
            </h2>
            <p id={descId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.conflict.dialog.description}
            </p>
          </div>
          <button
            type="button"
            data-kyb-dialog-action="close"
            aria-label={copy.conflict.dialog.closeLabel}
            onClick={() => dialogRef.current?.close()}
            className="ui-interactive ui-press-outline inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {copy.conflict.dialog.closeLabel}
          </button>
        </div>

        {conflict ? (
          <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {showDesktopTable ? (
              <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
                <table data-kyb-version-diff-table="" className="w-full min-w-full border-collapse text-left text-sm">
                  <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
                    {copy.conflict.dialog.tableCaption}
                  </caption>
                  <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        {copy.conflict.dialog.fieldCol}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {`${copy.conflict.dialog.baseColPrefix}${conflict.expectedVersion}`}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {`${copy.conflict.dialog.latestColPrefix}${conflict.latestVersion}`}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.conflict.dialog.changeStatusCol}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {conflict.diffRows.map((row) => (
                      <tr
                        key={row.fieldKey}
                        data-diff-field={row.fieldKey}
                        data-diff-changed={row.changed ? 'true' : 'false'}
                        className={row.changed ? 'bg-warn-soft' : 'bg-surface'}
                      >
                        <th scope="row" className="px-4 py-3 text-xs font-semibold text-ink">
                          {copy.conflict.dialog.fields[row.fieldKey]}
                        </th>
                        <td className="px-4 py-3 text-xs text-ink-muted [overflow-wrap:anywhere]">{formatLocalizedDiffValue(row, row.baseValue, copy)}</td>
                        <td className="px-4 py-3 text-xs font-medium text-ink [overflow-wrap:anywhere]">
                          {formatLocalizedDiffValue(row, row.latestValue, copy)}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <span
                            className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                              row.changed ? 'border border-warn bg-surface text-warn' : 'bg-surface-muted text-ink-muted'
                            }`}
                          >
                            {row.changed ? copy.conflict.dialog.changedBadge : copy.conflict.dialog.unchangedBadge}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {showMobileCards ? (
              <div data-kyb-version-diff-cards="" className={`${mobileContainerClass} space-y-3`}>
                {conflict.diffRows.map((row) => (
                  <article
                    key={row.fieldKey}
                    data-diff-field={row.fieldKey}
                    data-diff-changed={row.changed ? 'true' : 'false'}
                    className={`min-w-0 space-y-2 rounded-[var(--radius-control)] border p-3 ${
                      row.changed ? 'border-warn bg-warn-soft' : 'border-line bg-surface'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="type-body-strong text-ink">{copy.conflict.dialog.fields[row.fieldKey]}</h3>
                      <span
                        className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                          row.changed ? 'border border-warn bg-surface text-warn' : 'bg-surface-muted text-ink-muted'
                        }`}
                      >
                        {row.changed ? copy.conflict.dialog.changedBadge : copy.conflict.dialog.unchangedBadge}
                      </span>
                    </div>
                    <div className="space-y-1 text-xs">
                      <p className="text-ink-muted [overflow-wrap:anywhere]">
                        <span className="font-medium">{`${copy.conflict.dialog.baseColPrefix}${conflict.expectedVersion}: `}</span>
                        {formatLocalizedDiffValue(row, row.baseValue, copy)}
                      </p>
                      <p className="text-ink [overflow-wrap:anywhere]">
                        <span className="font-medium">{`${copy.conflict.dialog.latestColPrefix}${conflict.latestVersion}: `}</span>
                        {formatLocalizedDiffValue(row, row.latestValue, copy)}
                      </p>
                    </div>
                  </article>
                ))}
              </div>
            ) : null}

            <section
              data-kyb-dialog-local-draft=""
              className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-info bg-info-soft p-4 text-xs text-ink"
            >
              <h3 className="type-body-strong text-info">{copy.conflict.dialog.localDraftTitle}</h3>
              <p className="[overflow-wrap:anywhere]">
                <span className="font-medium">{copy.conflict.dialog.localDraftDecisionLabel}</span>
                {copy.decisions.options[conflict.localDraft.decision]}
              </p>
              <p className="[overflow-wrap:anywhere]">
                <span className="font-medium">{copy.conflict.dialog.localDraftReasonLabel}</span>
                {conflict.localDraft.reason || '—'}
              </p>
              {conflict.localDraft.supplementItems.length > 0 ? (
                <p className="[overflow-wrap:anywhere]">
                  <span className="font-medium">{copy.conflict.dialog.localDraftSupplementsLabel}</span>
                  {conflict.localDraft.supplementItems.map((code) => copy.decisions.supplementItems[code]).join(' · ')}
                </p>
              ) : null}
              {conflict.localDraft.merchantGuidanceNote ? (
                <p className="[overflow-wrap:anywhere]">
                  <span className="font-medium">{copy.conflict.dialog.localDraftGuidanceLabel}</span>
                  {conflict.localDraft.merchantGuidanceNote}
                </p>
              ) : null}
            </section>

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-3">
              <button
                type="button"
                data-kyb-dialog-action="reload-latest"
                onClick={() => {
                  onReloadLatest()
                  dialogRef.current?.close()
                }}
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.conflict.dialog.reloadAndCloseButton}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </dialog>
  )
}
