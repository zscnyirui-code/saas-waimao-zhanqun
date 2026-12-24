'use client'

import { type RefObject, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { type OwnPreviewContent, StyleStageCanvas } from './style-layout-stage'
import {
  type ConfirmedFactPreviewItem,
  PREVIEW_VIEWPORT_KEYS,
  type PreviewViewportKey,
  type StyleSchemeKey,
  type StyleSchemeProfile,
  type WatermarkEvaluationResult,
} from './style-preview-model'
import type { StylePreviewMessages } from './style-scheme-selector'

export interface StyleZoomDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly returnFocusRef: RefObject<HTMLElement | null>
  readonly copy: StylePreviewMessages
  readonly profiles: readonly StyleSchemeProfile[]
  readonly activeProfile: StyleSchemeProfile
  readonly viewport: PreviewViewportKey
  readonly watermarkState: WatermarkEvaluationResult
  readonly confirmedFacts: readonly ConfirmedFactPreviewItem[]
  readonly ownContent?: OwnPreviewContent | null
  readonly onSelectScheme: (scheme: StyleSchemeKey) => void
  readonly onSelectViewport: (viewport: PreviewViewportKey) => void
}

/**
 * 原生 <dialog> 放大版式预览弹层（严格遵循 MWG dialog 指南）：
 * - 使用 dialog.showModal() / dialog.close() 驱动顶层模态；
 * - 严禁挂载冗余 role="dialog" 或 aria-modal；
 * - 关闭后自动将焦点归还触发按钮，支持遮罩轻点关闭与 Esc 关闭。
 */
export function StyleZoomDialog({
  open,
  onOpenChange,
  returnFocusRef,
  copy,
  profiles,
  activeProfile,
  viewport,
  watermarkState,
  confirmedFacts,
  ownContent,
  onSelectScheme,
  onSelectViewport,
}: StyleZoomDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        dialog.showModal()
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
      const target = returnFocusRef.current ?? previousFocusRef.current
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
  }, [returnFocusRef])

  return (
    <dialog
      ref={dialogRef}
      id="style-preview-zoom-dialog"
      data-style-zoom-dialog=""
      aria-labelledby="style-preview-zoom-title"
      aria-describedby="style-preview-zoom-desc"
      className="m-auto w-[min(68rem,calc(100%-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] [overscroll-behavior:contain] max-sm:mb-0 max-sm:mt-auto max-sm:w-full max-sm:rounded-b-none open:flex open:flex-col motion-safe:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
    >
      <div ref={panelRef} className="flex max-h-[88dvh] min-w-0 flex-col">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id="style-preview-zoom-title" className="type-h2 text-ink">
              {copy.zoomDialog.title}
            </h2>
            <p id="style-preview-zoom-desc" className="text-xs leading-relaxed text-ink-muted">
              {copy.zoomDialog.description}
            </p>
          </div>

          <Button
            type="button"
            variant="outline"
            data-zoom-action="close"
            onClick={() => dialogRef.current?.close()}
            className="ui-press-outline min-h-11 shrink-0"
          >
            {copy.zoomDialog.closeAction}
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-canvas px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {profiles.map((profile) => {
              const active = profile.scheme === activeProfile.scheme
              const schemeCopy = copy.selector.schemes[profile.scheme]
              return (
                <button
                  key={profile.scheme}
                  type="button"
                  data-zoom-scheme-option={profile.scheme}
                  aria-pressed={active}
                  onClick={() => onSelectScheme(profile.scheme)}
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                >
                  {schemeCopy.codeLabel} · {schemeCopy.title}
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {PREVIEW_VIEWPORT_KEYS.map((vp) => {
              const active = viewport === vp
              const label = vp === 'desktop' ? copy.selector.viewportDesktop : copy.selector.viewportMobile
              return (
                <button
                  key={vp}
                  type="button"
                  data-zoom-viewport-option={vp}
                  aria-pressed={active}
                  onClick={() => onSelectViewport(vp)}
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="min-w-0 flex-1 overflow-y-auto p-5 [overscroll-behavior:contain]">
          <StyleStageCanvas
            copy={copy}
            activeProfile={activeProfile}
            viewport={viewport}
            watermarkState={watermarkState}
            confirmedFacts={confirmedFacts}
            ownContent={ownContent}
            stageMode="zoom"
          />
        </div>
      </div>
    </dialog>
  )
}
