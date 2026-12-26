'use client'

import Link from 'next/link'
import { useState } from 'react'
import type { OverviewFigures, OverviewRange } from '@/server/analytics-measurements'
import en from './overview-messages/en.json'
import zhCN from './overview-messages/zh-CN.json'

const RANGES: readonly OverviewRange[] = ['7d', '30d', '90d']

export type AnalyticsOverviewLiveMetrics = Record<OverviewRange, OverviewFigures>

export function AnalyticsOverviewPanel({ locale, liveMetrics }: { locale: string; liveMetrics?: AnalyticsOverviewLiveMetrics | null }) {
  const copy = locale === 'en' ? en : zhCN
  const [rangeByLocale, setRangeByLocale] = useState<Record<string, OverviewRange>>({})
  const range: OverviewRange = rangeByLocale[locale] ?? '30d'
  const setRange = (next: OverviewRange) => setRangeByLocale((prev) => ({ ...prev, [locale]: next }))

  const figures = liveMetrics?.[range]
  const keys = ['visitors', 'inquiries', 'conversion', 'quotes'] as const
  const cards: { key: string; label: string; value: string; hint: string }[] = keys.map((key) => ({ key, ...copy.metrics[key] }))
  if (figures) {
    const values = [
      String(figures.visits),
      String(figures.inquiries ?? '—'),
      figures.visits > 0 && figures.inquiries !== null ? `${((figures.inquiries / figures.visits) * 100).toFixed(1)}%` : '—',
      String(figures.quotes ?? '—'),
    ]
    for (const [index, card] of cards.entries()) {
      card.value = values[index] ?? '—'
      card.hint = copy.live.hints[keys[index] ?? 'visitors']
    }
    if (figures.visits === 0 && cards[2]) cards[2].hint = copy.live.noVisits
    cards.push({ key: 'deals', label: copy.live.dealsLabel, value: String(figures.deals ?? '—'), hint: `${copy.live.wonPrefix}${figures.wonDeals}` })
    const hidden = { inquiries: figures.inquiries, conversion: figures.inquiries, quotes: figures.quotes, deals: figures.deals }
    for (const card of cards) if (hidden[card.key as keyof typeof hidden] === null) card.hint = copy.live.noAccess
  }

  return (
    <section aria-labelledby="analytics-overview-heading" className="mt-4 max-w-5xl space-y-4 md:mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id="analytics-overview-heading" className="type-h3 text-ink">
            {copy.sectionTitle}
          </h2>
          <p className="type-caption text-ink-muted">{figures ? copy.live.scopeHint : copy.scopeHint}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* biome-ignore lint/a11y/useSemanticElements: 分段切换按钮组使用 role="group" + aria-pressed，避免引入 form/select 控件 */}
          <div role="group" aria-label={copy.rangeLabel} className="inline-flex rounded-[var(--radius-control)] bg-surface-muted p-1">
            {RANGES.map((key) => {
              const active = range === key
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setRange(key)}
                  className="ui-interactive min-h-11 rounded-[calc(var(--radius-control)-2px)] px-3 text-xs font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-[var(--shadow-card)] sm:text-sm"
                >
                  {copy.ranges[key]}
                </button>
              )
            })}
          </div>
          <Link
            href="/analytics/weekly"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
          >
            {copy.weeklyLink}
          </Link>
          <Link
            href="/mobile/analytics"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-brand hover:bg-surface-hover md:hidden"
          >
            {copy.mobileLink}
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:has-[>:nth-child(5)]:grid-cols-5">
        {cards.map((card) => (
          <article
            key={card.key}
            data-analytics-metric={card.key}
            className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="type-caption text-ink-muted">{card.label}</p>
              <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-ink-muted">{copy.ranges[range]}</span>
            </div>
            <p className="type-metric mt-2 text-ink">{card.value}</p>
            <p className="type-caption mt-1 text-ink-subtle">{card.hint}</p>
          </article>
        ))}
      </div>
    </section>
  )
}
