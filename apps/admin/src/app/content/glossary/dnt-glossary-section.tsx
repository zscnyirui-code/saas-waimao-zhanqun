'use client'

import { isSiteLocale } from '@platform/core/locale'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  classifyGlossaryHttpError,
  type GlossaryHttpErrorKind,
  type GlossaryTermCategoryHint,
  type GlossaryTermItem,
  type GlossaryValidationErrorCode,
  getSupportedGlossaryLocales,
  inferGlossaryTermCategory,
  parseGlossaryBatchResponse,
  parseGlossaryWriteResponse,
  validateAndBuildGlossaryLockPayload,
  validateAndBuildGlossaryUnlockPayload,
} from './glossary-parsejobs-model'
import type zhMessages from './messages.zh-CN.json'

export type GlossaryWorkbenchMessages = typeof zhMessages
type CategoryFilter = 'all' | GlossaryTermCategoryHint

export interface DntGlossarySectionProps {
  readonly canWrite?: boolean
  readonly copy: GlossaryWorkbenchMessages
  readonly defaultSourceLocale?: string
  readonly defaultTargetLocale?: string
}

export function DntGlossarySection({ canWrite = true, copy, defaultSourceLocale = 'zh-CN', defaultTargetLocale = 'en' }: DntGlossarySectionProps) {
  const uid = useId()
  const headingId = `${uid}-dnt-heading`
  const sourceSelectId = `${uid}-source-locale`
  const targetSelectId = `${uid}-target-locale`
  const addFormHeadingId = `${uid}-add-form-heading`
  const addTermInputId = `${uid}-new-term`
  const addTermHintId = `${uid}-new-term-hint`
  const addTermErrorId = `${uid}-new-term-error`
  const filterInputId = `${uid}-filter-query`
  const unlockInputId = `${uid}-unlock-target`
  const unlockHintId = `${uid}-unlock-hint`
  const unlockErrorId = `${uid}-unlock-error`

  const supportedLocales = getSupportedGlossaryLocales()
  const [sourceLocale, setSourceLocale] = useState<string>(() => (isSiteLocale(defaultSourceLocale) ? defaultSourceLocale : 'zh-CN'))
  const [targetLocale, setTargetLocale] = useState<string>(() => (isSiteLocale(defaultTargetLocale) ? defaultTargetLocale : 'en'))

  const [items, setItems] = useState<readonly GlossaryTermItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadPhase, setLoadPhase] = useState<'idle' | 'loading' | 'loading_more' | 'ready' | 'error'>('idle')
  const [loadErrorKind, setLoadErrorKind] = useState<GlossaryHttpErrorKind | null>(null)
  const [failedAppendCursor, setFailedAppendCursor] = useState<string | null>(null)

  const [newTermInput, setNewTermInput] = useState<string>('')
  const [addValidationError, setAddValidationError] = useState<{
    readonly code: GlossaryValidationErrorCode
    readonly matchedTerm?: string
  } | null>(null)
  const [writeErrorKind, setWriteErrorKind] = useState<GlossaryHttpErrorKind | null>(null)
  const [statusAnnouncement, setStatusAnnouncement] = useState<string | null>(null)
  const [isLocking, setIsLocking] = useState<boolean>(false)

  const [filterQuery, setFilterQuery] = useState<string>('')
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all')

  const [unlockingItemId, setUnlockingItemId] = useState<string | null>(null)
  const [replacementTargetInput, setReplacementTargetInput] = useState<string>('')
  const [unlockValidationError, setUnlockValidationError] = useState<GlossaryValidationErrorCode | null>(null)
  const [isUnlocking, setIsUnlocking] = useState<boolean>(false)

  const abortRef = useRef<AbortController | null>(null)
  const reqSeqRef = useRef<number>(0)
  const mountedRef = useRef<boolean>(true)
  const newTermInputRef = useRef<HTMLInputElement>(null)
  const replacementInputRef = useRef<HTMLInputElement>(null)

  const isSameLocale = sourceLocale !== '' && sourceLocale === targetLocale
  const isValidPair = isSiteLocale(sourceLocale) && isSiteLocale(targetLocale) && !isSameLocale

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  const resolveLocaleLabel = (code: string): string => {
    const names = copy.localeNames as Record<string, string>
    return names[code] ?? code
  }

  const loadGlossaryBatch = useCallback(
    async (opts: { readonly source: string; readonly target: string; readonly after: string | null; readonly append: boolean }) => {
      if (!isSiteLocale(opts.source) || !isSiteLocale(opts.target) || opts.source === opts.target) {
        abortRef.current?.abort()
        abortRef.current = null
        setItems([])
        setNextCursor(null)
        setLoadPhase('idle')
        setLoadErrorKind(null)
        return
      }

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const seq = ++reqSeqRef.current

      setLoadPhase(opts.append ? 'loading_more' : 'loading')
      setLoadErrorKind(null)
      setFailedAppendCursor(null)

      const params = new URLSearchParams({
        sourceLocale: opts.source,
        targetLocale: opts.target,
      })
      if (opts.after) {
        params.set('after', opts.after)
      }

      try {
        const res = await fetch(`/api/glossary/do-not-translate?${params.toString()}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!mountedRef.current || controller.signal.aborted || seq !== reqSeqRef.current) return

        if (!res.ok) {
          const errKind = classifyGlossaryHttpError(res.status)
          if (errKind === 'unauthenticated' || errKind === 'forbidden') {
            setItems([])
            setNextCursor(null)
          } else if (opts.append) {
            setFailedAppendCursor(opts.after)
          }
          setLoadErrorKind(errKind)
          setLoadPhase('error')
          return
        }

        const raw: unknown = await res.json().catch(() => null)
        if (!mountedRef.current || controller.signal.aborted || seq !== reqSeqRef.current) return

        const batch = parseGlossaryBatchResponse(raw, opts.after)
        if (!batch) {
          if (opts.append) setFailedAppendCursor(opts.after)
          setLoadErrorKind('external_unavailable')
          setLoadPhase('error')
          return
        }

        setItems((prev) => (opts.append ? [...prev, ...batch.items] : batch.items))
        setNextCursor(batch.nextCursor)
        setLoadPhase('ready')
      } catch {
        if (!mountedRef.current || controller.signal.aborted || seq !== reqSeqRef.current) return
        if (opts.append) setFailedAppendCursor(opts.after)
        setLoadErrorKind('external_unavailable')
        setLoadPhase('error')
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
        }
      }
    },
    [],
  )

  useEffect(() => {
    setUnlockingItemId(null)
    setReplacementTargetInput('')
    setUnlockValidationError(null)
    setAddValidationError(null)
    setWriteErrorKind(null)
    setStatusAnnouncement(null)

    if (!isSiteLocale(sourceLocale) || !isSiteLocale(targetLocale) || sourceLocale === targetLocale) {
      abortRef.current?.abort()
      abortRef.current = null
      setItems([])
      setNextCursor(null)
      setLoadPhase('idle')
      setLoadErrorKind(null)
      return
    }

    void loadGlossaryBatch({ source: sourceLocale, target: targetLocale, after: null, append: false })
  }, [sourceLocale, targetLocale, loadGlossaryBatch])

  const handleSwapLocales = () => {
    if (!sourceLocale && !targetLocale) return
    const prevSource = sourceLocale
    const prevTarget = targetLocale
    setSourceLocale(prevTarget)
    setTargetLocale(prevSource)
  }

  const handleAddTermSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (isLocking) return

    setWriteErrorKind(null)
    setStatusAnnouncement(null)

    const validation = validateAndBuildGlossaryLockPayload({
      sourceLocale,
      targetLocale,
      rawSourceTerm: newTermInput,
      existingItems: items,
    })

    if (!validation.ok) {
      setAddValidationError({ code: validation.errorCode, matchedTerm: validation.matchedTerm })
      newTermInputRef.current?.focus()
      return
    }

    setAddValidationError(null)
    setIsLocking(true)

    try {
      const res = await fetch('/api/glossary/do-not-translate', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validation.payload),
      })
      if (!mountedRef.current) return

      if (!res.ok) {
        setWriteErrorKind(classifyGlossaryHttpError(res.status))
        return
      }

      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current) return
      const parsed = parseGlossaryWriteResponse(raw)
      if (!parsed) {
        setWriteErrorKind('external_unavailable')
        return
      }

      setNewTermInput('')
      setStatusAnnouncement(`${parsed.changed ? copy.glossary.statusLockedAdded : copy.glossary.statusLockedUnchanged}${validation.payload.sourceTerm}`)
      await loadGlossaryBatch({ source: sourceLocale, target: targetLocale, after: null, append: false })
    } catch {
      if (mountedRef.current) {
        setWriteErrorKind('external_unavailable')
      }
    } finally {
      if (mountedRef.current) {
        setIsLocking(false)
      }
    }
  }

  const handleOpenUnlock = (item: GlossaryTermItem) => {
    setUnlockingItemId(item.id)
    setReplacementTargetInput('')
    setUnlockValidationError(null)
    setWriteErrorKind(null)
    setStatusAnnouncement(null)
  }

  const handleCancelUnlock = () => {
    setUnlockingItemId(null)
    setReplacementTargetInput('')
    setUnlockValidationError(null)
  }

  const handleUnlockSubmit = async (event: FormEvent<HTMLFormElement>, item: GlossaryTermItem) => {
    event.preventDefault()
    if (isUnlocking) return

    setWriteErrorKind(null)
    setStatusAnnouncement(null)

    const validation = validateAndBuildGlossaryUnlockPayload({
      sourceLocale,
      targetLocale,
      exactStoredSourceTerm: item.sourceTerm,
      rawReplacementTarget: replacementTargetInput,
    })

    if (!validation.ok) {
      setUnlockValidationError(validation.errorCode)
      replacementInputRef.current?.focus()
      return
    }

    setUnlockValidationError(null)
    setIsUnlocking(true)

    try {
      const res = await fetch('/api/glossary/do-not-translate', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validation.payload),
      })
      if (!mountedRef.current) return

      if (!res.ok) {
        setWriteErrorKind(classifyGlossaryHttpError(res.status))
        return
      }

      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current) return
      const parsed = parseGlossaryWriteResponse(raw)
      if (!parsed) {
        setWriteErrorKind('external_unavailable')
        return
      }

      setUnlockingItemId(null)
      setReplacementTargetInput('')
      setStatusAnnouncement(`${copy.glossary.statusUnlocked}${validation.payload.target}`)
      await loadGlossaryBatch({ source: sourceLocale, target: targetLocale, after: null, append: false })
    } catch {
      if (mountedRef.current) {
        setWriteErrorKind('external_unavailable')
      }
    } finally {
      if (mountedRef.current) {
        setIsUnlocking(false)
      }
    }
  }

  const filteredItems = useMemo(() => {
    const keyword = filterQuery.trim().toLowerCase()
    return items.filter((item) => {
      const category = inferGlossaryTermCategory(item.sourceTerm)
      if (categoryFilter !== 'all' && category !== categoryFilter) return false
      if (keyword && !item.sourceTerm.toLowerCase().includes(keyword)) return false
      return true
    })
  }, [items, filterQuery, categoryFilter])

  const renderAddValidationMessage = (): string => {
    if (!addValidationError) return ''
    const base = copy.glossary.validation[addValidationError.code]
    return addValidationError.matchedTerm ? `${base}${addValidationError.matchedTerm}` : base
  }

  const renderHttpErrorText = (kind: GlossaryHttpErrorKind): string => {
    if (kind === 'unauthenticated') return copy.glossary.errors.unauthenticated
    if (kind === 'forbidden') return copy.glossary.errors.forbidden
    if (kind === 'invalid_input') return copy.glossary.errors.invalid_input
    return copy.glossary.errors.external_unavailable
  }

  const categoryBadgeClass = (cat: GlossaryTermCategoryHint): string => {
    if (cat === 'certification') {
      return 'inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok'
    }
    if (cat === 'sku') {
      return 'inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-info/30 bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info'
    }
    return 'inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-brand/25 bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand'
  }

  const isLoadingAny = loadPhase === 'loading' || loadPhase === 'loading_more'

  return (
    <section
      data-section="dnt-glossary"
      aria-labelledby={headingId}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id={headingId} className="type-h2 text-ink">
          {copy.glossary.heading}
        </h2>
        <p className="type-body text-ink-muted">{copy.glossary.description}</p>
      </div>

      {/* 语言对选择器 */}
      <fieldset className="grid min-w-0 gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] sm:items-end">
        <legend className="px-1 text-sm font-medium text-ink">{copy.glossary.pairLegend}</legend>

        <div className="min-w-0 space-y-1">
          <label htmlFor={sourceSelectId} className="block text-sm font-medium text-ink">
            {copy.glossary.sourceLocaleLabel}
          </label>
          <select
            id={sourceSelectId}
            name="sourceLocale"
            data-glossary-control="source-locale"
            value={sourceLocale}
            onChange={(e) => setSourceLocale(e.currentTarget.value)}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
          >
            {supportedLocales.map((code) => (
              <option key={code} value={code}>
                {resolveLocaleLabel(code)}
              </option>
            ))}
          </select>
        </div>

        <Button type="button" variant="outline" data-glossary-action="swap-locales" className="min-h-11" onClick={handleSwapLocales}>
          {copy.glossary.swapLocalesBtn}
        </Button>

        <div className="min-w-0 space-y-1">
          <label htmlFor={targetSelectId} className="block text-sm font-medium text-ink">
            {copy.glossary.targetLocaleLabel}
          </label>
          <select
            id={targetSelectId}
            name="targetLocale"
            data-glossary-control="target-locale"
            value={targetLocale}
            onChange={(e) => setTargetLocale(e.currentTarget.value)}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
          >
            {supportedLocales.map((code) => (
              <option key={code} value={code}>
                {resolveLocaleLabel(code)}
              </option>
            ))}
          </select>
        </div>

        <Button
          type="button"
          variant="outline"
          data-glossary-action="reload-terms"
          className="min-h-11"
          disabled={!isValidPair || isLoadingAny}
          onClick={() => void loadGlossaryBatch({ source: sourceLocale, target: targetLocale, after: null, append: false })}
        >
          {copy.glossary.reloadBtn}
        </Button>
      </fieldset>

      {isSameLocale ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-4 py-3 text-sm text-warn">
          {copy.glossary.sameLocaleNotice}
        </p>
      ) : null}

      {/* 新增受保护禁译词表单 */}
      {canWrite ? (
        <form
          data-glossary-form="add-term"
          aria-labelledby={addFormHeadingId}
          noValidate
          onSubmit={(e) => void handleAddTermSubmit(e)}
          className="space-y-3 rounded-[var(--radius-control)] border border-line p-4"
        >
          <h3 id={addFormHeadingId} className="type-h3 text-ink">
            {copy.glossary.addFormHeading}
          </h3>

          <div className="space-y-1.5">
            <label htmlFor={addTermInputId} className="block text-sm font-medium text-ink">
              {copy.glossary.addTermLabel}
            </label>
            <p id={addTermHintId} className="text-xs text-ink-muted">
              {copy.glossary.addTermHint}
            </p>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start">
              <input
                ref={newTermInputRef}
                id={addTermInputId}
                name="sourceTerm"
                type="text"
                data-glossary-control="new-term"
                value={newTermInput}
                placeholder={copy.glossary.addTermPlaceholder}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={addValidationError ? 'true' : 'false'}
                aria-describedby={addValidationError ? `${addTermHintId} ${addTermErrorId}` : addTermHintId}
                onChange={(e) => {
                  setNewTermInput(e.currentTarget.value)
                  if (addValidationError) setAddValidationError(null)
                }}
                className="ui-interactive min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
              <Button
                type="submit"
                data-glossary-action="lock-term"
                className="min-h-11 shrink-0"
                disabled={!isValidPair || isLocking}
                aria-busy={isLocking || undefined}
              >
                {isLocking ? copy.glossary.addingTermBtn : copy.glossary.addTermBtn}
              </Button>
            </div>
            {addValidationError ? (
              <p id={addTermErrorId} role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-sm text-danger">
                {renderAddValidationMessage()}
              </p>
            ) : null}
          </div>
        </form>
      ) : (
        <p data-role-note="" className="type-body text-ink-muted">
          {copy.glossary.readOnlyNote}
        </p>
      )}

      {/* 状态回执与接口错误反馈 */}
      {statusAnnouncement ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-2.5 text-sm text-ok">
          {statusAnnouncement}
        </p>
      ) : null}

      {writeErrorKind ? (
        <div role="alert" className="space-y-2 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-3 text-sm text-danger">
          <p>{renderHttpErrorText(writeErrorKind)}</p>
          {writeErrorKind === 'unauthenticated' ? (
            <a
              href="/login"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.glossary.errors.signInCta}
            </a>
          ) : null}
        </div>
      ) : null}

      {/* 检索与分类筛选 */}
      <div className="space-y-3">
        <div className="space-y-1">
          <label htmlFor={filterInputId} className="block text-sm font-medium text-ink">
            {copy.glossary.filterLabel}
          </label>
          <input
            id={filterInputId}
            name="filterQuery"
            type="search"
            data-glossary-control="filter-query"
            value={filterQuery}
            placeholder={copy.glossary.filterPlaceholder}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setFilterQuery(e.currentTarget.value)}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
        </div>

        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="sr-only">{copy.glossary.categoryFilterGroup}</legend>
          {(['all', 'brand', 'sku', 'certification'] as const).map((cat) => {
            const active = categoryFilter === cat
            return (
              <button
                key={cat}
                type="button"
                data-glossary-category-filter={cat}
                aria-pressed={active}
                onClick={() => setCategoryFilter(cat)}
                className={
                  active
                    ? 'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border border-brand bg-brand-soft px-3.5 text-xs font-semibold text-brand'
                    : 'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover'
                }
              >
                {copy.glossary.categories[cat]}
              </button>
            )
          })}
        </fieldset>
      </div>

      {/* 读取错误面板 */}
      {loadPhase === 'error' && loadErrorKind ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-4 text-sm text-ink">
          <p className="font-medium text-danger">{renderHttpErrorText(loadErrorKind)}</p>
          <div className="flex flex-wrap items-center gap-2">
            {loadErrorKind === 'unauthenticated' ? (
              <a
                href="/login"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.glossary.errors.signInCta}
              </a>
            ) : loadErrorKind !== 'forbidden' ? (
              <Button
                type="button"
                variant="outline"
                data-glossary-action="retry-load"
                className="min-h-11"
                onClick={() =>
                  void loadGlossaryBatch({
                    source: sourceLocale,
                    target: targetLocale,
                    after: failedAppendCursor,
                    append: failedAppendCursor !== null,
                  })
                }
              >
                {copy.glossary.errors.retryLoadCta}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 词条计数与列表 */}
      {loadPhase === 'loading' && items.length === 0 ? <p className="text-sm text-ink-muted">{copy.glossary.loading}</p> : null}

      {items.length > 0 ? (
        <div className="space-y-3">
          <p className="text-xs font-medium text-ink-muted">
            {copy.glossary.countSummaryPrefix}
            <span className="tabular-nums text-ink">{items.length}</span>
            {copy.glossary.countSummarySuffix}
          </p>

          {filteredItems.length === 0 ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-4 text-sm text-ink-muted">
              {copy.glossary.filteredEmpty}
            </p>
          ) : (
            <ul data-glossary-list="" aria-label={copy.glossary.heading} className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
              {filteredItems.map((item, rowIndex) => {
                const category = inferGlossaryTermCategory(item.sourceTerm)
                const isRowUnlocking = unlockingItemId === item.id
                return (
                  <li key={item.id} data-glossary-row={rowIndex} className="space-y-3 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
                        <bdi lang={sourceLocale} dir="auto" translate="no" className="whitespace-pre-wrap font-medium text-ink [overflow-wrap:anywhere]">
                          {item.sourceTerm}
                        </bdi>
                        <span data-glossary-category-badge={category} className={categoryBadgeClass(category)}>
                          {copy.glossary.categories[category]}
                        </span>
                      </div>

                      {canWrite && !isRowUnlocking ? (
                        <Button
                          type="button"
                          variant="outline"
                          data-glossary-action="open-unlock"
                          data-glossary-index={rowIndex}
                          className="min-h-11 shrink-0"
                          onClick={() => handleOpenUnlock(item)}
                        >
                          {copy.glossary.unlockOpenBtn}
                        </Button>
                      ) : null}
                    </div>

                    {isRowUnlocking ? (
                      <form
                        data-glossary-form="unlock-term"
                        noValidate
                        onSubmit={(e) => void handleUnlockSubmit(e, item)}
                        className="space-y-2.5 rounded-[var(--radius-control)] border border-line-strong bg-surface-muted p-3.5"
                      >
                        <p className="text-sm font-medium text-ink">{copy.glossary.unlockFormTitle}</p>
                        <div className="space-y-1">
                          <label htmlFor={unlockInputId} className="block text-xs font-medium text-ink">
                            {copy.glossary.unlockTargetLabel}
                          </label>
                          <p id={unlockHintId} className="text-xs text-ink-muted">
                            {copy.glossary.unlockTargetHint}
                          </p>
                          <input
                            ref={replacementInputRef}
                            id={unlockInputId}
                            name="replacementTarget"
                            type="text"
                            data-glossary-control="replacement-target"
                            value={replacementTargetInput}
                            placeholder={copy.glossary.unlockTargetPlaceholder}
                            autoComplete="off"
                            aria-invalid={unlockValidationError ? 'true' : 'false'}
                            aria-describedby={unlockValidationError ? `${unlockHintId} ${unlockErrorId}` : unlockHintId}
                            onChange={(e) => {
                              setReplacementTargetInput(e.currentTarget.value)
                              if (unlockValidationError) setUnlockValidationError(null)
                            }}
                            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                          />
                          {unlockValidationError ? (
                            <p id={unlockErrorId} role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                              {copy.glossary.validation[unlockValidationError]}
                            </p>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="submit"
                            data-glossary-action="confirm-unlock"
                            className="min-h-11"
                            disabled={isUnlocking}
                            aria-busy={isUnlocking || undefined}
                          >
                            {isUnlocking ? copy.glossary.unlockSavingBtn : copy.glossary.unlockConfirmBtn}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            data-glossary-action="cancel-unlock"
                            className="min-h-11"
                            disabled={isUnlocking}
                            onClick={handleCancelUnlock}
                          >
                            {copy.glossary.unlockCancelBtn}
                          </Button>
                        </div>
                      </form>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : loadPhase === 'ready' && isValidPair ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-5 text-sm text-ink-muted">{copy.glossary.emptyPair}</p>
      ) : null}

      {nextCursor ? (
        <div>
          <Button
            type="button"
            variant="outline"
            data-glossary-action="load-more"
            className="min-h-11"
            disabled={isLoadingAny}
            aria-busy={loadPhase === 'loading_more' || undefined}
            onClick={() => void loadGlossaryBatch({ source: sourceLocale, target: targetLocale, after: nextCursor, append: true })}
          >
            {loadPhase === 'loading_more' ? copy.glossary.loadingMoreBtn : copy.glossary.loadMoreBtn}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
