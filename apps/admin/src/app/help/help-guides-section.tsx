'use client'

import { useId, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { renderGuideMarkdownLines } from '@/components/ui/help-drawer'
import { SkeletonLine } from '@/components/ui/skeleton'
import {
  filterHelpGuides,
  formatUtcDateTime,
  HELP_GUIDE_CATEGORIES,
  type HelpGuideCategoryKey,
  type HelpGuideEntry,
  type HelpHttpErrorKind,
  type SupportTicketCategory,
} from './help-changelog-support-model'
import type zhMessages from './messages.zh-CN.json'

export type GuidesLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly items: readonly HelpGuideEntry[] }
  | { readonly status: 'degraded'; readonly errorKind: HelpHttpErrorKind }

export interface HelpGuidesSectionProps {
  readonly copy: typeof zhMessages
  readonly activeCategory: HelpGuideCategoryKey
  readonly loadState: GuidesLoadState
  readonly onSelectCategory: (category: HelpGuideCategoryKey) => void
  readonly onRetry: () => void
  readonly onEscalateToTicket: (suggestedCategory: SupportTicketCategory, guideTitle?: string) => void
}

function suggestTicketCategory(guideCategory: HelpGuideCategoryKey): SupportTicketCategory {
  if (guideCategory === 'task:edit_site' || guideCategory === 'task:bind_domain' || guideCategory === 'task:publish_site') {
    return 'SITE'
  }
  return 'GENERAL'
}

export function HelpGuidesSection({ copy, activeCategory, loadState, onSelectCategory, onRetry, onEscalateToTicket }: HelpGuidesSectionProps) {
  const baseId = useId()
  const searchInputId = `${baseId}-guide-search`
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [expandedSlugs, setExpandedSlugs] = useState<ReadonlySet<string>>(() => new Set())

  const toggleGuide = (slug: string) => {
    setExpandedSlugs((prev) => {
      const next = new Set(prev)
      if (next.has(slug)) next.delete(slug)
      else next.add(slug)
      return next
    })
  }

  const handleCategorySwitch = (nextCategory: HelpGuideCategoryKey) => {
    setExpandedSlugs(new Set())
    onSelectCategory(nextCategory)
  }

  const allItems = loadState.status === 'ready' ? loadState.items : []
  const filteredGuides = filterHelpGuides(allItems, { query: searchQuery })
  const hasSearchQuery = searchQuery.trim().length > 0

  return (
    <section
      aria-labelledby="help-guides-heading"
      data-help-guides-section
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="help-guides-heading" className="type-h2 text-ink">
            {copy.guides.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.guides.description}</p>
        </div>
        <Button type="button" variant="outline" onClick={onRetry} className="min-h-11">
          {copy.common.refresh}
        </Button>
      </div>

      {/* 业务场景分类切换组（语义 fieldset + legend） */}
      <fieldset className="m-0 border-0 p-0">
        <legend className="sr-only">{copy.guides.categoryGroupLabel}</legend>
        <div className="flex flex-wrap gap-2">
          {HELP_GUIDE_CATEGORIES.map((categoryKey) => {
            const isSelected = activeCategory === categoryKey
            return (
              <button
                key={categoryKey}
                type="button"
                data-guide-category={categoryKey}
                aria-pressed={isSelected}
                onClick={() => handleCategorySwitch(categoryKey)}
                className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium ${
                  isSelected ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
                }`}
              >
                {copy.guides.categories[categoryKey]}
              </button>
            )
          })}
        </div>
      </fieldset>

      {/* 关键词语义检索区（MWG forms: <search> 包裹检索控件，显式关联 label） */}
      <search className="space-y-2">
        <label htmlFor={searchInputId} className="block text-sm font-medium text-ink">
          {copy.guides.searchLabel}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id={searchInputId}
            type="search"
            name="guideQuery"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={copy.guides.searchPlaceholder}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
          {hasSearchQuery ? (
            <Button type="button" variant="outline" onClick={() => setSearchQuery('')} className="min-h-11">
              {copy.guides.clearSearch}
            </Button>
          ) : null}
        </div>
      </search>

      {/* 加载态 */}
      {loadState.status === 'loading' ? (
        <div role="status" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4">
          <p className="text-sm text-ink-muted">{copy.common.loading}</p>
          <SkeletonLine className="h-5 w-2/3 max-w-full motion-reduce:animate-none" />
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
              <Button type="button" variant="outline" data-retry-source="helpGuides" onClick={onRetry} className="min-h-11">
                {copy.common.retry}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 就绪列表与无结果空态 */}
      {loadState.status === 'ready' ? (
        filteredGuides.length > 0 ? (
          <div className="space-y-3">
            <p role="status" className="text-xs font-medium text-ink-muted">
              {copy.guides.resultCountPrefix}
              {filteredGuides.length}
              {copy.guides.resultCountSuffix}
            </p>
            <div className="space-y-3">
              {filteredGuides.map((guide) => {
                const isExpanded = expandedSlugs.has(guide.slug)
                const detailId = `${baseId}-guide-panel-${guide.slug}`
                return (
                  <article
                    key={guide.slug}
                    data-guide-card={guide.slug}
                    className="rounded-[var(--radius-card)] border border-line bg-surface transition-colors"
                  >
                    <h3 className="m-0">
                      <button
                        type="button"
                        data-guide-toggle={guide.slug}
                        aria-expanded={isExpanded}
                        aria-controls={detailId}
                        onClick={() => toggleGuide(guide.slug)}
                        className="ui-interactive flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--radius-card)] px-4 py-3.5 text-left hover:bg-surface-hover"
                      >
                        <span className="min-w-0 flex-1 space-y-1">
                          <span className="block text-base font-semibold text-ink [overflow-wrap:anywhere]">{guide.title}</span>
                          <span className="flex flex-wrap items-center gap-2 text-xs font-normal text-ink-muted">
                            <span className="inline-flex items-center rounded-full bg-brand-soft px-2.5 py-0.5 font-medium text-brand">
                              {copy.guides.categories[activeCategory]}
                            </span>
                            <span>
                              {copy.guides.publishedLabel}{' '}
                              <time dateTime={guide.publishedAt} className="tabular-nums">
                                {formatUtcDateTime(guide.publishedAt)}
                              </time>
                            </span>
                          </span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-brand">
                          <span>{isExpanded ? copy.guides.collapseAction : copy.guides.expandAction}</span>
                          <Icon
                            name="chevronRight"
                            size={16}
                            className={`motion-safe:transition-transform motion-safe:duration-150 ${isExpanded ? 'rotate-90' : ''}`}
                          />
                        </span>
                      </button>
                    </h3>

                    {isExpanded ? (
                      <div id={detailId} data-guide-detail={guide.slug} className="space-y-4 border-t border-line px-4 py-4 text-sm text-ink">
                        {/* 文字仅以纯文本渲染，防止任何内嵌 HTML / 脚本被解析为活动节点；只有同站截图行显示为图片 */}
                        <div className="space-y-2 leading-relaxed">{renderGuideMarkdownLines(guide.bodyMd)}</div>
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] bg-surface-muted px-3.5 py-2.5">
                          <span className="text-xs text-ink-muted">{copy.guides.escalatePrompt}</span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-action="escalate-guide-to-ticket"
                            onClick={() => onEscalateToTicket(suggestTicketCategory(activeCategory), guide.title)}
                            className="min-h-11"
                          >
                            {copy.guides.escalateAction}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </article>
                )
              })}
            </div>
          </div>
        ) : (
          <div role="status" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-5">
            <h3 className="text-sm font-semibold text-ink">{hasSearchQuery ? copy.guides.emptySearchTitle : copy.guides.emptyCategoryTitle}</h3>
            <p className="text-sm text-ink-muted">{hasSearchQuery ? copy.guides.emptySearchBody : copy.guides.emptyCategoryBody}</p>
            <div className="flex flex-wrap items-center gap-2">
              {hasSearchQuery ? (
                <Button type="button" variant="outline" onClick={() => setSearchQuery('')} className="min-h-11">
                  {copy.guides.clearSearch}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="default"
                data-action="empty-guides-open-ticket"
                onClick={() => onEscalateToTicket(suggestTicketCategory(activeCategory))}
                className="min-h-11"
              >
                {copy.guides.escalateAction}
              </Button>
            </div>
          </div>
        )
      ) : null}
    </section>
  )
}
