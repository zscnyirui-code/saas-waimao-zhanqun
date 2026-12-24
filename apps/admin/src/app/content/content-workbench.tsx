import Link from 'next/link'
import en from './messages/content.en.json'
import zhCN from './messages/content.zh-CN.json'

export type ContentWorkbenchLocale = 'zh-CN' | 'en'

interface ContentEntryCardConfig {
  readonly id: 'products' | 'brand' | 'assets' | 'editor'
  readonly href: string
  readonly secondaryHref?: string
}

const ENTRY_CARDS: readonly ContentEntryCardConfig[] = [
  { id: 'products', href: '/products' },
  { id: 'brand', href: '/site/theme', secondaryHref: '/facts' },
  { id: 'assets', href: '/assets' },
  { id: 'editor', href: '/editor', secondaryHref: '/site/pages' },
] as const

/**
 * 商户内容工作台总览（UI-CT-01）：
 * - 桌面端 2×2 网格（md:grid-cols-2），手机端 390px 单列（grid-cols-1）无横向溢出
 * - 在汇总接口未接入时诚实展示「— · 未读取 / Not connected」，绝不伪造 0
 * - 全部交互链接均具备 min-h-11（>=44px）触控高度，严格走 Tokens v2
 */
/** Stored totals per card; null means the member may not read that record type. */
export type ContentCounts = Readonly<Record<ContentEntryCardConfig['id'], number | null>>

export function ContentWorkbench({ locale, counts }: { locale: ContentWorkbenchLocale; counts?: ContentCounts }) {
  const copy = locale === 'en' ? en : zhCN

  return (
    <div data-content-workbench="" className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
      <header className="space-y-1.5">
        <h1 className="type-h1 text-ink">{copy.title}</h1>
        <p className="type-body text-ink-muted">{counts ? copy.countsSubtitle : copy.subtitle}</p>
      </header>

      <p role="note" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
        {counts ? copy.countsNotice : copy.summaryNotice}
      </p>

      <section aria-label={copy.title} className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {ENTRY_CARDS.map((card) => {
          const cardCopy = copy.cards[card.id]
          const secondaryLabel = 'secondaryAction' in cardCopy ? cardCopy.secondaryAction : null

          const count = counts?.[card.id] ?? null

          return (
            <article
              key={card.id}
              data-content-entry-card={card.id}
              className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="type-h3 min-w-0 flex-1 break-words text-ink">{cardCopy.title}</h2>
                  {count !== null ? null : (
                    <span className="inline-flex shrink-0 items-center rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-1 text-xs font-medium text-ink-muted">
                      {counts ? copy.unavailableBadge : copy.notConnectedBadge}
                    </span>
                  )}
                </div>

                <div className="flex items-baseline gap-2">
                  <span className="text-xs text-ink-muted">{counts ? copy.totalLabel : copy.pendingCountLabel}</span>
                  <span data-content-pending-count={card.id} className="text-lg font-semibold tabular-nums text-ink-subtle">
                    {count ?? '—'}
                  </span>
                </div>

                <p className="type-body break-words text-ink-muted">{cardCopy.description}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Link
                  href={card.href}
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {cardCopy.action}
                </Link>

                {card.secondaryHref && secondaryLabel ? (
                  <Link
                    href={card.secondaryHref}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                  >
                    {secondaryLabel}
                  </Link>
                ) : null}
              </div>
            </article>
          )
        })}
      </section>
    </div>
  )
}
