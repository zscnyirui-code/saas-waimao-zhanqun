'use client'

import Link from 'next/link'
import { type ChangeEvent, type FormEvent, type RefObject, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { type StorageFull, storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import type enMessages from './messages.en.json'
import {
  buildFileDedupeKey,
  buildUrlDedupeKey,
  classifyMarketplacePlatform,
  formatFileSizeShort,
  formatOrdinalRef,
  getSourceAnomalyMeta,
  IMPORT_SOURCE_KINDS,
  type ImportSourceKind,
  type ImportSourceQueueItem,
  type ImportSourceStatus,
  MAX_IMPORT_FILE_BYTES,
  normalizeImportSourceUrl,
  parseCreateImportSourceResponse,
  parseParseJobRetryResponse,
  RM_IMPORT_SCOPE_CODE,
  redactUuidText,
  SOURCE_ANOMALY_CODES,
  type SourceAnomalyCode,
} from './resume-import-model'

type ResumeImportCopy = typeof enMessages

export type RetryErrorReason = 'unwired' | 'login' | 'forbidden' | 'notFound' | 'conflict' | 'failed'
export type SubmitErrorReason = 'login' | 'forbidden' | 'failed' | 'virus' | 'macro'

export interface ImportSourcesPanelProps {
  readonly copy: ResumeImportCopy
  readonly locale?: string
  readonly headingRef: RefObject<HTMLHeadingElement | null>
  readonly queueItems: readonly ImportSourceQueueItem[]
  readonly loadingQueue: boolean
  readonly loadQueueError: boolean
  readonly endpointUnwired: boolean
  readonly onReloadQueue: () => void
  readonly onAppendItem: (item: ImportSourceQueueItem, markEndpointUnwired: boolean) => void
  readonly onUpdateItem: (displayRef: string, updater: (prev: ImportSourceQueueItem) => ImportSourceQueueItem) => void
}

const SCOPE_KEYS = ['catalogDocs', 'legacySite', 'marketplace', 'socialArchive'] as const

const STATUS_BADGE_CLASS: Readonly<Record<ImportSourceStatus, string>> = {
  queued: 'bg-surface-muted text-ink-muted',
  parsing: 'bg-brand-soft text-brand',
  succeeded: 'bg-ok-soft text-ok',
  partial: 'bg-warn-soft text-warn',
  failed: 'bg-danger-soft text-danger',
}

export function ImportSourcesPanel({
  copy,
  locale = 'zh-CN',
  headingRef,
  queueItems,
  loadingQueue,
  loadQueueError,
  endpointUnwired,
  onReloadQueue,
  onAppendItem,
  onUpdateItem,
}: ImportSourcesPanelProps) {
  const t = copy.sources
  const idPrefix = useId()

  const [selectedScopes, setSelectedScopes] = useState<readonly string[]>(['catalogDocs', 'legacySite'])
  const [activeKind, setActiveKind] = useState<ImportSourceKind>('file')
  const [websiteUrlDraft, setWebsiteUrlDraft] = useState('')
  const [marketplaceUrlDraft, setMarketplaceUrlDraft] = useState('')
  const [fieldValidationError, setFieldValidationError] = useState<string | null>(null)
  const [submitApiError, setSubmitApiError] = useState<SubmitErrorReason | null>(null)
  const [storageFull, setStorageFull] = useState<StorageFull | null>(null)
  const [dedupeNotice, setDedupeNotice] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [retryingRef, setRetryingRef] = useState<string | null>(null)
  const [retryError, setRetryError] = useState<{ readonly displayRef: string; readonly reason: RetryErrorReason } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [playbookOpen, setPlaybookOpen] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const socialInputRef = useRef<HTMLInputElement>(null)
  const websiteUrlInputRef = useRef<HTMLInputElement>(null)
  const marketplaceUrlInputRef = useRef<HTMLInputElement>(null)

  function toggleScope(scopeKey: string) {
    setSelectedScopes((prev) => (prev.includes(scopeKey) ? prev.filter((k) => k !== scopeKey) : [...prev, scopeKey]))
  }

  function switchKindTab(nextKind: ImportSourceKind) {
    setActiveKind(nextKind)
    setFieldValidationError(null)
    setSubmitApiError(null)
    setStorageFull(null)
  }

  function findExistingByDedupeKey(dedupeKey: string): ImportSourceQueueItem | undefined {
    return queueItems.find((item) => item.dedupeKey === dedupeKey)
  }

  async function submitNewSourceToServer(params: {
    readonly kind: ImportSourceKind
    readonly dedupeKey: string
    readonly displayLabel: string
    readonly fileSizeBytes: number | null
    readonly requestBody: Record<string, unknown>
  }) {
    setSubmitting(true)
    setSubmitApiError(null)
    setStorageFull(null)
    setDedupeNotice(null)
    setRetryError(null)

    const nextOrdinal = queueItems.length + 1
    try {
      const res = await fetch('/api/onboarding/sources', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params.requestBody),
      })

      if (res.status === 404 || res.status === 501) {
        const localFallback: ImportSourceQueueItem = {
          displayRef: formatOrdinalRef('SRC', nextOrdinal),
          dedupeKey: params.dedupeKey,
          kind: params.kind,
          displayLabel: redactUuidText(params.displayLabel) || 'Local source',
          fileSizeBytes: params.fileSizeBytes,
          status: 'queued',
          parseJobId: null,
          attempt: 1,
          anomalyCode: null,
          persistenceMode: 'backend_unwired',
        }
        onAppendItem(localFallback, true)
        setStatusNotice(`${t.submitAddedAnnouncement} ${localFallback.displayRef}`)
        return
      }

      if (res.status === 401) {
        setSubmitApiError('login')
        return
      }
      if (res.status === 403) {
        setSubmitApiError('forbidden')
        return
      }

      const payload = await res.json().catch(() => null)
      const full = storageFullFrom(payload)
      if (full) {
        setStorageFull(full)
        return
      }
      if (res.status === 422 && (payload as { reason?: unknown } | null)?.reason === 'virus_found') {
        setSubmitApiError('virus')
        return
      }
      if (res.status === 422 && (payload as { reason?: unknown } | null)?.reason === 'macro_workbook') {
        setSubmitApiError('macro')
        return
      }
      const created = parseCreateImportSourceResponse(payload, nextOrdinal)
      if (created && (res.ok || res.status === 422 || res.status === 409)) {
        // the server answers with the record it already holds when the same bytes come back under another name
        const stored = queueItems.find((item) => item.sourceId && item.sourceId === created.sourceId)
        if (stored) {
          onUpdateItem(stored.displayRef, () => ({ ...created, displayRef: stored.displayRef }))
          setStatusNotice(null)
          setDedupeNotice(t.sameFileNotice.replace('{name}', params.displayLabel).replace('{ref}', stored.displayRef))
          return
        }
        const withConsistentDedupe: ImportSourceQueueItem = {
          ...created,
          dedupeKey: params.dedupeKey,
        }
        onAppendItem(withConsistentDedupe, false)
        setStatusNotice(`${t.submitAddedAnnouncement} ${withConsistentDedupe.displayRef}`)
        return
      }

      setSubmitApiError('failed')
    } catch {
      setSubmitApiError('failed')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleFileSelection(kind: 'file' | 'social_export', event: ChangeEvent<HTMLInputElement>) {
    const files = event.target.files
    if (!files || files.length === 0 || submitting) return

    setFieldValidationError(null)
    setSubmitApiError(null)
    setStorageFull(null)

    const file = files[0]
    if (!file) return

    if (file.size <= 0) {
      setDedupeNotice(null)
      setFieldValidationError(t.fileForm.emptyFileError)
      return
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setDedupeNotice(null)
      setFieldValidationError(t.fileForm.oversizeError)
      return
    }

    const dedupeKey = buildFileDedupeKey(file.name, file.size)
    const duplicate = findExistingByDedupeKey(dedupeKey)
    if (duplicate) {
      setStatusNotice(null)
      setDedupeNotice(`${t.dedupeSkippedPrefix} ${duplicate.displayRef} (${duplicate.displayLabel})`)
      return
    }

    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768))

    await submitNewSourceToServer({
      kind,
      dedupeKey,
      displayLabel: file.name.trim(),
      fileSizeBytes: file.size,
      requestBody: {
        kind,
        fileName: file.name.trim(),
        fileSizeBytes: file.size,
        mimeType: file.type || (kind === 'social_export' ? 'application/zip' : 'application/octet-stream'),
        contentBase64: btoa(binary),
      },
    })
  }

  async function handleUrlSubmit(kind: 'website_url' | 'marketplace_link', event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return

    const rawValue = kind === 'website_url' ? websiteUrlDraft : marketplaceUrlDraft
    const inputRef = kind === 'website_url' ? websiteUrlInputRef : marketplaceUrlInputRef
    const errorCopy = kind === 'website_url' ? t.websiteForm.invalidUrlError : t.marketplaceForm.invalidUrlError

    const normalizedUrl = normalizeImportSourceUrl(rawValue)
    if (!normalizedUrl) {
      setDedupeNotice(null)
      setFieldValidationError(errorCopy)
      inputRef.current?.focus()
      return
    }

    setFieldValidationError(null)
    const dedupeKey = buildUrlDedupeKey(normalizedUrl)
    const duplicate = findExistingByDedupeKey(dedupeKey)
    if (duplicate) {
      setStatusNotice(null)
      setDedupeNotice(`${t.dedupeSkippedPrefix} ${duplicate.displayRef} (${duplicate.displayLabel})`)
      return
    }

    const requestBody: Record<string, unknown> =
      kind === 'marketplace_link'
        ? {
            kind,
            url: normalizedUrl,
            platform: classifyMarketplacePlatform(normalizedUrl),
          }
        : {
            kind,
            url: normalizedUrl,
          }

    await submitNewSourceToServer({
      kind,
      dedupeKey,
      displayLabel: normalizedUrl,
      fileSizeBytes: null,
      requestBody,
    })

    if (kind === 'website_url') setWebsiteUrlDraft('')
    else setMarketplaceUrlDraft('')
  }

  async function handleRetrySource(item: ImportSourceQueueItem) {
    if (retryingRef) return
    setDedupeNotice(null)
    setStatusNotice(null)

    if (!item.parseJobId || item.persistenceMode === 'backend_unwired') {
      setRetryError({ displayRef: item.displayRef, reason: 'unwired' })
      return
    }

    setRetryingRef(item.displayRef)
    setRetryError(null)
    try {
      // 严格对齐 /api/parse-jobs/[jobId]/retry：空请求体 POST，禁止附带查询串或 JSON body
      const res = await fetch(`/api/parse-jobs/${encodeURIComponent(item.parseJobId)}/retry`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
      })

      if (res.status === 401) {
        setRetryError({ displayRef: item.displayRef, reason: 'login' })
        return
      }
      if (res.status === 403) {
        setRetryError({ displayRef: item.displayRef, reason: 'forbidden' })
        return
      }
      if (res.status === 404 || res.status === 501) {
        setRetryError({ displayRef: item.displayRef, reason: 'notFound' })
        return
      }
      if (res.status === 409) {
        setRetryError({ displayRef: item.displayRef, reason: 'conflict' })
        return
      }
      if (!res.ok) {
        setRetryError({ displayRef: item.displayRef, reason: 'failed' })
        return
      }

      const outcome = parseParseJobRetryResponse(await res.json().catch(() => null))
      if (!outcome) {
        setRetryError({ displayRef: item.displayRef, reason: 'failed' })
        return
      }

      onUpdateItem(item.displayRef, (prev) => ({
        ...prev,
        parseJobId: outcome.jobId,
        attempt: outcome.attempt,
        status: outcome.mappedStatus,
        anomalyCode: outcome.mappedStatus === 'failed' ? (prev.anomalyCode ?? 'SOURCEFAIL') : null,
      }))
      setStatusNotice(`${item.displayRef}: ${t.queue.retryQueuedNotice}`)
    } catch {
      setRetryError({ displayRef: item.displayRef, reason: 'failed' })
    } finally {
      setRetryingRef(null)
    }
  }

  function handleAnomalyRecoveryAction(code: SourceAnomalyCode, sourceItem?: ImportSourceQueueItem) {
    const meta = getSourceAnomalyMeta(code)
    setFieldValidationError(null)
    setSubmitApiError(null)
    setStorageFull(null)

    if (meta.recovery.type === 'public_only_continue') {
      switchKindTab('website_url')
      setStatusNotice(t.anomalies.recoveryAnnouncements.publicOnlyRequested)
      queueMicrotask(() => websiteUrlInputRef.current?.focus())
      return
    }
    if (meta.recovery.type === 'edit_marketplace_url') {
      switchKindTab('marketplace_link')
      setStatusNotice(t.anomalies.recoveryAnnouncements.switchedToMarketplaceEdit)
      queueMicrotask(() => marketplaceUrlInputRef.current?.focus())
      return
    }
    if (meta.recovery.type === 'switch_source_tab') {
      const targetKind = meta.recovery.targetKind
      switchKindTab(targetKind)
      setStatusNotice(
        targetKind === 'social_export' ? t.anomalies.recoveryAnnouncements.switchedToSocialArchive : t.anomalies.recoveryAnnouncements.switchedToSpreadsheet,
      )
      queueMicrotask(() => {
        if (targetKind === 'social_export') socialInputRef.current?.focus()
        else fileInputRef.current?.focus()
      })
      return
    }
    if (meta.recovery.type === 'retry_or_reupload') {
      if (sourceItem) {
        void handleRetrySource(sourceItem)
      } else {
        switchKindTab('file')
        queueMicrotask(() => fileInputRef.current?.focus())
      }
    }
  }

  const hasAnyUnwiredItem = endpointUnwired || queueItems.some((item) => item.persistenceMode === 'backend_unwired')
  const detectedMarketplacePlatform = useMemoPlatform(marketplaceUrlDraft)

  const fileInputId = `${idPrefix}-file-upload`
  const socialInputId = `${idPrefix}-social-upload`
  const webUrlId = `${idPrefix}-web-url`
  const webHintId = `${idPrefix}-web-hint`
  const webErrId = `${idPrefix}-web-err`
  const marketUrlId = `${idPrefix}-market-url`
  const marketHintId = `${idPrefix}-market-hint`
  const marketErrId = `${idPrefix}-market-err`

  return (
    <section
      data-import-sources-panel=""
      aria-labelledby="onboarding-sources-heading"
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1.5">
        <span className="inline-flex rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{t.badge}</span>
        <h2 id="onboarding-sources-heading" ref={headingRef} tabIndex={-1} className="type-h2 text-ink">
          {t.heading}
        </h2>
        <p className="type-body text-ink-muted">{t.description}</p>
        <p data-source-reading-notice="" className="text-sm text-ink-muted">
          {t.readingNotice}{' '}
          <Link href="/onboarding/fact-review" className="ui-interactive inline-flex min-h-11 items-center font-medium text-brand underline">
            {t.readingNoticeLink}
          </Link>
        </p>
      </div>

      {/* RM33 · 选择要导入的自有版权内容范围 */}
      <fieldset data-rm-code={RM_IMPORT_SCOPE_CODE} className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
        <legend className="px-1 text-sm font-semibold text-ink">{t.rm33Legend}</legend>
        <p className="text-xs text-ink-muted">{t.rm33Help}</p>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {SCOPE_KEYS.map((scopeKey) => {
            const checkboxId = `${idPrefix}-scope-${scopeKey}`
            const checked = selectedScopes.includes(scopeKey)
            return (
              <label
                key={scopeKey}
                htmlFor={checkboxId}
                className="ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink hover:bg-surface-hover"
              >
                <input
                  id={checkboxId}
                  type="checkbox"
                  name="importContentScope"
                  value={scopeKey}
                  checked={checked}
                  onChange={() => toggleScope(scopeKey)}
                  className="h-4 w-4 shrink-0 accent-brand"
                />
                <span className="min-w-0 [overflow-wrap:anywhere]">{t.scopeItems[scopeKey]}</span>
              </label>
            )
          })}
        </div>
      </fieldset>

      {/* w3 四类来源类别切换 */}
      <div className="space-y-3">
        <p className="text-sm font-medium text-ink">{t.tabsLabel}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {IMPORT_SOURCE_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              data-source-kind-tab={kind}
              aria-pressed={activeKind === kind}
              onClick={() => switchKindTab(kind)}
              className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2 text-left text-sm font-medium text-ink hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
            >
              {t.kinds[kind]}
            </button>
          ))}
        </div>

        {activeKind === 'file' ? (
          <form
            method="POST"
            action="/api/onboarding/sources"
            data-source-form="file"
            aria-labelledby="onboarding-sources-heading"
            onSubmit={(e) => e.preventDefault()}
            className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <p className="text-sm font-medium text-ink">{t.fileForm.label}</p>
            <label
              htmlFor={fileInputId}
              className="ui-interactive flex min-h-11 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-[var(--radius-card)] border border-dashed border-line-strong bg-surface px-4 py-5 text-center hover:bg-surface-hover"
            >
              <input
                ref={fileInputRef}
                id={fileInputId}
                name="sourceFile"
                type="file"
                data-source-file-input="file"
                accept=".pdf,.xlsx,.xls,.csv,.doc,.docx,.jpg,.jpeg,.png,.webp"
                disabled={submitting}
                aria-invalid={fieldValidationError ? 'true' : 'false'}
                onChange={(e) => void handleFileSelection('file', e)}
                className="sr-only"
              />
              <span className="text-sm font-medium text-ink">{t.fileForm.dropTitle}</span>
              <span className="text-xs text-ink-muted">{t.fileForm.dropHint}</span>
            </label>
          </form>
        ) : null}

        {activeKind === 'website_url' ? (
          <form
            method="POST"
            action="/api/onboarding/sources"
            noValidate
            data-source-form="website_url"
            aria-labelledby="onboarding-sources-heading"
            onSubmit={(e) => void handleUrlSubmit('website_url', e)}
            className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <label htmlFor={webUrlId} className="block text-sm font-medium text-ink">
              {t.websiteForm.label}
            </label>
            <p id={webHintId} className="text-xs text-ink-muted">
              {t.websiteForm.hint}
            </p>
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <input
                ref={websiteUrlInputRef}
                id={webUrlId}
                name="websiteUrl"
                type="url"
                data-source-url-input="website_url"
                value={websiteUrlDraft}
                placeholder={t.websiteForm.placeholder}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="send"
                aria-invalid={fieldValidationError ? 'true' : 'false'}
                aria-describedby={fieldValidationError ? `${webHintId} ${webErrId}` : webHintId}
                onChange={(e) => {
                  setWebsiteUrlDraft(e.target.value)
                  if (fieldValidationError) setFieldValidationError(null)
                }}
                className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 text-base text-ink"
              />
              <Button type="submit" variant="default" data-source-submit="website_url" disabled={submitting} className="ui-press-primary min-h-11 shrink-0">
                {t.websiteForm.submit}
              </Button>
            </div>
            {fieldValidationError ? (
              <p id={webErrId} role="alert" className="text-xs font-medium text-danger">
                {fieldValidationError}
              </p>
            ) : null}
          </form>
        ) : null}

        {activeKind === 'marketplace_link' ? (
          <form
            method="POST"
            action="/api/onboarding/sources"
            noValidate
            data-source-form="marketplace_link"
            aria-labelledby="onboarding-sources-heading"
            onSubmit={(e) => void handleUrlSubmit('marketplace_link', e)}
            className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <label htmlFor={marketUrlId} className="block text-sm font-medium text-ink">
              {t.marketplaceForm.label}
            </label>
            <p id={marketHintId} className="text-xs text-ink-muted">
              {t.marketplaceForm.hint}
            </p>
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <input
                ref={marketplaceUrlInputRef}
                id={marketUrlId}
                name="marketplaceUrl"
                type="url"
                data-source-url-input="marketplace_link"
                value={marketplaceUrlDraft}
                placeholder={t.marketplaceForm.placeholder}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="send"
                aria-invalid={fieldValidationError ? 'true' : 'false'}
                aria-describedby={fieldValidationError ? `${marketHintId} ${marketErrId}` : marketHintId}
                onChange={(e) => {
                  setMarketplaceUrlDraft(e.target.value)
                  if (fieldValidationError) setFieldValidationError(null)
                }}
                className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 text-base text-ink"
              />
              <Button
                type="submit"
                variant="default"
                data-source-submit="marketplace_link"
                disabled={submitting}
                className="ui-press-primary min-h-11 shrink-0"
              >
                {t.marketplaceForm.submit}
              </Button>
            </div>
            {detectedMarketplacePlatform ? (
              <p className="text-xs font-medium text-brand">
                {detectedMarketplacePlatform === 'alibaba'
                  ? t.marketplaceForm.platformAlibaba
                  : detectedMarketplacePlatform === 'amazon'
                    ? t.marketplaceForm.platformAmazon
                    : t.marketplaceForm.platformOther}
              </p>
            ) : null}
            {fieldValidationError ? (
              <p id={marketErrId} role="alert" className="text-xs font-medium text-danger">
                {fieldValidationError}
              </p>
            ) : null}
          </form>
        ) : null}

        {activeKind === 'social_export' ? (
          <form
            method="POST"
            action="/api/onboarding/sources"
            data-source-form="social_export"
            aria-labelledby="onboarding-sources-heading"
            onSubmit={(e) => e.preventDefault()}
            className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <p className="text-sm font-medium text-ink">{t.socialForm.label}</p>
            <label
              htmlFor={socialInputId}
              className="ui-interactive flex min-h-11 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-[var(--radius-card)] border border-dashed border-line-strong bg-surface px-4 py-5 text-center hover:bg-surface-hover"
            >
              <input
                ref={socialInputRef}
                id={socialInputId}
                name="socialArchiveFile"
                type="file"
                data-source-file-input="social_export"
                accept=".zip,.json,.csv"
                disabled={submitting}
                aria-invalid={fieldValidationError ? 'true' : 'false'}
                onChange={(e) => void handleFileSelection('social_export', e)}
                className="sr-only"
              />
              <span className="text-sm font-medium text-ink">{t.socialForm.dropTitle}</span>
              <span className="text-xs text-ink-muted">{t.socialForm.dropHint}</span>
            </label>
          </form>
        ) : null}

        {(activeKind === 'file' || activeKind === 'social_export') && fieldValidationError ? (
          <p role="alert" className="text-xs font-medium text-danger">
            {fieldValidationError}
          </p>
        ) : null}
      </div>

      {/* 状态播报与错误横幅 */}
      {hasAnyUnwiredItem ? (
        <p
          role="status"
          data-source-unwired-notice=""
          data-sources-endpoint-state="unwired"
          className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3 text-xs font-medium text-warn [overflow-wrap:anywhere]"
        >
          {t.endpointUnwiredNotice}
        </p>
      ) : null}

      {dedupeNotice ? (
        <p
          role="status"
          data-dedupe-notice=""
          className="rounded-[var(--radius-control)] border border-brand/30 bg-brand-soft px-4 py-3 text-xs font-medium text-brand [overflow-wrap:anywhere]"
        >
          {dedupeNotice}
        </p>
      ) : null}

      {statusNotice ? (
        <p role="status" className="rounded-[var(--radius-control)] bg-canvas px-4 py-2.5 text-xs font-medium text-ink-muted [overflow-wrap:anywhere]">
          {statusNotice}
        </p>
      ) : null}

      {submitApiError || storageFull ? (
        <p
          role="alert"
          data-source-submit-alert=""
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-xs font-medium text-danger"
        >
          {storageFull ? storageFullText(locale, storageFull) : submitApiError ? t.submitError[submitApiError] : null}
          {storageFull ? <StorageSupportLink message={storageFullText(locale, storageFull)} locale={locale} /> : null}
        </p>
      ) : null}

      {retryError ? (
        <p
          role="alert"
          data-retry-alert=""
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-xs font-medium text-danger [overflow-wrap:anywhere]"
        >
          {retryError.displayRef}: {t.queue.retryErrors[retryError.reason]}
        </p>
      ) : null}

      {loadQueueError ? (
        <div
          role="alert"
          data-sources-load-alert=""
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          <span>{t.loadError}</span>
          <Button type="button" variant="outline" data-sources-action="reload" onClick={onReloadQueue} className="min-h-11">
            {t.reloadAction}
          </Button>
        </div>
      ) : null}

      {/* 任务队列与逐条异常恢复卡 */}
      <div data-source-queue="" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">{t.queue.heading}</h3>
          {loadingQueue ? <progress aria-label={t.queue.heading} className="h-2 w-24 accent-brand" /> : null}
        </div>

        {queueItems.length === 0 ? (
          <p data-source-queue-empty="" className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas p-4 text-sm text-ink-muted">
            {t.queue.empty}
          </p>
        ) : (
          <ul className="space-y-3">
            {queueItems.map((item) => {
              const sizeText = formatFileSizeShort(item.fileSizeBytes)
              const anomalyCode = item.anomalyCode
              const anomalyMeta = anomalyCode ? getSourceAnomalyMeta(anomalyCode) : null
              const anomalyCopy = anomalyCode ? t.anomalies[anomalyCode] : null
              const isRetrying = retryingRef === item.displayRef

              return (
                <li
                  key={item.displayRef}
                  data-source-item={item.displayRef}
                  data-source-kind={item.kind}
                  data-source-status={item.status}
                  data-source-persistence={item.persistenceMode}
                  data-source-anomaly={anomalyCode ?? ''}
                  className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded bg-surface px-2 py-0.5 font-mono font-semibold text-ink">{item.displayRef}</span>
                        <span className="rounded bg-surface-muted px-2 py-0.5 font-medium text-ink-muted">{t.kinds[item.kind]}</span>
                        <span className="tabular-nums text-ink-muted">
                          {t.queue.attemptPrefix}
                          {item.attempt}
                        </span>
                        {sizeText ? <span className="tabular-nums text-ink-subtle">{sizeText}</span> : null}
                        <span
                          className={`rounded-full px-2 py-0.5 font-medium ${
                            item.persistenceMode === 'backend_unwired' ? 'bg-warn-soft text-warn' : 'bg-surface text-ink-muted'
                          }`}
                        >
                          {item.persistenceMode === 'backend_unwired' ? t.queue.unwiredBadge : t.queue.persistedBadge}
                        </span>
                      </div>
                      <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{item.displayLabel}</p>
                      {item.scanRefused ? <p className="text-sm text-danger">{t.queue.scanRefused}</p> : null}
                      {item.factsProposed && !item.scanRefused ? (
                        <p data-source-facts={item.factsProposed} className="text-sm text-ink-muted">
                          {(item.virusScanned ? t.queue.factsProposedScanned : t.queue.factsProposed).replace('{count}', String(item.factsProposed))}{' '}
                          <Link href="/onboarding/fact-review" className="ui-interactive inline-flex min-h-11 items-center font-medium text-brand underline">
                            {t.queue.reviewFactsLink}
                          </Link>
                        </p>
                      ) : null}
                      {item.readCode && !item.scanRefused ? (
                        <p data-source-read-code={item.readCode} className="text-sm text-danger">
                          {t.queue.readCodes[item.readCode === 'ROWS_LEFT_OUT' && item.rowsLeftOut === 1 ? 'ROWS_LEFT_OUT_ONE' : item.readCode].replace(
                            '{count}',
                            String(item.rowsLeftOut),
                          )}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_BADGE_CLASS[item.status]}`}>
                        {t.queue.statuses[item.status]}
                      </span>

                      {item.status === 'failed' && !item.readCode ? (
                        <Button
                          type="button"
                          variant="outline"
                          data-source-action="retry"
                          disabled={isRetrying}
                          onClick={() => void handleRetrySource(item)}
                          className="ui-press-outline min-h-11"
                        >
                          {isRetrying ? t.queue.retryingAction : t.queue.retryAction}
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {anomalyCode && anomalyMeta && anomalyCopy ? (
                    <div
                      data-item-anomaly-card={anomalyCode}
                      role={anomalyMeta.severity === 'recovered' ? 'status' : 'alert'}
                      className={`space-y-2.5 rounded-[var(--radius-control)] border p-3.5 ${
                        anomalyMeta.severity === 'recovered' ? 'border-ok/30 bg-ok-soft text-ink' : 'border-warn/40 bg-warn-soft text-ink'
                      }`}
                    >
                      <div className="space-y-1 [overflow-wrap:anywhere]">
                        <span
                          className={`inline-flex rounded-full bg-surface px-2 py-0.5 text-xs font-semibold ${
                            anomalyMeta.severity === 'recovered' ? 'text-ok' : 'text-warn'
                          }`}
                        >
                          {anomalyCopy.badge}
                        </span>
                        <p className="text-sm font-semibold text-ink">{anomalyCopy.title}</p>
                        <p className="text-xs leading-relaxed text-ink-muted">{anomalyCopy.description}</p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {anomalyMeta.recovery.type === 'fact_review_link' ? (
                          <Link
                            href={anomalyMeta.recovery.href}
                            data-anomaly-recovery-action={anomalyCode}
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-xs font-semibold text-ink hover:bg-surface-hover"
                          >
                            {anomalyCopy.actionLabel}
                          </Link>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            data-anomaly-recovery-action={anomalyCode}
                            onClick={() => handleAnomalyRecoveryAction(anomalyCode, item)}
                            className="ui-press-outline min-h-11 bg-surface text-xs"
                          >
                            {anomalyCopy.actionLabel}
                          </Button>
                        )}

                        {anomalyCode === 'RM36' ? (
                          <Link
                            href="/settings/verification"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
                          >
                            {t.anomalies.RM36.secondaryLinkLabel}
                          </Link>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {/* RM34–RM41 + SOURCEFAIL 9 种异常恢复手册 */}
      <div data-anomaly-playbook="" className="space-y-3 border-t border-line pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">{t.anomalies.playbookHeading}</h3>
          <Button
            type="button"
            variant="outline"
            aria-expanded={playbookOpen}
            onClick={() => setPlaybookOpen((prev) => !prev)}
            className="ui-press-outline min-h-11 text-xs"
          >
            {playbookOpen ? t.anomalies.playbookToggleHide : t.anomalies.playbookToggleShow}
          </Button>
        </div>

        {playbookOpen ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {SOURCE_ANOMALY_CODES.map((code) => {
              const meta = getSourceAnomalyMeta(code)
              const cardCopy = t.anomalies[code]
              return (
                <div
                  key={code}
                  data-anomaly-guide-card={code}
                  className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                >
                  <div className="space-y-1 [overflow-wrap:anywhere]">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        meta.severity === 'recovered' ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'
                      }`}
                    >
                      {cardCopy.badge}
                    </span>
                    <p className="text-sm font-semibold text-ink">{cardCopy.title}</p>
                    <p className="text-xs leading-relaxed text-ink-muted">{cardCopy.description}</p>
                  </div>

                  {meta.recovery.type === 'fact_review_link' ? (
                    <Link
                      href={meta.recovery.href}
                      className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-center text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      {cardCopy.actionLabel}
                    </Link>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => handleAnomalyRecoveryAction(code)}
                      className="ui-press-outline min-h-11 w-full text-xs"
                    >
                      {cardCopy.actionLabel}
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        ) : null}
      </div>
    </section>
  )
}

function useMemoPlatform(draftUrl: string) {
  const normalized = normalizeImportSourceUrl(draftUrl)
  if (!normalized) return null
  return classifyMarketplacePlatform(normalized)
}
