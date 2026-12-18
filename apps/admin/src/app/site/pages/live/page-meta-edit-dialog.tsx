'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type zhMessages from './messages.zh-CN.json'
import {
  type NormalizedPageMeta,
  type NormalizedSitePageRow,
  type PageMetaDraftInput,
  type PageMetaValidationErrorCode,
  SITE_PAGES_LIVE_ENDPOINTS,
  validatePageMetaDraft,
} from './site-pages-live-model'

export type MetaDialogServerFeedback = { readonly kind: 'none' } | { readonly kind: 'conflict-409' } | { readonly kind: 'error-retryable' }

export interface PageMetaEditDialogProps {
  readonly open: boolean
  readonly page: NormalizedSitePageRow | null
  readonly copy: typeof zhMessages
  readonly busy: boolean
  readonly serverFeedback: MetaDialogServerFeedback
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onOpenChange: (open: boolean) => void
  readonly onSaveMeta: (cleaned: NormalizedPageMeta) => Promise<void>
  readonly onReloadLatest: () => Promise<void>
}

function formatTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

/**
 * 原生 <dialog> 页面搜索摘要与分享卡片设置弹窗（遵循 MWG: dialog, forms, accessible-error-announcement）：
 * - 通过 showModal() 进入顶层模态态，仅绑定 aria-labelledby / aria-describedby，零冗余模态 ARIA；
 * - 表单控件初始显式标记 aria-invalid="false"，仅在字段出错时挂载 aria-invalid="true" 与错误说明 ID；
 * - 提交失败时拦截请求（0 网络写入）并将键盘焦点精准移至首个错误输入框；409/500/501 完整保留用户输入草稿。
 */
export function PageMetaEditDialog({
  open,
  page,
  copy,
  busy,
  serverFeedback,
  viewportMode = 'auto',
  onOpenChange,
  onSaveMeta,
  onReloadLatest,
}: PageMetaEditDialogProps) {
  const generatedId = useId()
  const dialogId = `page-meta-dialog-${generatedId}`
  const titleHeadingId = `${dialogId}-heading`
  const descParagraphId = `${dialogId}-desc`
  const formHeadingId = `${dialogId}-form-label`

  const titleFieldId = `${dialogId}-meta-title`
  const titleHintId = `${dialogId}-meta-title-hint`
  const titleErrorId = `${dialogId}-meta-title-error`

  const descFieldId = `${dialogId}-meta-description`
  const descHintId = `${dialogId}-meta-description-hint`
  const descErrorId = `${dialogId}-meta-description-error`

  const ogFieldId = `${dialogId}-meta-og`
  const ogHintId = `${dialogId}-meta-og-hint`
  const ogErrorId = `${dialogId}-meta-og-error`

  const noindexFieldId = `${dialogId}-meta-noindex`
  const noindexHintId = `${dialogId}-meta-noindex-hint`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const descInputRef = useRef<HTMLTextAreaElement>(null)
  const ogInputRef = useRef<HTMLInputElement>(null)

  const busyRef = useRef(busy)
  const onOpenChangeRef = useRef(onOpenChange)
  const pressedOutsideRef = useRef(false)
  const activePageShortRef = useRef<string | null>(null)

  busyRef.current = busy
  onOpenChangeRef.current = onOpenChange

  const [draft, setDraft] = useState<PageMetaDraftInput>({
    title: '',
    description: '',
    ogImageRef: '',
    noindex: false,
  })
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'title' | 'description' | 'ogImageRef', PageMetaValidationErrorCode>>>({})
  const [touched, setTouched] = useState<Partial<Record<'title' | 'description' | 'ogImageRef', boolean>>>({})
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  // 仅在打开新目标页面时初始化表单草稿；同页刷新基准版本（如 409 reload-latest）绝不覆盖用户已输入的草稿！
  useEffect(() => {
    if (open && page) {
      if (activePageShortRef.current !== page.shortRef) {
        activePageShortRef.current = page.shortRef
        setDraft({
          title: page.meta.title,
          description: page.meta.description,
          ogImageRef: page.meta.ogImageRef,
          noindex: page.meta.noindex,
        })
        setFieldErrors({})
        setTouched({})
        setLiveAnnouncement('')
      }
    } else if (!open) {
      activePageShortRef.current = null
    }
  }, [open, page])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'closerequest')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open && page) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      titleInputRef.current?.focus()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open, page])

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
      onOpenChangeRef.current(false)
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

  const clearFieldErrorIfValid = (nextDraft: PageMetaDraftInput, field: 'title' | 'description' | 'ogImageRef') => {
    if (!fieldErrors[field]) return
    const check = validatePageMetaDraft(nextDraft)
    if (check.ok || !check.fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev }
        delete next[field]
        return next
      })
      setLiveAnnouncement('')
    }
  }

  const handleBlurValidate = (field: 'title' | 'description' | 'ogImageRef') => {
    if (!touched[field]) return
    const check = validatePageMetaDraft(draft)
    const code = check.ok ? undefined : check.fieldErrors[field]
    setFieldErrors((prev) => {
      if (!code) {
        if (!prev[field]) return prev
        const next = { ...prev }
        delete next[field]
        return next
      }
      return { ...prev, [field]: code }
    })
    if (code) {
      setLiveAnnouncement(copy.dialog.validation[code])
    }
  }

  const runValidateAndSubmit = async () => {
    const check = validatePageMetaDraft(draft)
    if (!check.ok) {
      setFieldErrors(check.fieldErrors)
      const firstCode = check.fieldErrors[check.firstInvalidField]
      if (firstCode) {
        setLiveAnnouncement(copy.dialog.validation[firstCode])
      }
      if (check.firstInvalidField === 'title') titleInputRef.current?.focus()
      else if (check.firstInvalidField === 'description') descInputRef.current?.focus()
      else ogInputRef.current?.focus()
      return
    }

    setFieldErrors({})
    setLiveAnnouncement('')
    await onSaveMeta(check.cleaned)
  }

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    await runValidateAndSubmit()
  }

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'
  const actionUrl = page ? SITE_PAGES_LIVE_ENDPOINTS.pageMeta(page.shortRef) : SITE_PAGES_LIVE_ENDPOINTS.pagesList

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      data-dialog-kind="page-meta-edit"
      data-overlay-mode={viewportMode}
      aria-labelledby={titleHeadingId}
      aria-describedby={descParagraphId}
      className={cn(
        'max-w-none border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] overscroll-contain backdrop:overflow-hidden backdrop:bg-scrim backdrop:overscroll-contain open:flex open:flex-col motion-reduce:animate-none motion-reduce:transition-none',
        isForcedMobile
          ? 'fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full rounded-t-[var(--radius-card)] rounded-b-none border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          : isForcedDesktop
            ? 'm-auto w-[min(38rem,calc(100%-1.5rem))] rounded-[var(--radius-card)]'
            : 'm-auto w-[min(38rem,calc(100%-1.5rem))] rounded-[var(--radius-card)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:m-0 max-sm:w-full max-sm:rounded-b-none max-sm:border-b-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]',
      )}
    >
      <div ref={panelRef} className="flex max-h-[88dvh] min-w-0 flex-col">
        <div
          aria-hidden="true"
          className={cn('mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong', isForcedMobile ? 'block' : isForcedDesktop ? 'hidden' : 'sm:hidden')}
        />

        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h2 id={titleHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.dialog.title}
            </h2>
            <p id={descParagraphId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {copy.dialog.description}
            </p>
            {page ? (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-ink-muted">
                <span className="rounded-full border border-line bg-surface-muted px-2.5 py-0.5 font-mono text-ink">
                  {copy.dialog.routeLabel}: {page.route}
                </span>
                <span className="rounded-full border border-line bg-canvas px-2.5 py-0.5 font-mono">
                  {formatTemplate(copy.dialog.versionLabel, { version: page.version })}
                </span>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={copy.dialog.closeLabel}
            onClick={() => {
              if (!busy) dialogRef.current?.close()
            }}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-45"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <form
          method="POST"
          action={actionUrl}
          aria-labelledby={formHeadingId}
          noValidate
          onSubmit={handleFormSubmit}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <span id={formHeadingId} className="sr-only">
            {copy.dialog.title}
          </span>
          <div aria-live="polite" className="sr-only">
            {liveAnnouncement}
          </div>

          <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {serverFeedback.kind === 'conflict-409' ? (
              <div
                role="alert"
                data-meta-feedback="conflict-409"
                className="space-y-3 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4 text-sm text-ink"
              >
                <div className="flex items-start gap-2.5">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                    <Icon name="alertTriangle" size={18} />
                  </span>
                  <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                    <p className="font-semibold text-warn">{copy.dialog.feedback.conflictTitle}</p>
                    <p className="text-ink-muted">{copy.dialog.feedback.conflictDescription}</p>
                  </div>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    data-meta-action="reload-latest"
                    onClick={() => {
                      void onReloadLatest()
                    }}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.dialog.feedback.reloadLatestAction}
                  </Button>
                </div>
              </div>
            ) : null}

            {serverFeedback.kind === 'error-retryable' ? (
              <div
                role="alert"
                data-meta-feedback="error-retryable"
                className="space-y-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-4 text-sm text-ink"
              >
                <div className="flex items-start gap-2.5">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                    <Icon name="alertTriangle" size={18} />
                  </span>
                  <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                    <p className="font-semibold text-danger">{copy.dialog.feedback.retryableTitle}</p>
                    <p className="text-ink-muted">{copy.dialog.feedback.retryableDescription}</p>
                  </div>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    data-meta-action="retry-save"
                    onClick={() => {
                      void runValidateAndSubmit()
                    }}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.dialog.feedback.retrySaveAction}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={titleFieldId} className="block text-sm font-medium text-ink">
                {copy.dialog.fields.titleLabel}{' '}
                <span aria-hidden="true" className="text-danger">
                  *
                </span>
              </label>
              <input
                ref={titleInputRef}
                id={titleFieldId}
                name="title"
                type="text"
                required
                maxLength={120}
                value={draft.title}
                aria-invalid={fieldErrors.title ? 'true' : 'false'}
                aria-describedby={fieldErrors.title ? `${titleErrorId} ${titleHintId}` : titleHintId}
                onChange={(e) => {
                  const next = { ...draft, title: e.target.value }
                  setDraft(next)
                  setTouched((prev) => ({ ...prev, title: true }))
                  clearFieldErrorIfValid(next, 'title')
                }}
                onBlur={() => handleBlurValidate('title')}
                className={cn(
                  'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3 py-2 text-base text-ink placeholder:text-ink-subtle',
                  fieldErrors.title ? 'border-danger' : 'border-line',
                )}
              />
              {fieldErrors.title ? (
                <p id={titleErrorId} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {copy.dialog.validation[fieldErrors.title]}
                </p>
              ) : null}
              <p id={titleHintId} className="text-xs text-ink-muted">
                {copy.dialog.fields.titleHint}
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={descFieldId} className="block text-sm font-medium text-ink">
                {copy.dialog.fields.descriptionLabel}
              </label>
              <textarea
                ref={descInputRef}
                id={descFieldId}
                name="description"
                rows={3}
                maxLength={320}
                value={draft.description}
                aria-invalid={fieldErrors.description ? 'true' : 'false'}
                aria-describedby={fieldErrors.description ? `${descErrorId} ${descHintId}` : descHintId}
                onChange={(e) => {
                  const next = { ...draft, description: e.target.value }
                  setDraft(next)
                  setTouched((prev) => ({ ...prev, description: true }))
                  clearFieldErrorIfValid(next, 'description')
                }}
                onBlur={() => handleBlurValidate('description')}
                className={cn(
                  'min-h-24 w-full rounded-[var(--radius-control)] border bg-surface px-3 py-2 text-base text-ink placeholder:text-ink-subtle',
                  fieldErrors.description ? 'border-danger' : 'border-line',
                )}
              />
              {fieldErrors.description ? (
                <p id={descErrorId} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {copy.dialog.validation[fieldErrors.description]}
                </p>
              ) : null}
              <p id={descHintId} className="text-xs text-ink-muted">
                {copy.dialog.fields.descriptionHint}
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={ogFieldId} className="block text-sm font-medium text-ink">
                {copy.dialog.fields.ogImageRefLabel}
              </label>
              <input
                ref={ogInputRef}
                id={ogFieldId}
                name="ogImageRef"
                type="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.ogImageRef}
                aria-invalid={fieldErrors.ogImageRef ? 'true' : 'false'}
                aria-describedby={fieldErrors.ogImageRef ? `${ogErrorId} ${ogHintId}` : ogHintId}
                onChange={(e) => {
                  const next = { ...draft, ogImageRef: e.target.value }
                  setDraft(next)
                  setTouched((prev) => ({ ...prev, ogImageRef: true }))
                  clearFieldErrorIfValid(next, 'ogImageRef')
                }}
                onBlur={() => handleBlurValidate('ogImageRef')}
                className={cn(
                  'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle',
                  fieldErrors.ogImageRef ? 'border-danger' : 'border-line',
                )}
              />
              {fieldErrors.ogImageRef ? (
                <p id={ogErrorId} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {copy.dialog.validation[fieldErrors.ogImageRef]}
                </p>
              ) : null}
              <p id={ogHintId} className="text-xs text-ink-muted">
                {copy.dialog.fields.ogImageRefHint}
              </p>
            </div>

            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="flex min-h-11 items-center gap-3">
                <input
                  id={noindexFieldId}
                  name="noindex"
                  type="checkbox"
                  checked={draft.noindex}
                  aria-invalid="false"
                  aria-describedby={noindexHintId}
                  onChange={(e) => setDraft((prev) => ({ ...prev, noindex: e.target.checked }))}
                  className="size-5 shrink-0 rounded border-line-strong"
                />
                <label htmlFor={noindexFieldId} className="cursor-pointer select-none text-sm font-medium text-ink">
                  {copy.dialog.fields.noindexLabel}
                </label>
              </div>
              <p id={noindexHintId} className="mt-1 pl-8 text-xs text-ink-muted">
                {copy.dialog.fields.noindexHint}
              </p>
            </div>
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              data-dialog-cancel="true"
              onClick={() => {
                if (!busy) dialogRef.current?.close()
              }}
              className="ui-press-outline min-h-11"
            >
              {copy.dialog.cancelAction}
            </Button>
            <Button type="submit" variant="default" disabled={busy} aria-busy={busy ? 'true' : undefined} className="ui-press-primary min-h-11">
              {busy ? copy.dialog.savingAction : copy.dialog.saveAction}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  )
}
