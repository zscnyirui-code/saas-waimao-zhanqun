'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:3] · M13 移动数据漏斗切片与快捷导航，挂载于 /mobile/analytics。
// 诚实展示未接入（—），全部交互按钮 min-h-11（>=44px），390x844 零横向溢出。
import Link from 'next/link'
import { useState } from 'react'
import type { MobileSlices } from '@/components/mobile/mobile-analytics-types'
import { Button } from '@/components/ui/button'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

type SliceKey = 'channel' | 'country' | 'product'
const SLICES: readonly SliceKey[] = ['channel', 'country', 'product']

export function MobileAnalyticsDetailPanel({ locale, slices }: { locale: string; slices?: MobileSlices | null }) {
  const copy = locale === 'en' ? en : zhCN
  const [slice, setSlice] = useState<SliceKey>('channel')
  const activeRow = copy.rows[slice]
  const parts =
    slice === 'channel'
      ? slices?.channel.map((c) => `${copy.channels[c.key as keyof typeof copy.channels] ?? c.key} ${c.views}`)
      : slice === 'product'
        ? slices?.product.map((p) => `${p.name} ${p.views}`)
        : slices?.country.map((c) => `${new Intl.DisplayNames([locale], { type: 'region' }).of(c.code) ?? c.code} ${c.views}`)

  return (
    <div className="mx-auto mt-4 w-full max-w-2xl space-y-4">
      <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="space-y-1">
          <h2 className="type-h3 text-ink">{copy.title}</h2>
          <p className="text-xs text-ink-muted">{copy.subtitle}</p>
        </div>

        {/* biome-ignore lint/a11y/useSemanticElements: 分段切片按钮组使用 role="group" + aria-pressed */}
        <div role="group" aria-label={copy.sliceLabel} className="grid grid-cols-3 gap-1.5 rounded-[var(--radius-control)] bg-surface-muted p-1">
          {SLICES.map((key) => {
            const active = slice === key
            return (
              <button
                key={key}
                type="button"
                data-mobile-analytics-slice={key}
                aria-pressed={active}
                onClick={() => setSlice(key)}
                className="ui-interactive min-h-11 rounded-[calc(var(--radius-control)-2px)] px-2 text-xs font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-[var(--shadow-card)]"
              >
                {copy.slices[key]}
              </button>
            )
          })}
        </div>

        <article className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <p className="text-xs text-ink-muted">{activeRow.label}</p>
          <p data-mobile-analytics-value="" className="type-h3 mt-1.5 text-ink [overflow-wrap:anywhere]">
            {parts?.length ? parts.join(' · ') : activeRow.value}
          </p>
          <p className="mt-1 text-xs text-ink-subtle">{activeRow.note}</p>
        </article>
      </section>

      <section className="space-y-2.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <h2 className="text-sm font-medium text-ink">{copy.shortcutsTitle}</h2>
        <div className="grid grid-cols-2 gap-2">
          <Button asChild variant="outline" className="min-h-11 w-full">
            <Link href="/seo">{copy.shortcuts.seo}</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11 w-full">
            <Link href="/mobile/chat">{copy.shortcuts.chat}</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11 w-full">
            <Link href="/mobile/quotes">{copy.shortcuts.quotes}</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11 w-full">
            <Link href="/onboarding">{copy.shortcuts.onboarding}</Link>
          </Button>
        </div>
      </section>
    </div>
  )
}
