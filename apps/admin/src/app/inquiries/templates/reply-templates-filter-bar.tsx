'use client'

import { Button } from '@/components/ui/button'
import { TEMPLATE_PURPOSES, type TemplateFilterCriteria, type TemplateInventoryStats, type TemplatePurpose } from './reply-templates-model'
import type zhCN from './workbench-messages.zh-CN.json'

export interface ReplyTemplatesFilterBarProps {
  readonly copy: typeof zhCN
  readonly criteria: TemplateFilterCriteria
  readonly stats: TemplateInventoryStats
  readonly disabled?: boolean
  readonly onKeywordChange: (keyword: string) => void
  readonly onLanguageChange: (language: string) => void
  readonly onPurposeChange: (purpose: 'ALL' | TemplatePurpose) => void
  readonly onResetFilters: () => void
}

export function formatLanguageOptionLabel(language: string, copy: typeof zhCN): string {
  const known = (copy.languageNames as Record<string, string | undefined>)[language]
  return known ? `${known} (${language})` : language
}

export function ReplyTemplatesFilterBar({
  copy,
  criteria,
  stats,
  disabled = false,
  onKeywordChange,
  onLanguageChange,
  onPurposeChange,
  onResetFilters,
}: ReplyTemplatesFilterBarProps) {
  const hasActiveFilters = criteria.purpose !== 'ALL' || criteria.language !== 'ALL' || criteria.keyword.trim() !== ''

  return (
    <section
      aria-label={copy.filters.landmarkLabel}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_auto] md:items-end">
        <div className="min-w-0 space-y-1.5">
          <label htmlFor="templates-keyword-filter" className="block type-body-strong text-ink">
            {copy.filters.keywordLabel}
          </label>
          <input
            id="templates-keyword-filter"
            name="keyword"
            type="search"
            data-templates-filter="keyword"
            value={criteria.keyword}
            disabled={disabled}
            placeholder={copy.filters.keywordPlaceholder}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => onKeywordChange(event.currentTarget.value)}
            className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>

        <div className="min-w-0 space-y-1.5">
          <label htmlFor="templates-language-filter" className="block type-body-strong text-ink">
            {copy.filters.languageLabel}
          </label>
          <select
            id="templates-language-filter"
            name="language"
            data-templates-filter="language"
            value={criteria.language}
            disabled={disabled}
            onChange={(event) => onLanguageChange(event.currentTarget.value)}
            className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink disabled:cursor-not-allowed disabled:opacity-60"
          >
            <option value="ALL">
              {copy.filters.allLanguages} ({stats.totalLoaded})
            </option>
            {stats.byLanguage.map((bucket) => (
              <option key={bucket.language} value={bucket.language}>
                {formatLanguageOptionLabel(bucket.language, copy)} · {bucket.count}
              </option>
            ))}
          </select>
        </div>

        {hasActiveFilters ? (
          <div className="flex items-end">
            <Button
              type="button"
              variant="outline"
              data-templates-action="reset-filters"
              disabled={disabled}
              onClick={onResetFilters}
              className="ui-press-outline min-h-11 w-full md:w-auto"
            >
              {copy.filters.resetFilters}
            </Button>
          </div>
        ) : null}
      </div>

      <fieldset className="min-w-0 space-y-2">
        <legend className="type-caption font-medium text-ink-muted">{copy.filters.purposeGroupLabel}</legend>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-purpose-filter="ALL"
            aria-pressed={criteria.purpose === 'ALL'}
            disabled={disabled}
            onClick={() => onPurposeChange('ALL')}
            className={`ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-3 py-2 type-body-strong disabled:cursor-not-allowed disabled:opacity-60 ${
              criteria.purpose === 'ALL'
                ? 'border-brand bg-brand-soft text-brand'
                : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <span>{copy.filters.allPurposes}</span>
            <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption tabular-nums text-ink">{stats.totalLoaded}</span>
          </button>

          {TEMPLATE_PURPOSES.map((purpose) => {
            const active = criteria.purpose === purpose
            const count = stats.byPurpose[purpose]
            return (
              <button
                key={purpose}
                type="button"
                data-purpose-filter={purpose}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => onPurposeChange(purpose)}
                className={`ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-3 py-2 type-body-strong disabled:cursor-not-allowed disabled:opacity-60 ${
                  active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
                }`}
              >
                <span>{copy.purposes[purpose]}</span>
                <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 type-caption tabular-nums text-ink">{count}</span>
              </button>
            )
          })}
        </div>
      </fieldset>
    </section>
  )
}
