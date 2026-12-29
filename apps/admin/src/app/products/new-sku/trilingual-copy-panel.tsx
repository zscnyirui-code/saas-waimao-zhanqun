'use client'

import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useRef, useState } from 'react'
import { AiCheckTick } from '@/components/ai/ai-check-tick'
import { aiHttpRefusal, forgetAiAnswer, MeteredTextBox } from '@/components/ai/metered-text-box'
import { Button } from '@/components/ui/button'
import type { MeteredTextStatus } from '@/lib/ai-types'
import type { ProductText, ProductTextResult, TranslationStatus } from '@/server/ai-product-text'
import zhCopy from './messages.zh-CN.json'
import {
  fromCopyApiSnapshot,
  type NormalizedProductAssetLink,
  normalizeProductAssetLinks,
  type ProductLocaleCopyApiSnapshot,
  type ProductLocaleCopyDraft,
  sanitizeDisplayText,
  TRILINGUAL_LOCALES,
  type TrilingualLocale,
  toCopyApiSnapshot,
} from './new-sku-model'

type Messages = typeof zhCopy

export interface SelectableProductTarget {
  readonly productRef: string
  readonly rawProductId: string
  readonly skuLabel: string
  readonly nameLabel: string
}

export interface TrilingualCopyPanelProps {
  readonly copy: Messages
  readonly products: readonly SelectableProductTarget[]
  readonly selectedProductRef: string
  readonly onSelectProductRef: (productRef: string) => void
  readonly onMainAssetConfirmedChange?: (confirmed: boolean) => void
  /** false: the role may not edit product texts; the server refuses the write either way */
  readonly canEdit?: boolean
}

function buildInitialDraftMap(): Record<TrilingualLocale, ProductLocaleCopyDraft> {
  return {
    en: fromCopyApiSnapshot('en', null),
    'zh-CN': fromCopyApiSnapshot('zh-CN', null),
    'zh-TW': fromCopyApiSnapshot('zh-TW', null),
  }
}

function buildInitialBaselineMap(): Record<TrilingualLocale, ProductLocaleCopyApiSnapshot | null> {
  return {
    en: null,
    'zh-CN': null,
    'zh-TW': null,
  }
}

export function TrilingualCopyPanel({
  copy,
  products,
  selectedProductRef,
  onSelectProductRef,
  onMainAssetConfirmedChange,
  canEdit = true,
}: TrilingualCopyPanelProps) {
  const [activeCopyLocale, setActiveCopyLocale] = useState<TrilingualLocale>('en')
  const [draftsByLocale, setDraftsByLocale] = useState<Record<TrilingualLocale, ProductLocaleCopyDraft>>(buildInitialDraftMap)
  const [baselinesByLocale, setBaselinesByLocale] = useState<Record<TrilingualLocale, ProductLocaleCopyApiSnapshot | null>>(buildInitialBaselineMap)

  const [titleErrorByLocale, setTitleErrorByLocale] = useState<Partial<Record<TrilingualLocale, boolean>>>({})
  const [savedReceiptLocale, setSavedReceiptLocale] = useState<TrilingualLocale | null>(null)
  const [saveDegradedByLocale, setSaveDegradedByLocale] = useState<Partial<Record<TrilingualLocale, boolean>>>({})
  const [conflictByLocale, setConflictByLocale] = useState<Partial<Record<TrilingualLocale, boolean>>>({})
  /** the role may not read product texts at all */
  const [noAccess, setNoAccess] = useState(false)
  const [loadErrorByLocale, setLoadErrorByLocale] = useState<Partial<Record<TrilingualLocale, boolean>>>({})
  const [aiManualDegradedByLocale, setAiManualDegradedByLocale] = useState<Partial<Record<TrilingualLocale, boolean>>>({})

  const [savingCopy, setSavingCopy] = useState(false)
  const [draftStatus, setDraftStatus] = useState<MeteredTextStatus | { state: 'no_role' | 'unreadable' } | null>(null)
  const [translation, setTranslation] = useState<TranslationStatus | null>(null)
  /** model text waiting for the member to take it over text already in this language's boxes */
  const [aiOffers, setAiOffers] = useState<Partial<Record<TrilingualLocale, ProductLocaleCopyDraft | null>>>({})
  const aiOffer = aiOffers[activeCopyLocale] ?? null
  const setOffer = (locale: TrilingualLocale, offer: ProductLocaleCopyDraft | null) => setAiOffers((prev) => ({ ...prev, [locale]: offer }))
  // languages whose boxes hold model text not yet saved, and the member's tick on each
  const [aiMade, setAiMade] = useState<Partial<Record<TrilingualLocale, boolean>>>({})
  const [aiChecked, setAiChecked] = useState<Partial<Record<TrilingualLocale, boolean>>>({})
  const [saveForbidden, setSaveForbidden] = useState(false)
  // bumped after a save: the saved source and the estimate may have changed
  const [aiTick, setAiTick] = useState(0)

  const [assetItems, setAssetItems] = useState<readonly NormalizedProductAssetLink[]>([])
  const [assetsLoading, setAssetsLoading] = useState(false)
  const [assetsDegraded, setAssetsDegraded] = useState(false)
  const [assetsReloadTick, setAssetsReloadTick] = useState(0)

  const tabButtonRefs = useRef<Record<TrilingualLocale, HTMLButtonElement | null>>({
    en: null,
    'zh-CN': null,
    'zh-TW': null,
  })

  const activeTarget = products.find((p) => p.productRef === selectedProductRef) ?? null
  const rawProductId = activeTarget?.rawProductId ?? null

  const loadAllCopyForProduct = useCallback(async (productId: string, signal: AbortSignal) => {
    const nextDrafts = buildInitialDraftMap()
    const nextBaselines = buildInitialBaselineMap()
    const nextLoadErrors: Partial<Record<TrilingualLocale, boolean>> = {}
    const unticked: Partial<Record<TrilingualLocale, boolean>> = {}

    await Promise.all(
      TRILINGUAL_LOCALES.map(async (loc) => {
        try {
          const res = await fetch(`/api/merchant/products/${encodeURIComponent(productId)}/copy/${encodeURIComponent(loc)}`, {
            method: 'GET',
            cache: 'no-store',
            signal,
          })
          if (!res.ok) {
            if (res.status === 403) setNoAccess(true)
            if (res.status !== 404 && res.status !== 501) {
              nextLoadErrors[loc] = true
            }
            return
          }
          const payload = (await res.json()) as { copy?: ProductLocaleCopyApiSnapshot | null; needsAiCheck?: boolean }
          if (payload.needsAiCheck) unticked[loc] = true
          const snap = payload.copy ?? null
          nextBaselines[loc] = snap
          nextDrafts[loc] = fromCopyApiSnapshot(loc, snap)
        } catch {
          if (!signal.aborted) {
            nextLoadErrors[loc] = true
          }
        }
      }),
    )

    if (signal.aborted) return
    setBaselinesByLocale(nextBaselines)
    setDraftsByLocale(nextDrafts)
    setLoadErrorByLocale(nextLoadErrors)
    setSavedReceiptLocale(null)
    setSaveDegradedByLocale({})
    setConflictByLocale({})
    setAiManualDegradedByLocale({})
    setTitleErrorByLocale({})
    setAiMade(unticked)
    setAiChecked({})
    setAiOffers({})
  }, [])

  useEffect(() => {
    if (!rawProductId) {
      setBaselinesByLocale(buildInitialBaselineMap())
      setAssetItems([])
      setAssetsDegraded(false)
      return
    }
    const controller = new AbortController()
    void loadAllCopyForProduct(rawProductId, controller.signal)
    return () => controller.abort()
  }, [rawProductId, loadAllCopyForProduct])

  // biome-ignore lint/correctness/useExhaustiveDependencies: assetsReloadTick 用于显式触发刷新按钮重新请求
  useEffect(() => {
    if (!rawProductId) {
      setAssetItems([])
      setAssetsLoading(false)
      setAssetsDegraded(false)
      return
    }
    const controller = new AbortController()
    setAssetsLoading(true)
    setAssetsDegraded(false)

    void fetch(`/api/merchant/products/${encodeURIComponent(rawProductId)}/assets`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          if (!controller.signal.aborted) {
            setAssetItems([])
            setAssetsDegraded(true)
          }
          return
        }
        const payload: unknown = await res.json()
        if (controller.signal.aborted) return
        const normalized = normalizeProductAssetLinks(payload)
        setAssetItems(normalized.items)
        onMainAssetConfirmedChange?.(normalized.hasConfirmedMainAsset)
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAssetItems([])
          setAssetsDegraded(true)
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setAssetsLoading(false)
        }
      })

    return () => controller.abort()
  }, [rawProductId, assetsReloadTick, onMainAssetConfirmedChange])

  const noRole = !canEdit || saveForbidden || draftStatus?.state === 'no_role'
  const currentDraft = draftsByLocale[activeCopyLocale]
  const currentBaseline = baselinesByLocale[activeCopyLocale]

  // read when the model answers: the member may have typed while it wrote
  const draftsRef = useRef(draftsByLocale)
  draftsRef.current = draftsByLocale

  const aiPath = useCallback(
    (locale: TrilingualLocale, kind: 'ai-draft' | 'ai-translate') =>
      `/api/merchant/products/${encodeURIComponent(rawProductId ?? '')}/copy/${encodeURIComponent(locale)}/${kind}`,
    [rawProductId],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: aiTick re-reads after a save
  useEffect(() => {
    setDraftStatus(null)
    setTranslation(null)
    if (!rawProductId) return
    const controller = new AbortController()
    const read = async <T,>(kind: 'ai-draft' | 'ai-translate') => {
      try {
        const res = await fetch(aiPath(activeCopyLocale, kind), { cache: 'no-store', signal: controller.signal })
        if (res.ok) return { body: (await res.json()) as T }
        // 404/501: this server has no such reading; the button stays and the request itself answers
        return { off: res.status === 403 ? ('no_role' as const) : res.status === 404 || res.status === 501 ? null : ('unreadable' as const) }
      } catch {
        return { off: 'unreadable' as const }
      }
    }
    void read<{ status?: MeteredTextStatus }>('ai-draft').then((r) => {
      if (!controller.signal.aborted)
        setDraftStatus('body' in r ? (typeof r.body?.status === 'object' ? r.body.status : null) : r.off ? { state: r.off } : null)
    })
    void read<TranslationStatus>('ai-translate').then((r) => {
      if (!controller.signal.aborted) setTranslation('body' in r && r.body?.sourceLocale ? r.body : null)
    })
    return () => controller.abort()
  }, [rawProductId, activeCopyLocale, aiTick, aiPath])

  // nothing of the offered text is used: saving asks for no tick, and it is not offered again
  const keepMine = (locale: TrilingualLocale) => {
    setOffer(locale, null)
    for (const kind of ['ai-draft', 'ai-translate'] as const) forgetAiAnswer(aiKey(kind, locale))
    // the boxes already hold model text: what is kept is that text, and it still takes the tick
    if (aiMade[locale]) return
    void fetch(aiPath(locale, 'ai-draft'), { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => null)
  }

  const putModelText = (next: ProductLocaleCopyDraft) => {
    setDraftsByLocale((prev) => ({ ...prev, [next.locale]: next }))
    setTitleErrorByLocale((prev) => ({ ...prev, [next.locale]: false }))
    setSavedReceiptLocale(null)
    setOffer(next.locale, null)
    setAiMade((prev) => ({ ...prev, [next.locale]: true }))
    setAiChecked((prev) => ({ ...prev, [next.locale]: false }))
  }

  const updateCurrentDraft = (patch: Partial<Omit<ProductLocaleCopyDraft, 'locale'>>): void => {
    setDraftsByLocale((prev) => ({
      ...prev,
      [activeCopyLocale]: {
        ...prev[activeCopyLocale],
        ...patch,
      },
    }))
    if (typeof patch.title === 'string' && patch.title.trim().length > 0) {
      setTitleErrorByLocale((prev) => ({ ...prev, [activeCopyLocale]: false }))
    }
    setSavedReceiptLocale(null)
    setSaveDegradedByLocale((prev) => ({ ...prev, [activeCopyLocale]: false }))
    setConflictByLocale((prev) => ({ ...prev, [activeCopyLocale]: false }))
  }

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % TRILINGUAL_LOCALES.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + TRILINGUAL_LOCALES.length) % TRILINGUAL_LOCALES.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = TRILINGUAL_LOCALES.length - 1
    }

    if (nextIndex !== null) {
      event.preventDefault()
      const nextLoc = TRILINGUAL_LOCALES[nextIndex] ?? 'en'
      setActiveCopyLocale(nextLoc)
      tabButtonRefs.current[nextLoc]?.focus()
    }
  }

  const aiKey = (kind: 'ai-draft' | 'ai-translate', locale: TrilingualLocale) => `ai:${kind}:${rawProductId}:${locale}`

  /** Model text goes into empty boxes; over text the member has, it waits to be taken */
  const takeModelText = (targetLocale: TrilingualLocale, fromModel: ProductText) => {
    const before = draftsRef.current[targetLocale]
    const written = fromCopyApiSnapshot(targetLocale, {
      locale: targetLocale,
      title: fromModel.title,
      description: fromModel.description,
      sellingPoints: [...fromModel.sellingPoints],
      applications: [...fromModel.applications],
    })
    // a part the program left empty keeps what the member has there
    const next = {
      ...written,
      description: written.description || before.description,
      sellingPointsText: written.sellingPointsText || before.sellingPointsText,
      applicationsText: written.applicationsText || before.applicationsText,
    }
    if ([before.title, before.description, before.sellingPointsText, before.applicationsText].some((v) => v.trim())) setOffer(targetLocale, next)
    else putModelText(next)
  }

  const requestModelText = async (kind: 'ai-draft' | 'ai-translate', requestKey: string, confirmedMicros?: string, statedMicros?: string) => {
    const targetLocale = activeCopyLocale
    const manual = () => {
      setAiManualDegradedByLocale((prev) => ({ ...prev, [targetLocale]: true }))
      return { status: 'quiet' as const }
    }
    // 无远端商品时诚实降级为手动填写，绝不伪造自动翻译内容
    if (!rawProductId) return manual()
    setOffer(targetLocale, null)
    // a network failure is thrown on: the box then says the call may have been cut off
    const res = await fetch(aiPath(targetLocale, kind), {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locale: targetLocale, requestKey, ...(confirmedMicros ? { confirmedMicros } : {}), ...(statedMicros ? { statedMicros } : {}) }),
    })
    // 严格遵守诚实降级铁律：404 / 501 / 503（未接通）仅提示手动填写；其他失败如实说明原因。任何情况下都不改动输入框文本
    if (res.status === 404 || res.status === 501 || res.status === 503) return manual()
    if (!res.ok) return aiHttpRefusal(res.status)
    const payload = (await res.json().catch(() => null)) as ProductTextResult | null
    if (payload?.status === 'refused') return payload
    if (!payload?.copy || typeof payload.copy.title !== 'string' || payload.copy.title.trim().length === 0) return manual()

    setAiManualDegradedByLocale((prev) => ({ ...prev, [targetLocale]: false }))
    takeModelText(targetLocale, payload.copy)
    return { ...payload, payload: payload.copy }
  }

  const handleSaveCurrentLocale = async (): Promise<void> => {
    if (savingCopy) return
    const targetLocale = activeCopyLocale
    const draft = draftsByLocale[targetLocale]

    if (draft.title.trim().length === 0) {
      setTitleErrorByLocale((prev) => ({ ...prev, [targetLocale]: true }))
      return
    }

    if (!rawProductId) {
      setSaveDegradedByLocale((prev) => ({ ...prev, [targetLocale]: true }))
      return
    }

    setSavingCopy(true)
    setSavedReceiptLocale(null)
    setSaveDegradedByLocale((prev) => ({ ...prev, [targetLocale]: false }))
    setConflictByLocale((prev) => ({ ...prev, [targetLocale]: false }))

    const nextSnapshot = toCopyApiSnapshot(draft)
    const expectedSnapshot = baselinesByLocale[targetLocale]

    try {
      const res = await fetch(`/api/merchant/products/${encodeURIComponent(rawProductId)}/copy/${encodeURIComponent(targetLocale)}`, {
        method: 'PUT',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expected: expectedSnapshot,
          next: nextSnapshot,
          keepListed: true,
          ...(aiChecked[targetLocale] ? { aiChecked: true } : {}),
        }),
      })

      if (res.status === 403) {
        setSaveForbidden(true)
        return
      }

      if (res.status === 404 || res.status === 501) {
        setSaveDegradedByLocale((prev) => ({ ...prev, [targetLocale]: true }))
        return
      }

      if (res.status === 409) {
        // model text drafted for this language is still unconfirmed (also after a reload): ask for the tick
        const refused = (await res.json().catch(() => null)) as { reason?: string } | null
        if (refused?.reason === 'ai_check_required') {
          setAiMade((prev) => ({ ...prev, [targetLocale]: true }))
          return
        }
        setConflictByLocale((prev) => ({ ...prev, [targetLocale]: true }))
        return
      }

      if (!res.ok) {
        setSaveDegradedByLocale((prev) => ({ ...prev, [targetLocale]: true }))
        return
      }

      setBaselinesByLocale((prev) => ({
        ...prev,
        [targetLocale]: nextSnapshot,
      }))
      setSavedReceiptLocale(targetLocale)
      forgetAiAnswer(aiKey('ai-draft', targetLocale))
      forgetAiAnswer(aiKey('ai-translate', targetLocale))
      setAiMade((prev) => ({ ...prev, [targetLocale]: false }))
      setAiChecked((prev) => ({ ...prev, [targetLocale]: false }))
      setAiTick((t) => t + 1)
    } catch {
      setSaveDegradedByLocale((prev) => ({ ...prev, [targetLocale]: true }))
    } finally {
      setSavingCopy(false)
    }
  }

  if (noAccess)
    return (
      <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="text-lg font-bold text-ink">{copy.copy.heading}</h2>
        <p role="status" data-copy-no-access="" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-sm text-warn">
          {copy.copy.noAccess}
        </p>
      </section>
    )

  return (
    <div className="space-y-6">
      <section className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-lg font-bold text-ink">{copy.copy.heading}</h2>
            <p className="text-sm text-ink-muted">{copy.copy.description}</p>
          </div>
          <div className="w-full min-w-0 sm:w-80">
            <label htmlFor="copy-target-product" className="mb-1 block text-xs font-medium text-ink-muted">
              {copy.copy.targetProductLabel}
            </label>
            <select
              id="copy-target-product"
              name="targetProductRef"
              value={selectedProductRef}
              onChange={(e) => onSelectProductRef(e.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            >
              {products.length === 0 ? (
                <option value="">{copy.copy.noProductOption}</option>
              ) : (
                products.map((item) => (
                  <option key={item.productRef} value={item.productRef}>
                    {sanitizeDisplayText(item.skuLabel)} · {sanitizeDisplayText(item.nameLabel)} ({item.productRef})
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        {/* 三语标签页：单行横向滚动、border-b-2 非纯色选中指示器、左右方向键与 Home/End 导航 */}
        <div
          role="tablist"
          aria-label={copy.copy.localeTabsAria}
          className="flex w-full min-w-0 items-center gap-1.5 overflow-x-auto border-b border-line pb-1"
        >
          {TRILINGUAL_LOCALES.map((loc, idx) => {
            const isSelected = activeCopyLocale === loc
            const hasBaseline = baselinesByLocale[loc] !== null
            return (
              <button
                key={loc}
                ref={(el) => {
                  tabButtonRefs.current[loc] = el
                }}
                id={`copy-tab-${loc}`}
                type="button"
                role="tab"
                data-copy-locale-tab={loc}
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setActiveCopyLocale(loc)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`ui-interactive inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-t-[var(--radius-control)] border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap ${
                  isSelected ? 'border-brand bg-brand-soft text-brand' : 'border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink'
                }`}
              >
                <span>{copy.copy.locales[loc]}</span>
                <span className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-xs ${hasBaseline ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'}`}>
                  {hasBaseline ? copy.copy.statusSaved : copy.copy.statusUnsaved}
                </span>
              </button>
            )
          })}
        </div>

        <div role="tabpanel" aria-labelledby={`copy-tab-${activeCopyLocale}`} className="min-w-0">
          <div data-active-copy-editor={activeCopyLocale} lang={activeCopyLocale} className="space-y-4">
            {noRole && (
              <p role="status" data-copy-no-role="" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-sm text-warn">
                {copy.copy.noRole}
              </p>
            )}
            {aiManualDegradedByLocale[activeCopyLocale] && (
              <div
                role="status"
                data-ai-copy-degraded="manual"
                className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-sm text-warn"
              >
                {copy.copy.aiManualDegraded}
              </div>
            )}

            {savedReceiptLocale === activeCopyLocale && (
              <div
                role="status"
                data-copy-save-receipt={activeCopyLocale}
                className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-sm text-ok"
              >
                {copy.copy.copySavedReceipt}
                {copy.copy.locales[activeCopyLocale]}
              </div>
            )}

            {saveDegradedByLocale[activeCopyLocale] && (
              <div
                role="status"
                data-copy-save-degraded="true"
                className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-sm text-warn"
              >
                {copy.copy.copySaveDegraded}
              </div>
            )}

            {conflictByLocale[activeCopyLocale] && (
              <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
                {copy.copy.copyConflictNotice}
              </div>
            )}

            {loadErrorByLocale[activeCopyLocale] && (
              <div role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-xs text-ink-muted">
                {copy.copy.copyLoadError}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="copy-title-input" className="block text-sm font-medium text-ink">
                {copy.copy.titleLabel}
              </label>
              <input
                id="copy-title-input"
                readOnly={noRole}
                name="copyTitle"
                type="text"
                required
                value={currentDraft.title}
                aria-invalid={titleErrorByLocale[activeCopyLocale] ? 'true' : 'false'}
                aria-describedby={titleErrorByLocale[activeCopyLocale] ? 'copy-title-error' : undefined}
                placeholder={copy.copy.titlePlaceholder}
                onChange={(e) => updateCurrentDraft({ title: e.target.value })}
                onBlur={() => {
                  if (currentDraft.title.trim().length === 0 && currentBaseline !== null) {
                    setTitleErrorByLocale((prev) => ({ ...prev, [activeCopyLocale]: true }))
                  }
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
              {titleErrorByLocale[activeCopyLocale] && (
                <p id="copy-title-error" role="alert" className="text-xs font-medium text-danger">
                  {copy.copy.titleRequiredError}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="copy-description-input" className="block text-sm font-medium text-ink">
                {copy.copy.descriptionLabel}
              </label>
              <textarea
                id="copy-description-input"
                readOnly={noRole}
                name="copyDescription"
                rows={3}
                value={currentDraft.description}
                placeholder={copy.copy.descriptionPlaceholder}
                onChange={(e) => updateCurrentDraft({ description: e.target.value })}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="copy-selling-points-input" className="block text-sm font-medium text-ink">
                  {copy.copy.sellingPointsLabel}
                </label>
                <textarea
                  id="copy-selling-points-input"
                  readOnly={noRole}
                  name="copySellingPoints"
                  rows={4}
                  value={currentDraft.sellingPointsText}
                  placeholder={copy.copy.sellingPointsPlaceholder}
                  onChange={(e) => updateCurrentDraft({ sellingPointsText: e.target.value })}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="copy-applications-input" className="block text-sm font-medium text-ink">
                  {copy.copy.applicationsLabel}
                </label>
                <textarea
                  id="copy-applications-input"
                  readOnly={noRole}
                  name="copyApplications"
                  rows={4}
                  value={currentDraft.applicationsText}
                  placeholder={copy.copy.applicationsPlaceholder}
                  onChange={(e) => updateCurrentDraft({ applicationsText: e.target.value })}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                />
              </div>
            </div>

            <div key={`${rawProductId ?? ''}:${activeCopyLocale}`} className="space-y-2">
              <MeteredTextBox
                locale={copy === zhCopy ? 'zh-CN' : 'en'}
                status={noRole ? { state: 'no_role' } : draftStatus}
                action="request-ai-copy"
                {...(rawProductId ? { storageKey: aiKey('ai-draft', activeCopyLocale) } : {})}
                onRestore={(kept) => takeModelText(activeCopyLocale, kept as ProductText)}
                label={copy.copy.requestAiBtn}
                run={(key, confirmed, stated) => requestModelText('ai-draft', key, confirmed, stated)}
              />
              {translation?.sourceLocale ? (
                <MeteredTextBox
                  locale={copy === zhCopy ? 'zh-CN' : 'en'}
                  status={noRole ? { state: 'no_role' } : translation.status}
                  action="request-ai-translation"
                  storageKey={aiKey('ai-translate', activeCopyLocale)}
                  onRestore={(kept) => takeModelText(activeCopyLocale, kept as ProductText)}
                  label={copy.copy.translateBtn.replace('{language}', copy.copy.locales[translation.sourceLocale])}
                  run={(key, confirmed, stated) => requestModelText('ai-translate', key, confirmed, stated)}
                />
              ) : null}
              {aiOffer && aiOffer.locale === activeCopyLocale ? (
                <div data-ai-offer="" className="space-y-2 rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft p-3 text-sm text-ink">
                  <p className="font-medium">{copy.copy.aiOfferTitle}</p>
                  <p className="[overflow-wrap:anywhere]">{aiOffer.title}</p>
                  {[aiOffer.description, aiOffer.sellingPointsText, aiOffer.applicationsText].filter(Boolean).map((part) => (
                    <p key={part} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {part}
                    </p>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" data-action="ai-use" onClick={() => putModelText(aiOffer)} className="min-h-11">
                      {copy.copy.aiUseText}
                    </Button>
                    <Button type="button" variant="outline" data-action="ai-keep" onClick={() => keepMine(activeCopyLocale)} className="min-h-11">
                      {copy.copy.aiKeepMine}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>

            {aiMade[activeCopyLocale] ? (
              <AiCheckTick
                locale={copy === zhCopy ? 'zh-CN' : 'en'}
                checked={aiChecked[activeCopyLocale] === true}
                onChange={(checked) => setAiChecked((prev) => ({ ...prev, [activeCopyLocale]: checked }))}
              />
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
              <Button
                type="button"
                data-action="save-locale-copy"
                disabled={noRole || savingCopy || (aiMade[activeCopyLocale] === true && !aiChecked[activeCopyLocale])}
                aria-busy={savingCopy || undefined}
                onClick={() => void handleSaveCurrentLocale()}
                className="min-h-11"
              >
                {savingCopy ? copy.copy.savingCopyBtn : copy.copy.saveCopyBtn}
              </Button>
            </div>
          </div>
        </div>
      </section>

      {/* 复用 /api/merchant/products/[productId]/assets 的产品媒体与工程文件面板 */}
      <section data-product-assets-panel="" className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-base font-bold text-ink">{copy.copy.assetsHeading}</h3>
            <p className="text-xs text-ink-muted">{copy.copy.assetsSubtitle}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-action="reload-product-assets"
            disabled={assetsLoading || !rawProductId}
            onClick={() => setAssetsReloadTick((t) => t + 1)}
            className="min-h-11"
          >
            {copy.copy.reloadAssetsBtn}
          </Button>
        </div>

        {assetsLoading ? (
          <p role="status" className="text-sm text-ink-muted">
            {copy.copy.assetsLoading}
          </p>
        ) : assetsDegraded ? (
          <p role="status" className="text-sm text-warn">
            {copy.copy.assetsDegraded}
          </p>
        ) : assetItems.length === 0 ? (
          <p role="status" className="text-sm text-ink-muted">
            {copy.copy.assetsEmpty}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {assetItems.map((asset) => (
              <article
                key={`${asset.assetRef}-${asset.role}-${asset.sortOrder}`}
                data-asset-ref={asset.assetRef}
                className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-3.5 text-sm"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="font-mono text-xs font-semibold text-ink">{asset.assetRef}</p>
                  <p className="text-xs text-ink-muted">
                    {copy.copy.assetColRole}: {sanitizeDisplayText(asset.role)} · {copy.copy.assetColVariant}: {asset.variantRef ?? copy.copy.assetParentScope}
                  </p>
                </div>
                <span
                  className={`inline-flex items-center rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                    asset.confirmed ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'
                  }`}
                >
                  {asset.confirmed ? copy.copy.assetConfirmed : copy.copy.assetPending}
                </span>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
