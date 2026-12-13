'use client'

import { useEffect, useState } from 'react'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import type { OpsSectionSlug } from './ops-nav'

export type OpsViewState = 'loading' | 'empty' | 'error'

export function parseOpsViewState(raw?: string | string[]): OpsViewState {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'loading' || value === 'error') return value
  return 'empty'
}

/**
 * 平台运营台统一三态面板（Figma 2:6 · 加载骨架 / 引导空态 / 带重试出错态）：
 * - 加载态：原生 indeterminate <progress>（mwg: spinner）+ aria-busy 骨架表格行
 * - 空态：清晰引导文案，不伪造租户数或告警数，不含模拟/联调原型文案
 * - 出错态：role="alert" + 「重新加载」重试按钮
 */
export function OpsTriStatePanel({ section, locale, initialState = 'empty' }: { section: OpsSectionSlug; locale: string; initialState?: OpsViewState }) {
  const copy = locale === 'en' ? en : zhCN
  const item = copy.sections[section]
  const [viewState, setViewState] = useState<OpsViewState>(initialState)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  if (viewState === 'loading') {
    return (
      <section data-ops-state="loading" aria-busy="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
        <div className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.loadingLabel} className="h-2 w-28 accent-brand" />
          <span>{copy.loadingLabel}</span>
        </div>
        <div className="mt-5 space-y-3">
          {[0, 1, 2, 3].map((row) => (
            <div
              key={row}
              data-ops-skeleton=""
              aria-hidden="true"
              className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4"
            >
              <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      </section>
    )
  }

  if (viewState === 'error') {
    return (
      <section data-ops-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-6 shadow-[var(--shadow-card)]">
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-sm text-danger">
          {item.errorMessage}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-ops-action="retry"
            onClick={() => setViewState('empty')}
            className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.reload}
          </button>
          {section !== 'overview' ? (
            <a
              href="/"
              className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] px-3 text-sm font-medium text-brand hover:text-brand-strong"
            >
              {copy.viewOverview}
            </a>
          ) : null}
        </div>
      </section>
    )
  }

  return (
    <section data-ops-state="empty" className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 shadow-[var(--shadow-card)]">
      <h2 className="text-base font-medium text-ink">{item.emptyTitle}</h2>
      <p className="mt-2 max-w-2xl text-sm text-ink-muted">{item.emptyBody}</p>
      {section !== 'overview' ? (
        <div className="mt-5">
          <a
            href="/"
            className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.viewOverview}
          </a>
        </div>
      ) : null}
    </section>
  )
}
