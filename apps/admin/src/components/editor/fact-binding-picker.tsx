'use client'

// 编辑器 $fact 事实账本选择器（C3 / B2-10）：
// 仅允许选择 status === 'confirmed'（或 CONFIRMED）且未过期（utcToday < validUntil 或无期限）的事实/证书；
// 对 pending / rejected / expired 条目展示诚实状态标签、禁用绑定按钮并提供前往事实账本复核入口；
// 空账本展示诚实空态引导，绝不伪造样例事实。
import type { SiteLocale } from '@platform/core'
import { useId, useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import {
  type AdminUiLocale,
  createFactBindingRef,
  type EditorFactLedgerEntry,
  type FactBindingRef,
  type FactCategory,
  type FactEffectiveStatus,
  formatConfirmedFactForLocale,
  getEditorBlockPropsMessages,
  isFactBindable,
  resolveFactEffectiveStatus,
} from './fact-guard'

export interface FactBindingPickerProps {
  readonly locale: AdminUiLocale
  readonly facts: readonly EditorFactLedgerEntry[]
  readonly utcToday: string
  readonly selectedFactId?: string | null
  readonly categoryFilter?: FactCategory
  readonly previewLocale?: SiteLocale
  readonly onBindFact: (ref: FactBindingRef, entry: EditorFactLedgerEntry) => void
  readonly onClearBinding?: () => void
  readonly factReviewHref?: string
}

const STATUS_BADGE_CLASSES: Readonly<Record<FactEffectiveStatus, string>> = {
  confirmed: 'border-ok/30 bg-ok-soft text-ok',
  pending: 'border-warn/30 bg-warn-soft text-warn',
  expired: 'border-danger/30 bg-danger-soft text-danger',
  rejected: 'border-line bg-surface-muted text-ink-muted',
}

export function FactBindingPicker({
  locale,
  facts,
  utcToday,
  selectedFactId,
  categoryFilter,
  previewLocale = 'en',
  onBindFact,
  factReviewHref = '/facts',
}: FactBindingPickerProps) {
  const copy = getEditorBlockPropsMessages(locale)
  const searchInputId = useId()
  const [query, setQuery] = useState('')

  const scopedFacts = useMemo(() => (categoryFilter ? facts.filter((item) => item.category === categoryFilter) : facts), [facts, categoryFilter])

  const filteredFacts = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return scopedFacts
    return scopedFacts.filter((entry) => {
      const title = entry.label[locale].toLowerCase()
      const key = entry.attributeKey.toLowerCase()
      const eff = resolveFactEffectiveStatus(entry, utcToday)
      const val = eff === 'confirmed' ? (formatConfirmedFactForLocale(entry, previewLocale)?.toLowerCase() ?? '') : ''
      return title.includes(q) || key.includes(q) || val.includes(q)
    })
  }, [scopedFacts, query, locale, utcToday, previewLocale])

  if (scopedFacts.length === 0) {
    return (
      <section
        data-fact-picker
        data-fact-picker-empty="ledger"
        aria-label={copy.picker.heading}
        className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
      >
        <h3 className="type-h3 text-ink">{copy.picker.emptyLedgerTitle}</h3>
        <p className="type-body text-ink-muted">{copy.picker.emptyLedgerDescription}</p>
        <div>
          <a
            href={factReviewHref}
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-brand bg-brand px-4 py-2 type-body-strong text-on-brand hover:bg-brand-strong"
          >
            {copy.picker.goToFactReview}
          </a>
        </div>
      </section>
    )
  }

  return (
    <section
      data-fact-picker
      aria-label={copy.picker.heading}
      className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-3 shadow-[var(--shadow-card)]"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="type-h3 text-ink">{copy.picker.heading}</h3>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={searchInputId} className="type-caption text-ink-muted">
          {copy.picker.searchLabel}
        </label>
        <input
          id={searchInputId}
          type="search"
          name="fact_query"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={copy.picker.searchPlaceholder}
          autoComplete="off"
          className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-body text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand"
        />
      </div>

      {filteredFacts.length === 0 ? (
        <p data-fact-picker-empty="search" role="status" className="py-3 type-body text-ink-muted">
          {copy.picker.emptySearchTitle}
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {filteredFacts.map((entry) => {
            const effectiveStatus = resolveFactEffectiveStatus(entry, utcToday)
            const bindable = isFactBindable(entry, utcToday)
            const isSelected = selectedFactId === entry.id
            const resolvedPreview = bindable ? formatConfirmedFactForLocale(entry, previewLocale) : null

            return (
              <li
                key={entry.id}
                data-fact-item={entry.id}
                className={cn(
                  'flex flex-col gap-2 rounded-[var(--radius-control)] border p-3',
                  isSelected ? 'border-brand bg-brand-soft' : 'border-line bg-surface',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="type-body-strong text-ink">{entry.label[locale]}</span>
                  <span
                    data-fact-status={effectiveStatus}
                    className={cn(
                      'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption',
                      STATUS_BADGE_CLASSES[effectiveStatus],
                    )}
                  >
                    {copy.picker.status[effectiveStatus]}
                  </span>
                </div>

                <p className="type-body text-ink-muted">
                  {bindable
                    ? (resolvedPreview ?? copy.preview.missingTranslationBadge)
                    : effectiveStatus === 'expired'
                      ? copy.picker.expiredValueHidden
                      : copy.picker.unconfirmedValueHidden}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 type-caption text-ink-subtle">
                  <span>{entry.validUntil ? `${copy.picker.validUntilPrefix}${entry.validUntil}` : copy.picker.longTermValid}</span>
                  {entry.evidenceSummary ? <span>{entry.evidenceSummary}</span> : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    data-fact-bind-button={entry.id}
                    disabled={!bindable}
                    onClick={() => {
                      if (!bindable) return
                      onBindFact(createFactBindingRef(entry.id), entry)
                    }}
                    className={cn(
                      'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3.5 py-2 type-body-strong disabled:cursor-not-allowed disabled:opacity-45',
                      isSelected
                        ? 'border-brand bg-brand text-on-brand hover:bg-brand-strong'
                        : bindable
                          ? 'border-brand bg-surface text-brand hover:bg-brand-soft'
                          : 'border-line bg-surface-muted text-ink-muted',
                    )}
                  >
                    {isSelected ? copy.picker.boundCurrent : bindable ? copy.picker.bindAction : copy.picker.blockedAction}
                  </button>

                  {!bindable ? (
                    <a
                      href={factReviewHref}
                      data-fact-review-link={entry.id}
                      className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 type-body text-ink hover:bg-surface-hover"
                    >
                      {copy.picker.goToFactReview}
                    </a>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
