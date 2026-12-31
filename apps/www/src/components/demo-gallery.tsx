'use client'
// The twenty demos as cards, with a filter by trade. Without scripts every card shows.
import { useState } from 'react'

export interface DemoCard {
  readonly id: string
  readonly industry: string
  readonly name: string
  readonly trade: string
  readonly picture: string
  readonly alt: string
}

export function DemoGallery({
  cards,
  filterLabel,
  allLabel,
  sampleLabel,
  openLabel,
}: {
  cards: readonly DemoCard[]
  filterLabel: string
  allLabel: string
  sampleLabel: string
  openLabel: string
}) {
  const [trade, setTrade] = useState('all')
  const trades = [...new Map(cards.map((card) => [card.industry, card.trade]))]
  return (
    <>
      <fieldset className="mt-5">
        <legend className="sr-only">{filterLabel}</legend>
        <div className="flex flex-wrap gap-2">
          {[['all', allLabel] as const, ...trades].map(([value, label]) => (
            <button
              key={value}
              type="button"
              data-demo-filter={value}
              aria-pressed={trade === value}
              onClick={() => setTrade(value)}
              className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand aria-pressed:text-on-brand"
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <ul className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((card, n) => (
          <li
            key={card.id}
            data-demo-card={card.id}
            data-industry={card.industry}
            hidden={trade !== 'all' && trade !== card.industry}
            className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
          >
            {/* biome-ignore lint/performance/noImgElement: a small static picture made beforehand; next.config has images.unoptimized */}
            <img
              src={card.picture}
              alt={card.alt}
              width={640}
              height={400}
              fetchPriority={n === 0 ? 'high' : undefined}
              loading={n >= 4 ? 'lazy' : undefined}
              decoding="async"
              className="h-auto w-full border-b border-line bg-canvas"
            />
            <div className="space-y-2 p-4">
              <p className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-brand-strong">{card.trade}</span>
                <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{sampleLabel}</span>
              </p>
              <h3 className="text-lg font-bold text-ink">{card.name}</h3>
              <a
                href={`/templates/${card.id}`}
                aria-label={`${openLabel}: ${card.name}`}
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {openLabel}
              </a>
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}
