'use client'

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  ALT_TEXT_MAX_LENGTH,
  type AltTextValidationErrorCode,
  DIRECT_ASSET_UPLOAD_ENDPOINTS,
  type NormalizedDirectCatalogAsset,
  normalizeAssetAltPayload,
  OPEN_ALT_LOCALES,
  type OpenAltLocale,
  validateAssetAltDraft,
} from './asset-direct-upload-model'
import type zhMessages from './messages.zh-CN.json'

export type AltDialogServerFeedback =
  | { readonly kind: 'none' }
  | { readonly kind: 'load-error' }
  | { readonly kind: 'conflict-409' }
  | { readonly kind: 'error-retryable' }

export interface AssetAltEditDialogProps {
  readonly open: boolean
  readonly asset: NormalizedDirectCatalogAsset | null
  readonly copy: typeof zhMessages
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onOpenChange: (open: boolean) => void
  readonly onAltSaved: (assetId: string, locale: OpenAltLocale, savedAlt: string) => void
  readonly onForbidden403: () => void
}

function formatTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

async function safeReadJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

interface LocaleAltCacheEntry {
  readonly loaded: boolean
  readonly hasSavedAlt: boolean
  readonly version: number | null
  readonly draft: string
}

function createInitialLocaleMap(): Record<OpenAltLocale, LocaleAltCacheEntry> {
  return {
    en: { loaded: false, hasSavedAlt: false, version: null, draft: '' },
    'zh-CN': { loaded: false, hasSavedAlt: false, version: null, draft: '' },
    'zh-TW': { loaded: false, hasSavedAlt: false, version: null, draft: '' },
  }
}

export function AssetAltEditDialog({ open, asset, copy, viewportMode = 'auto', onOpenChange, onAltSaved, onForbidden403 }: AssetAltEditDialogProps) {
  const generatedId = useId()
  const dialogId = `asset-alt-dialog-${generatedId}`
  const titleHeadingId = `${dialogId}-heading`
  const descParagraphId = `${dialogId}-desc`
  const formHeadingId = `${dialogId}-form-heading`
  const textareaId = `${dialogId}-alt-textarea`
  const hintId = `${dialogId}-alt-hint`
  const errorId = `${dialogId}-alt-error`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const [activeLocale, setActiveLocale] = useState<OpenAltLocale>('en')
  const [localeEntries, setLocaleEntries] = useState<Record<OpenAltLocale, LocaleAltCacheEntry>>(createInitialLocaleMap)
  const [loadingLocale, setLoadingLocale] = useState(false)
  const [saving, setSaving] = useState(false)
  const [validationError, setValidationError] = useState<AltTextValidationErrorCode | null>(null)
  const [serverFeedback, setServerFeedback] = useState<AltDialogServerFeedback>({ kind: 'none' })
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const busy = loadingLocale || saving
  const busyRef = useRef(busy)
  const onOpenChangeRef = useRef(onOpenChange)
  const pressedOutsideRef = useRef(false)
  const activeAssetShortRef = useRef<string | null>(null)
  const loadSeqRef = useRef(0)

  busyRef.current = busy
  onOpenChangeRef.current = onOpenChange

  const loadLocaleAlt = useCallback(
    async (targetAsset: NormalizedDirectCatalogAsset, targetLocale: OpenAltLocale, opts?: { readonly preserveDraft?: boolean }) => {
      if (typeof fetch !== 'function') return
      const seq = ++loadSeqRef.current
      setLoadingLocale(true)
      setServerFeedback({ kind: 'none' })
      try {
        const res = await fetch(DIRECT_ASSET_UPLOAD_ENDPOINTS.assetAltByLocale(targetAsset.id, targetLocale), {
          method: 'GET',
          cache: 'no-store',
          headers: { accept: 'application/json' },
        })
        if (seq !== loadSeqRef.current) return

        if (res.status === 403) {
          setLoadingLocale(false)
          onForbidden403()
          onOpenChangeRef.current(false)
          return
        }
        if (!res.ok) {
          setLoadingLocale(false)
          setServerFeedback({ kind: 'load-error' })
          return
        }

        const payload = await safeReadJson(res)
        if (seq !== loadSeqRef.current) return
        const normalized = normalizeAssetAltPayload(payload, targetLocale)

        setLocaleEntries((prev) => {
          const current = prev[targetLocale]
          return {
            ...prev,
            [targetLocale]: {
              loaded: true,
              hasSavedAlt: normalized.hasSavedAlt,
              version: normalized.version,
              draft: opts?.preserveDraft ? current.draft : (normalized.alt ?? ''),
            },
          }
        })
        setLoadingLocale(false)
      } catch {
        if (seq !== loadSeqRef.current) return
        setLoadingLocale(false)
        setServerFeedback({ kind: 'load-error' })
      }
    },
    [onForbidden403],
  )

  useEffect(() => {
    if (open && asset) {
      if (activeAssetShortRef.current !== asset.shortRef) {
        activeAssetShortRef.current = asset.shortRef
        const initialLoc: OpenAltLocale = 'en'
        setActiveLocale(initialLoc)
        setLocaleEntries(createInitialLocaleMap())
        setValidationError(null)
        setServerFeedback({ kind: 'none' })
        setSavedNotice(null)
        setLiveAnnouncement('')
        void loadLocaleAlt(asset, initialLoc)
      }
    } else if (!open) {
      activeAssetShortRef.current = null
    }
  }, [open, asset, loadLocaleAlt])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.setAttribute('closedby', busy ? 'none' : 'closerequest')
  }, [busy])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open && asset) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      textareaRef.current?.focus()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open, asset])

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

  const handleSelectLocale = (nextLocale: OpenAltLocale) => {
    if (saving || !asset) return
    setActiveLocale(nextLocale)
    setValidationError(null)
    setServerFeedback({ kind: 'none' })
    setSavedNotice(null)
    if (!localeEntries[nextLocale].loaded) {
      void loadLocaleAlt(asset, nextLocale)
    }
  }

  const currentEntry = localeEntries[activeLocale]
  const currentLocaleLabel = copy.altDialog.locales[activeLocale]

  const runSaveAlt = async () => {
    if (!asset || saving) return
    const check = validateAssetAltDraft(currentEntry.draft)
    if (!check.ok) {
      setValidationError(check.errorCode)
      setLiveAnnouncement(copy.altDialog.validation[check.errorCode])
      textareaRef.current?.focus()
      return
    }

    setValidationError(null)
    setServerFeedback({ kind: 'none' })
    setSavedNotice(null)
    setSaving(true)

    try {
      const payloadBody: { locale: string; alt: string; expectedVersion?: number } = {
        locale: activeLocale,
        alt: check.cleanedAlt,
      }
      if (currentEntry.version !== null) {
        payloadBody.expectedVersion = currentEntry.version
      }

      const res = await fetch(DIRECT_ASSET_UPLOAD_ENDPOINTS.assetAltByLocale(asset.id, activeLocale), {
        method: 'PUT',
        headers: {
          // 这个地址的读取路由只出 GET；带此标记的写入由 next.config 转给 /api/merchant/assets/[assetId]
          'x-asset-alt-save': '1',
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(payloadBody),
      })

      if (res.status === 403) {
        setSaving(false)
        onForbidden403()
        onOpenChangeRef.current(false)
        return
      }

      if (res.status === 409) {
        setSaving(false)
        setServerFeedback({ kind: 'conflict-409' })
        setLiveAnnouncement(copy.altDialog.feedback.conflictTitle)
        return
      }

      if (!res.ok) {
        setSaving(false)
        setServerFeedback({ kind: 'error-retryable' })
        setLiveAnnouncement(copy.altDialog.feedback.retryableTitle)
        return
      }

      const resPayload = await safeReadJson(res)
      const normalized = normalizeAssetAltPayload(resPayload, activeLocale)
      const nextVersion = normalized.version ?? currentEntry.version

      setLocaleEntries((prev) => ({
        ...prev,
        [activeLocale]: {
          loaded: true,
          hasSavedAlt: true,
          version: nextVersion,
          draft: check.cleanedAlt,
        },
      }))
      setSaving(false)
      const bannerText = formatTemplate(copy.altDialog.savedBanner, { localeLabel: currentLocaleLabel })
      setSavedNotice(bannerText)
      setLiveAnnouncement(bannerText)
      onAltSaved(asset.id, activeLocale, check.cleanedAlt)
    } catch {
      setSaving(false)
      setServerFeedback({ kind: 'error-retryable' })
      setLiveAnnouncement(copy.altDialog.feedback.retryableTitle)
    }
  }

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    await runSaveAlt()
  }

  const isForcedMobile = viewportMode === 'mobile'
  const isForcedDesktop = viewportMode === 'desktop'
  const safeActionUrl = asset ? DIRECT_ASSET_UPLOAD_ENDPOINTS.assetAltByLocale(asset.shortRef, activeLocale) : DIRECT_ASSET_UPLOAD_ENDPOINTS.assetsList

  return (
    <dialog
      id={dialogId}
      ref={dialogRef}
      data-dialog-kind="asset-alt-edit"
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
              {copy.altDialog.title}
            </h2>
            <p id={descParagraphId} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {copy.altDialog.description}
            </p>
            {asset ? (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-ink-muted">
                <span className="rounded-full border border-line bg-surface-muted px-2.5 py-0.5 font-medium text-ink [overflow-wrap:anywhere]">
                  {asset.fileName}
                </span>
                <span className="rounded-full border border-line bg-canvas px-2.5 py-0.5 font-mono">
                  {copy.altDialog.assetRefLabel}: {asset.shortRef}
                </span>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            disabled={busy}
            aria-label={copy.altDialog.closeLabel}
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
          action={safeActionUrl}
          aria-labelledby={formHeadingId}
          noValidate
          onSubmit={handleFormSubmit}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <span id={formHeadingId} className="sr-only">
            {copy.altDialog.title}
          </span>
          <div aria-live="polite" className="sr-only">
            {liveAnnouncement}
          </div>

          <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            <fieldset className="space-y-2 border-0 p-0">
              <legend className="text-xs font-medium text-ink-muted">{copy.altDialog.localeGroupLabel}</legend>
              <div className="flex flex-wrap items-center gap-2">
                {OPEN_ALT_LOCALES.map((loc) => {
                  const active = activeLocale === loc
                  return (
                    <button
                      key={loc}
                      type="button"
                      disabled={saving}
                      data-alt-locale={loc}
                      aria-pressed={active}
                      onClick={() => handleSelectLocale(loc)}
                      className={cn(
                        'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 py-2 text-sm font-medium',
                        active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
                      )}
                    >
                      {copy.altDialog.locales[loc]}
                    </button>
                  )
                })}
              </div>
            </fieldset>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {loadingLocale ? (
                <span role="status" className="rounded-full border border-line bg-surface-muted px-2.5 py-1 text-ink-muted">
                  {copy.altDialog.loadingLocale}
                </span>
              ) : currentEntry.hasSavedAlt ? (
                <span className="rounded-full border border-ok/30 bg-ok-soft px-2.5 py-1 font-medium text-ok">{copy.altDialog.filledBadge}</span>
              ) : (
                <span className="rounded-full border border-line bg-surface-muted px-2.5 py-1 text-ink-muted">{copy.altDialog.unfilledBadge}</span>
              )}
              {currentEntry.version !== null ? (
                <span className="rounded-full border border-line bg-canvas px-2.5 py-1 font-mono text-ink-muted">
                  {formatTemplate(copy.altDialog.versionBadge, { version: currentEntry.version })}
                </span>
              ) : null}
            </div>

            {savedNotice ? (
              <div
                role="status"
                data-alt-feedback="saved"
                className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm text-ok"
              >
                {savedNotice}
              </div>
            ) : null}

            {serverFeedback.kind === 'load-error' ? (
              <div
                role="alert"
                data-alt-feedback="load-error"
                className="space-y-2.5 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-3.5 text-sm text-ink"
              >
                <p className="font-semibold text-danger">{copy.altDialog.feedback.loadErrorTitle}</p>
                <p className="text-ink-muted">{copy.altDialog.feedback.loadErrorDescription}</p>
                {asset ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    data-alt-action="reload-locale"
                    onClick={() => {
                      void loadLocaleAlt(asset, activeLocale)
                    }}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.altDialog.feedback.reloadLocaleAction}
                  </Button>
                ) : null}
              </div>
            ) : null}

            {serverFeedback.kind === 'conflict-409' ? (
              <div
                role="alert"
                data-alt-feedback="conflict-409"
                className="space-y-3 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4 text-sm text-ink"
              >
                <div className="flex items-start gap-2.5">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                    <Icon name="alertTriangle" size={18} />
                  </span>
                  <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                    <p className="font-semibold text-warn">{copy.altDialog.feedback.conflictTitle}</p>
                    <p className="text-ink-muted">{copy.altDialog.feedback.conflictDescription}</p>
                  </div>
                </div>
                {asset ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    data-alt-action="reload-latest"
                    onClick={() => {
                      void loadLocaleAlt(asset, activeLocale, { preserveDraft: true })
                    }}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.altDialog.feedback.reloadLatestAction}
                  </Button>
                ) : null}
              </div>
            ) : null}

            {serverFeedback.kind === 'error-retryable' ? (
              <div
                role="alert"
                data-alt-feedback="error-retryable"
                className="space-y-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-4 text-sm text-ink"
              >
                <div className="flex items-start gap-2.5">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                    <Icon name="alertTriangle" size={18} />
                  </span>
                  <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                    <p className="font-semibold text-danger">{copy.altDialog.feedback.retryableTitle}</p>
                    <p className="text-ink-muted">{copy.altDialog.feedback.retryableDescription}</p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  data-alt-action="retry-save"
                  onClick={() => {
                    void runSaveAlt()
                  }}
                  className="ui-press-outline min-h-11"
                >
                  {copy.altDialog.feedback.retrySaveAction}
                </Button>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={textareaId} className="block text-sm font-medium text-ink">
                  {formatTemplate(copy.altDialog.fieldLabel, { localeLabel: currentLocaleLabel })}{' '}
                  <span aria-hidden="true" className="text-danger">
                    *
                  </span>
                </label>
                <span className="font-mono text-xs text-ink-muted">
                  {formatTemplate(copy.altDialog.charCount, { count: currentEntry.draft.length, max: ALT_TEXT_MAX_LENGTH })}
                </span>
              </div>
              <textarea
                ref={textareaRef}
                id={textareaId}
                name="altText"
                rows={4}
                required
                maxLength={ALT_TEXT_MAX_LENGTH + 20}
                value={currentEntry.draft}
                placeholder={copy.altDialog.fieldPlaceholder}
                aria-invalid={validationError ? 'true' : 'false'}
                aria-describedby={validationError ? `${errorId} ${hintId}` : hintId}
                onChange={(event) => {
                  const nextText = event.target.value
                  setLocaleEntries((prev) => ({
                    ...prev,
                    [activeLocale]: {
                      ...prev[activeLocale],
                      draft: nextText,
                    },
                  }))
                  if (validationError) {
                    const check = validateAssetAltDraft(nextText)
                    if (check.ok) {
                      setValidationError(null)
                      setLiveAnnouncement('')
                    }
                  }
                }}
                className={cn(
                  'min-h-11 w-full rounded-[var(--radius-control)] border bg-surface px-3 py-2 text-base text-ink placeholder:text-ink-subtle',
                  validationError ? 'border-danger' : 'border-line',
                )}
              />
              {validationError ? (
                <p id={errorId} className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {copy.altDialog.validation[validationError]}
                </p>
              ) : null}
              <p id={hintId} className="text-xs text-ink-muted">
                {copy.altDialog.fieldHint}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line px-5 py-4">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (!busy) dialogRef.current?.close()
              }}
              className="ui-press-outline min-h-11"
            >
              {copy.altDialog.cancelAction}
            </Button>
            <Button type="submit" variant="default" disabled={busy} data-alt-action="save" className="ui-press-primary min-h-11">
              {saving ? copy.altDialog.savingAction : copy.altDialog.saveAction}
            </Button>
          </div>
        </form>
      </div>
    </dialog>
  )
}
