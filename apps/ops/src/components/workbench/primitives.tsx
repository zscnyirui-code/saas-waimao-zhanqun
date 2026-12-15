'use client'

import { type ReactNode, useEffect, useId, useRef } from 'react'
import type zhCN from '../messages/zh-CN.json'

export type OpsWorkbenchCopy = typeof zhCN.workbench

export type BadgeTone = 'neutral' | 'pending' | 'info' | 'warn' | 'danger' | 'ok'

const BADGE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'border-line bg-surface-muted text-ink-muted',
  pending: 'border-line bg-surface-muted text-ink-muted',
  info: 'border-info/20 bg-info-soft text-info',
  warn: 'border-warn/25 bg-warn-soft text-warn',
  danger: 'border-danger/25 bg-danger-soft text-danger',
  ok: 'border-ok/25 bg-ok-soft text-ok',
}

export function StatusBadge({ tone = 'pending', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${BADGE_CLASSES[tone]}`}>{children}</span>
  )
}

export function KpiCard({ label, value, badge, hint }: { label: string; value: string; badge: string; hint: string }) {
  return (
    <article data-ops-kpi-card="" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-xs font-medium text-ink-muted">{label}</h3>
        <StatusBadge tone="pending">{badge}</StatusBadge>
      </div>
      <p className="type-metric mt-2 text-ink">{value}</p>
      <p className="mt-1.5 text-xs text-ink-muted">{hint}</p>
    </article>
  )
}

export function PolicyNotice({ tone = 'info', children }: { tone?: 'info' | 'warn'; children: ReactNode }) {
  const styles = tone === 'warn' ? 'border-warn/25 bg-warn-soft text-ink' : 'border-info/20 bg-info-soft text-ink'
  return <div className={`rounded-[var(--radius-card)] border px-4 py-3 text-sm leading-6 ${styles}`}>{children}</div>
}

export interface OpsTableRow {
  id: string
  cells: readonly ReactNode[]
}

export function ResponsiveTable({
  caption,
  columns,
  emptyMessage,
  rows,
}: {
  caption: string
  columns: readonly string[]
  emptyMessage: string
  rows?: readonly OpsTableRow[]
}) {
  const captionId = useId()
  const hasRows = Boolean(rows && rows.length > 0)

  return (
    <section
      aria-labelledby={captionId}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table requires keyboard-scrollable region wrapper
      tabIndex={0}
      className="w-full max-w-full overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
    >
      <table className="w-full min-w-[560px] border-collapse text-left text-sm">
        <caption id={captionId} className="border-b border-line bg-surface px-4 py-3 text-left text-xs font-medium text-ink-muted">
          {caption}
        </caption>
        <thead className="bg-surface-muted/70 text-xs font-medium text-ink-muted">
          <tr>
            {columns.map((col) => (
              <th key={col} scope="col" className="border-b border-line px-4 py-2.5 font-medium whitespace-nowrap">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {hasRows && rows ? (
            rows.map((row) => (
              <tr key={row.id} className="border-b border-line last:border-b-0">
                {columns.map((col, cellIdx) => (
                  <td key={`${row.id}-${col}`} className="px-4 py-3 align-top text-sm text-ink">
                    {row.cells[cellIdx]}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={columns.length} className="px-4 py-8 text-center text-sm text-ink-muted">
                {emptyMessage}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  )
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusFirstDialogControl(dialog: HTMLDialogElement): void {
  if (dialog.contains(document.activeElement)) return
  const preferred = dialog.querySelector<HTMLElement>('[data-safe-cancel], [autofocus]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
  preferred?.focus()
}

function isPointerOutsideDialog(event: { clientX: number; clientY: number }, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return false
  return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
}

/**
 * 原生 <dialog> 侧滑抽屉（mwg: dialog / light-dismiss-a-dialog）：
 * - 不写冗余 role="dialog" 或 aria-modal，交由浏览器原生模态 top-layer、inert 背景与 Esc 关闭；
 * - 使用 dialogRef.showModal()，在不支持原生焦点迁移/回焦的轻量 DOM 环境中平滑降级为自动进焦与回焦触发元素；
 * - 只读抽屉可开启 lightDismiss，按指针起止均在抽屉边界外判定轻触遮罩关闭，避免拖选误关。
 */
export function OpsDrawerDialog({
  open,
  onClose,
  drawerId,
  title,
  subtitle,
  closeLabel,
  lightDismiss = false,
  children,
}: {
  open: boolean
  onClose: () => void
  drawerId: string
  title: string
  subtitle: string
  closeLabel: string
  lightDismiss?: boolean
  children: ReactNode
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const pressedOutsideRef = useRef(false)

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
      focusFirstDialogControl(dialog)
    } else {
      pressedOutsideRef.current = false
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

  return (
    <dialog
      ref={dialogRef}
      data-ops-drawer={drawerId}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onPointerDown={(event) => {
        if (!lightDismiss || !open || !dialogRef.current) return
        pressedOutsideRef.current = isPointerOutsideDialog(event, dialogRef.current)
      }}
      onPointerUp={(event) => {
        if (!lightDismiss || !open || !dialogRef.current) return
        const shouldClose = pressedOutsideRef.current && isPointerOutsideDialog(event, dialogRef.current)
        pressedOutsideRef.current = false
        if (shouldClose) onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          onClose()
        }
      }}
      className="ops-drawer fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-md border-l border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold text-ink">
            {title}
          </h2>
          <p className="mt-1 text-xs text-ink-muted">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ui-interactive ui-press-outline inline-flex min-h-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {closeLabel}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
    </dialog>
  )
}

/**
 * 原生 <dialog> 居中确认浮层（mwg: dialog）：
 * - 不写冗余 role="dialog" 或 aria-modal，使用浏览器原生模态语义、inert 与 top-layer；
 * - 支持 Esc 关闭；在不支持原生 showModal() 焦点迁移/回焦的轻量 DOM 环境中平滑降级为优先聚焦安全取消按钮并在关闭后回焦触发元素。
 */
export function OpsModalDialog({
  open,
  onClose,
  modalId,
  title,
  subtitle,
  closeLabel,
  children,
}: {
  open: boolean
  onClose: () => void
  modalId: string
  title: string
  subtitle: string
  closeLabel: string
  children: ReactNode
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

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
      focusFirstDialogControl(dialog)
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

  return (
    <dialog
      ref={dialogRef}
      data-ops-modal={modalId}
      aria-labelledby={titleId}
      onClose={onClose}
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
      className="ops-modal fixed inset-0 m-auto max-h-[85dvh] w-[calc(100vw-2rem)] max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold text-ink">
            {title}
          </h2>
          <p className="mt-1 text-xs text-ink-muted">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ui-interactive ui-press-outline inline-flex min-h-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {closeLabel}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
    </dialog>
  )
}
