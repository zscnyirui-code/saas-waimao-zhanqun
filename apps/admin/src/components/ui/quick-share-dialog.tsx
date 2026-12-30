'use client'

import { useLocale } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { EDITOR_WINDOW } from '@/lib/editor-window-name'
import enCopy from './overlays-messages.en.json'
import zhCopy from './overlays-messages.zh-CN.json'

/** 规范拼接当前后台页面分享链接；无有效 origin 时安全回退相对路径。 */
export function buildShareUrl(currentPath: string, origin?: string): string {
  const normalizedPath = currentPath.startsWith('/') ? currentPath : `/${currentPath}`
  const cleanOrigin = (origin ?? '').trim().replace(/\/+$/, '')
  if (!cleanOrigin || cleanOrigin === 'null') return normalizedPath
  return `${cleanOrigin}${normalizedPath}`
}

/**
 * 商户后台快捷分享与移动底部快捷弹层（原生 `<dialog>` + mwg: copy-button / dialog / accessibility）：
 * - 按钮 >= 44px 触控目标；手机端呈底部抽屉形态，桌面端居中浮层；
 * - 复制反馈 live region（`role="status"`）置于按钮外部，支持成功与失败诚实播报，复制过程不禁用按钮；
 * - 关闭后自动归焦触发按钮，零外部依赖、零网络请求、零本地存储。
 */
export function QuickShareDialog({
  current,
  pageTitle,
  locale: explicitLocale,
  copyText,
}: {
  current: string
  pageTitle: string
  locale?: string
  copyText?: (text: string) => Promise<void>
}) {
  const contextLocale = useLocale()
  const locale = explicitLocale ?? contextLocale
  const copy = locale === 'en' ? enCopy : zhCopy

  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const pressedOutsideRef = useRef(false)
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastAnnouncedRef = useRef('')

  const [isOpen, setIsOpen] = useState(false)
  const [origin, setOrigin] = useState('')
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [statusMessage, setStatusMessage] = useState('')

  const shareUrl = buildShareUrl(current, origin)

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      setOrigin(window.location.origin)
    }
  }, [])

  const resetFeedback = useCallback(() => {
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current)
      clearTimerRef.current = null
    }
    setCopyState('idle')
    setStatusMessage('')
  }, [])

  const openDialog = useCallback(() => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    resetFeedback()
    dialog.showModal()
    setIsOpen(true)
    closeButtonRef.current?.focus()
  }, [resetFeedback])

  const closeDialog = useCallback(() => {
    const dialog = dialogRef.current
    if (dialog?.open) dialog.close()
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const onClose = () => {
      setIsOpen(false)
      resetFeedback()
      if (triggerRef.current && document.activeElement !== triggerRef.current) {
        triggerRef.current.focus()
      }
    }

    const isOutsideSheet = (event: PointerEvent) => {
      const sheet = sheetRef.current
      if (!sheet) return false
      const rect = sheet.getBoundingClientRect()
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
    }

    const onPointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutsideSheet(event)
    }

    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutsideSheet(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('close', onClose)
    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('pointerup', onPointerUp)
    return () => {
      dialog.removeEventListener('close', onClose)
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('pointerup', onPointerUp)
      if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current)
    }
  }, [resetFeedback])

  const handleCopy = async () => {
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current)
      clearTimerRef.current = null
    }

    let ok = false
    try {
      if (copyText) {
        await copyText(shareUrl)
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl)
      } else {
        throw new Error('Clipboard unavailable')
      }
      ok = true
    } catch {
      ok = false
    }

    let msg = ok ? copy.shareCopied : copy.shareCopyFailed
    // 遵循 mwg: copy-button（VoiceOver 重复播报去重处理）
    if (msg === lastAnnouncedRef.current) msg = `${msg}\u00A0`
    lastAnnouncedRef.current = msg

    setCopyState(ok ? 'copied' : 'failed')
    setStatusMessage(msg)

    clearTimerRef.current = setTimeout(() => {
      setCopyState('idle')
      setStatusMessage('')
      clearTimerRef.current = null
    }, 3000)
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openDialog}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="adm-quick-share-dialog"
        aria-label={copy.shareTriggerAriaLabel}
        className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink lg:min-w-0 lg:px-3"
      >
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <path d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98" />
        </svg>
        <span className="sr-only lg:not-sr-only">{copy.shareTriggerLabel}</span>
      </button>

      <dialog
        id="adm-quick-share-dialog"
        ref={dialogRef}
        aria-labelledby="adm-quick-share-title"
        className="m-auto w-[min(28rem,calc(100vw-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] max-sm:mb-0 max-sm:mt-auto max-sm:w-full max-sm:rounded-b-none open:flex open:flex-col"
      >
        <div ref={sheetRef} className="flex flex-col p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="adm-quick-share-title" className="type-h2 text-ink">
                {copy.shareTitle}
              </h2>
              <p className="mt-1 truncate text-xs font-medium text-brand-strong">{pageTitle}</p>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={closeDialog}
              aria-label={copy.closeLabel}
              className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <p className="mt-2 text-xs leading-5 text-ink-muted">{copy.shareSubtitle}</p>

          <div className="mt-4 space-y-2">
            <label htmlFor="adm-share-url" className="block text-xs font-medium text-ink-muted">
              {copy.shareUrlLabel}
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="adm-share-url"
                type="text"
                readOnly
                value={shareUrl}
                onFocus={(event) => event.currentTarget.select()}
                className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3 py-2 font-mono text-xs text-ink"
              />
              <button
                type="button"
                data-action="copy-share-url"
                data-copied={copyState === 'copied' ? '' : undefined}
                data-failed={copyState === 'failed' ? '' : undefined}
                onClick={handleCopy}
                className="ui-interactive ui-press-primary inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copyState === 'copied' ? (
                  <Icon name="check" size={15} />
                ) : (
                  <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                )}
                <span>{copy.shareCopyButton}</span>
              </button>
            </div>
            <p role="status" className={`min-h-5 text-xs ${copyState === 'copied' ? 'text-ok' : copyState === 'failed' ? 'text-danger' : 'text-ink-muted'}`}>
              {statusMessage}
            </p>
          </div>

          <div className="mt-4 border-t border-line pt-4">
            <p className="text-xs font-medium text-ink-muted">{copy.shareQuickActionsHeading}</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <a
                href="/editor"
                target={EDITOR_WINDOW}
                onClick={closeDialog}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {copy.shareOpenEditor}
              </a>
              <a
                href="/settings"
                onClick={closeDialog}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {copy.shareOpenSettings}
              </a>
            </div>
          </div>
        </div>
      </dialog>
    </>
  )
}
