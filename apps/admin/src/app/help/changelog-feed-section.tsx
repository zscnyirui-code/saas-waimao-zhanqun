'use client'

import { useId, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonLine } from '@/components/ui/skeleton'
import {
  CHANGELOG_CATEGORIES,
  type ChangelogEntryCategory,
  type ChangelogFeedEntry,
  type ChangelogFilterCategory,
  filterChangelogEntries,
  formatUtcDateTime,
  type HelpHttpErrorKind,
} from './help-changelog-support-model'
import type zhMessages from './messages.zh-CN.json'

export type ChangelogLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly items: readonly ChangelogFeedEntry[] }
  | { readonly status: 'degraded'; readonly errorKind: HelpHttpErrorKind }

export interface ChangelogFeedSectionProps {
  readonly copy: typeof zhMessages
  readonly loadState: ChangelogLoadState
  readonly onRetry: () => void
}

function resolveCategoryBadgeClasses(category: ChangelogEntryCategory): string {
  switch (category) {
    case 'feature':
      return 'bg-brand-soft text-brand'
    case 'improvement':
      return 'bg-info-soft text-info'
    case 'fix':
      return 'bg-ok-soft text-ok'
    case 'security':
      return 'bg-warn-soft text-warn'
    case 'release':
      return 'bg-surface-muted text-ink-muted'
  }
}

export function ChangelogFeedSection({ copy, loadState, onRetry }: ChangelogFeedSectionProps) {
  const baseId = useId()
  const [activeFilter, setActiveFilter] = useState<ChangelogFilterCategory>('all')
  const [expandedSlugs, setExpandedSlugs] = useState<ReadonlySet<string>>(() => new Set())

  const toggleChangelogItem = (slug: string) => {
    setExpandedSlugs((prev) => {
      const next = new Set(prev)
      if (next.has(slug)) next.delete(slug)
      else next.add(slug)
      return next
    })
  }

  const allItems = loadState.status === 'ready' ? loadState.items : []
  const visibleItems = filterChangelogEntries(allItems, activeFilter)

  return (
    <section
      aria-labelledby="product-changelog-heading"
      data-changelog-feed-section
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="product-changelog-heading" className="type-h2 text-ink">
            {copy.changelog.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.changelog.description}</p>
        </div>
        <Button type="button" variant="outline" data-action="refresh-changelog" onClick={onRetry} className="min-h-11">
          {copy.common.refresh}
        </Button>
      </div>

      {/* 更新日志分类筛选按钮组（语义 fieldset + legend） */}
      <fieldset className="m-0 border-0 p-0">
        <legend className="sr-only">{copy.changelog.filterGroupLabel}</legend>
        <div className="flex flex-wrap gap-2">
          {CHANGELOG_CATEGORIES.map((filterKey) => {
            const isSelected = activeFilter === filterKey
            return (
              <button
                key={filterKey}
                type="button"
                data-changelog-filter={filterKey}
                aria-pressed={isSelected}
                onClick={() => setActiveFilter(filterKey)}
                className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium ${
                  isSelected ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
                }`}
              >
                {copy.changelog.filters[filterKey]}
              </button>
            )
          })}
        </div>
      </fieldset>

      {/* 加载态 */}
      {loadState.status === 'loading' ? (
        <div role="status" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4">
          <p className="text-sm text-ink-muted">{copy.common.loading}</p>
          <SkeletonLine className="h-5 w-3/4 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-4 w-1/2 max-w-full motion-reduce:animate-none" />
        </div>
      ) : null}

      {/* 错误降级态 */}
      {loadState.status === 'degraded' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
          <div className="flex items-start gap-2.5">
            <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0" />
            <p className="min-w-0 flex-1">
              {loadState.errorKind === 'login'
                ? copy.common.loginRequired
                : loadState.errorKind === 'forbidden'
                  ? copy.common.forbidden
                  : copy.common.unavailable}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {loadState.errorKind === 'login' ? (
              <Button asChild variant="outline" className="min-h-11">
                <a href="/login" className="min-h-11">
                  {copy.common.goToLogin}
                </a>
              </Button>
            ) : loadState.errorKind !== 'forbidden' ? (
              <Button type="button" variant="outline" data-retry-source="changelog" onClick={onRetry} className="min-h-11">
                {copy.common.retry}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 发布记录列表与空态 */}
      {loadState.status === 'ready' ? (
        visibleItems.length > 0 ? (
          <div className="space-y-3">
            {visibleItems.map((entry) => {
              const isExpanded = expandedSlugs.has(entry.slug)
              const bodyPanelId = `${baseId}-changelog-body-${entry.slug}`
              return (
                <article key={entry.slug} data-changelog-slug={entry.slug} className="rounded-[var(--radius-card)] border border-line bg-surface">
                  <h3 className="m-0">
                    <button
                      type="button"
                      data-changelog-toggle={entry.slug}
                      aria-expanded={isExpanded}
                      aria-controls={bodyPanelId}
                      onClick={() => toggleChangelogItem(entry.slug)}
                      className="ui-interactive flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--radius-card)] px-4 py-3.5 text-left hover:bg-surface-hover"
                    >
                      <span className="min-w-0 flex-1 space-y-1.5">
                        <span className="flex flex-wrap items-center gap-2 text-xs">
                          <span
                            data-changelog-version={entry.version}
                            className="inline-flex items-center rounded-full border border-line-strong bg-surface-muted px-2.5 py-0.5 font-mono font-semibold text-ink"
                          >
                            {copy.changelog.versionPrefix}
                            {entry.version}
                          </span>
                          <span
                            data-changelog-category={entry.category}
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 font-medium ${resolveCategoryBadgeClasses(entry.category)}`}
                          >
                            {copy.changelog.filters[entry.category]}
                          </span>
                          <time dateTime={entry.publishedAt} className="font-normal text-ink-muted tabular-nums">
                            {formatUtcDateTime(entry.publishedAt)}
                          </time>
                        </span>
                        <span className="block text-base font-semibold text-ink [overflow-wrap:anywhere]">{entry.cleanTitle}</span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-brand">
                        <span>{isExpanded ? copy.changelog.collapseNotes : copy.changelog.expandNotes}</span>
                        <Icon
                          name="chevronRight"
                          size={16}
                          className={`motion-safe:transition-transform motion-safe:duration-150 ${isExpanded ? 'rotate-90' : ''}`}
                        />
                      </span>
                    </button>
                  </h3>

                  {isExpanded ? (
                    <div id={bodyPanelId} data-changelog-body={entry.slug} className="border-t border-line px-4 py-3.5 text-sm leading-relaxed text-ink-muted">
                      {/* 纯文本安全展示发布原文，不解析 HTML 或外部资源 */}
                      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.bodyMd}</p>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        ) : (
          <div role="status" className="rounded-[var(--radius-card)] border border-line bg-surface-muted p-5 text-sm text-ink-muted">
            {activeFilter === 'all' ? copy.changelog.emptyAll : copy.changelog.emptyFiltered}
          </div>
        )
      ) : null}
    </section>
  )
}
