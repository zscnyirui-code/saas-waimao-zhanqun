'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import type { MobileAnalyticsMetrics } from './mobile-analytics-types'
import { type MobileViewState, parseMobileViewState } from './view-state'

export { type MobileViewState, parseMobileViewState }
export type MobileCollectionKind = 'inquiries' | 'customers' | 'products' | 'assets'
export type AnalyticsRange = 'day' | 'week' | 'month'

const EMPTY_ACTION_HREF: Record<MobileCollectionKind, string> = {
  inquiries: '/site',
  customers: '/inquiries',
  products: '/products',
  assets: '/assets/direct-upload',
}

/**
 * 手机后台 M02 / M10 / M11 / M12 列表页壳（Figma 2:3）：
 * - 水平可滚动 tablist（mwg: tabs，带 aria-selected 与非纯色底线指示）
 * - 加载态使用原生 indeterminate <progress>（mwg: spinner）+ 骨架卡片
 * - 空态使用 Figma 原文引导文案，不伪造业务数据
 * - 出错态使用 role="alert" + 「重新加载」重试按钮
 */
export function MobileCollectionView({
  kind,
  locale,
  initialState = 'empty',
  showBackLink = kind !== 'inquiries',
  desktopHref,
  canAct = true,
}: {
  /** false leaves out the empty state's action, for a member who cannot do it */
  canAct?: boolean
  kind: MobileCollectionKind
  locale: string
  initialState?: MobileViewState
  showBackLink?: boolean
  desktopHref?: string
}) {
  const allCopy = locale === 'en' ? en : zhCN
  const section = allCopy[kind]
  const tabEntries = Object.entries(section.tabs) as [string, string][]
  const firstTab = Object.keys(en[kind].tabs)[0] ?? 'all'
  const [activeTab, setActiveTab] = useState(firstTab)
  const activeIndex = Math.max(
    0,
    tabEntries.findIndex(([key]) => key === activeTab),
  )
  const [viewState, setViewState] = useState<MobileViewState>(initialState)

  useEffect(() => {
    setActiveTab(Object.keys(en[kind].tabs)[0] ?? 'all')
  }, [kind])

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {showBackLink ? (
            <Link
              href="/more"
              className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              ‹ {allCopy.backToMore}
            </Link>
          ) : null}
          <h1 className="text-xl font-bold text-ink">{section.title}</h1>
        </div>
        {desktopHref ? (
          <Link href={desktopHref} className="ui-interactive text-xs font-medium text-brand hover:text-brand-strong">
            {allCopy.desktopViewLink}
          </Link>
        ) : null}
      </div>

      <div role="tablist" aria-label={section.tabsLabel} className="flex gap-1 overflow-x-auto border-b border-line pb-px">
        {tabEntries.map(([tabKey, label], index) => {
          const selected = index === activeIndex
          return (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tabKey)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
                const step = event.key === 'ArrowLeft' ? -1 : 1
                const nextIndex = (index + step + tabEntries.length) % tabEntries.length
                const entry = tabEntries[nextIndex]
                const next = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button[role="tab"]')[nextIndex]
                if (!entry || !next) return
                event.preventDefault()
                setActiveTab(entry[0])
                next.focus({ preventScroll: true })
                next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
              }}
              className="ui-interactive relative shrink-0 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm font-medium text-ink-muted hover:text-ink aria-selected:border-brand aria-selected:text-brand"
            >
              {label}
            </button>
          )
        })}
      </div>

      {viewState === 'loading' ? (
        <section data-view-state="loading" aria-busy="true" className={kind === 'assets' ? 'space-y-3' : 'space-y-3'}>
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <progress aria-label={allCopy.loadingLabel} className="h-2 w-24 accent-brand" />
            <span>{allCopy.loadingLabel}</span>
          </div>
          <div className={kind === 'assets' ? 'grid grid-cols-3 gap-2.5' : 'space-y-3'}>
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                data-skeleton-card=""
                aria-hidden="true"
                className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
              >
                <div className="h-4 w-2/3 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="mt-2.5 h-3 w-1/2 rounded bg-surface-muted motion-safe:animate-pulse" />
                {kind !== 'assets' ? <div className="mt-3 h-3 w-full rounded bg-surface-muted motion-safe:animate-pulse" /> : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {viewState === 'empty' ? (
        <section
          data-view-state="empty"
          className="rounded-[var(--radius-card)] border border-line bg-surface px-5 py-8 text-center shadow-[var(--shadow-card)]"
        >
          <h2 className="text-base font-medium text-ink">{section.emptyTitle}</h2>
          <p className="mx-auto mt-2 max-w-sm text-sm text-ink-muted">{section.emptyBody}</p>
          {canAct ? (
            <div className="mt-5">
              <Link
                href={EMPTY_ACTION_HREF[kind]}
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {section.emptyAction}
              </Link>
            </div>
          ) : null}
        </section>
      ) : null}

      {viewState === 'error' ? (
        <section data-view-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-5 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
            {section.errorMessage}
          </p>
          <button
            type="button"
            data-action="retry"
            onClick={() => setViewState('empty')}
            className="ui-interactive ui-press-outline mt-4 inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {allCopy.reload}
          </button>
        </section>
      ) : null}
    </div>
  )
}

/**
 * 手机后台 M13「数据」移动视图（Figma 2:3 · 2292:10461）：
 * 分段切换（按日 / 按周 / 按月）+ 2x2 指标卡占位（接入前诚实显示待接入，不放写死假数字）+ 询盘漏斗卡 + 三态。
 */
export function MobileAnalyticsView({
  locale,
  initialState = 'empty',
  numbers,
}: {
  locale: string
  initialState?: MobileViewState
  /** 已读到的真实数字；'forbidden' 表示当前角色无权看 */
  numbers?: MobileAnalyticsMetrics | 'forbidden'
}) {
  const allCopy = locale === 'en' ? en : zhCN
  const copy = allCopy.analytics
  const [range, setRange] = useState<AnalyticsRange>('week')
  const [viewState, setViewState] = useState<MobileViewState>(initialState)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const ranges: [AnalyticsRange, string][] = [
    ['day', copy.ranges.day],
    ['week', copy.ranges.week],
    ['month', copy.ranges.month],
  ]

  const data = numbers && numbers !== 'forbidden' ? numbers[range] : null
  const replyTime = (minutes: number) =>
    minutes < 90 ? copy.minutes.replace('{n}', String(Math.round(minutes))) : copy.hours.replace('{n}', (minutes / 60).toFixed(1))
  const metrics = [
    { key: 'visitors', label: copy.metricVisitors, value: data ? String(data.visitors) : null },
    { key: 'inquiries', label: copy.metricInquiries, value: data ? String(data.inquiries) : null },
    {
      key: 'response',
      label: copy.metricResponse,
      value: data ? (data.firstReplyMinutes === null ? copy.noReplies : replyTime(data.firstReplyMinutes)) : null,
    },
    {
      key: 'conversion',
      label: copy.metricConversion,
      value: data ? (data.quotesSent === 0 ? copy.noQuotes : `${Math.round((data.quotesWon / data.quotesSent) * 100)}%`) : null,
    },
  ]

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link
            href="/more"
            className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            ‹ {allCopy.backToMore}
          </Link>
          <h1 className="text-xl font-bold text-ink">{copy.title}</h1>
        </div>
        <Link href="/analytics" className="ui-interactive text-xs font-medium text-brand hover:text-brand-strong">
          {allCopy.desktopViewLink}
        </Link>
      </div>

      {/* biome-ignore lint/a11y/useSemanticElements: 分段切换控件是按钮组而非表单字段集，保留 role="group" 与 aria-label */}
      <div role="group" aria-label={copy.rangeLabel} className="grid grid-cols-3 rounded-[var(--radius-control)] bg-surface-muted p-1">
        {ranges.map(([key, label]) => {
          const active = range === key
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => setRange(key)}
              className="ui-interactive min-h-9 rounded-[6px] px-3 text-sm font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-[var(--shadow-card)]"
            >
              {label}
            </button>
          )
        })}
      </div>

      {viewState === 'loading' ? (
        <section data-view-state="loading" aria-busy="true" className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <progress aria-label={allCopy.loadingLabel} className="h-2 w-24 accent-brand" />
            <span>{allCopy.loadingLabel}</span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                data-skeleton-card=""
                aria-hidden="true"
                className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
              >
                <div className="h-3 w-1/2 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="mt-3 h-7 w-2/3 rounded bg-surface-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {viewState === 'empty' && numbers === 'forbidden' ? (
        <p role="status" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink-muted">
          {copy.ownerOnly}
        </p>
      ) : null}

      {viewState === 'empty' && numbers !== 'forbidden' ? (
        <div data-view-state="empty" className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {metrics.map((m) => (
              <article key={m.key} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
                <p className="text-xs text-ink-muted">{m.label}</p>
                <p data-metric={m.key} className="mt-2 text-base font-semibold text-ink-subtle">
                  {m.value ?? copy.pendingValue}
                </p>
              </article>
            ))}
          </div>
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-sm font-medium text-ink">
              {copy.funnelTitle} · {copy.ranges[range]}
            </h2>
            {data ? (
              <>
                <dl className="mt-2 divide-y divide-line text-sm">
                  {[
                    [copy.funnelViews, String(data.pageviews)],
                    [copy.funnelInquiries, String(data.inquiries)],
                    [copy.funnelQuotes, String(data.quotesSent)],
                  ].map(([label, value]) => (
                    <div key={label} className="flex items-center justify-between gap-3 py-2">
                      <dt className="text-ink-muted">{label}</dt>
                      <dd className="font-semibold text-ink">{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-1 text-xs text-ink-muted">{copy.viewsNote}</p>
              </>
            ) : (
              <>
                <p className="mt-2 text-base font-medium text-ink">{copy.emptyTitle}</p>
                <p className="mt-1 text-sm text-ink-muted">{copy.emptyBody}</p>
              </>
            )}
            <div className="mt-4">
              <Link
                href="/analytics"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.emptyAction}
              </Link>
            </div>
          </section>
        </div>
      ) : null}

      {viewState === 'error' ? (
        <section data-view-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-5 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
            {copy.errorMessage}
          </p>
          <button
            type="button"
            data-action="retry"
            onClick={() => setViewState('empty')}
            className="ui-interactive ui-press-outline mt-4 inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {allCopy.reload}
          </button>
        </section>
      ) : null}
    </div>
  )
}
