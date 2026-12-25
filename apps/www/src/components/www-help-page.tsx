import type { ReactNode } from 'react'
import { helpExcerpt, type PublicHelpArticle } from '@/server/help-articles'
import { getDetailPagesCopy } from './detail-pages/detail-pages-model'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * /help 公开帮助文档与企业邮箱配置指南（Figma 2:5 · 54:107 / 237:73737）：
 * 按任务组织：域名绑定与企业邮箱保护（不删 MX、不转售邮箱）、收款连接与防电诈核验、社媒授权与主屏推送。
 */
export function WwwHelpPage({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  articles = [],
  query = '',
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  /** published from Ops; one with a built-in slug replaces that guide */
  articles?: readonly PublicHelpArticle[]
  /** what the visitor searched for; every word must appear in a guide */
  query?: string
}) {
  const copy = getWwwCopy(locale).pages.help
  const { relatedAction } = getDetailPagesCopy(locale).helpUi

  const builtIn = [
    {
      id: 'domain-email',
      badge: copy.domainBadge,
      badgeTone: 'bg-danger-soft text-danger',
      title: copy.domainTitle,
      steps: [copy.domainStep1, copy.domainStep2, copy.domainStep3],
    },
    {
      id: 'payments',
      badge: copy.paymentBadge,
      badgeTone: 'bg-ok-soft text-ok',
      title: copy.paymentTitle,
      steps: [copy.paymentStep1, copy.paymentStep2, copy.paymentStep3],
    },
    {
      id: 'social-push',
      badge: copy.socialBadge,
      badgeTone: 'bg-info-soft text-info',
      title: copy.socialTitle,
      steps: [copy.socialStep1, copy.socialStep2, copy.socialStep3],
    },
  ]
  const published = new Map(articles.map((a) => [a.slug, a]))
  const all = [
    ...builtIn.map((guide) => {
      const article = published.get(guide.id)
      return article
        ? { id: guide.id, badge: null, badgeTone: '', title: article.title, steps: [], excerpt: helpExcerpt(article.body), text: article.body }
        : { ...guide, excerpt: null, text: [guide.badge, ...guide.steps].join(' ') }
    }),
    ...articles
      .filter((a) => !builtIn.some((guide) => guide.id === a.slug))
      .map((a) => ({ id: a.slug, badge: null, badgeTone: '', title: a.title, steps: [], excerpt: helpExcerpt(a.body), text: a.body })),
  ]
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const guides = all.filter((guide) => words.every((word) => `${guide.title} ${guide.text}`.toLowerCase().includes(word)))

  return (
    <WwwShell locale={locale} activePath="/help" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
          <h1 className="mt-2 max-w-3xl text-[28px] font-bold leading-[36px] text-ink md:text-[40px] md:leading-[48px]">{copy.title}</h1>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{copy.subtitle}</p>
        </div>
      </section>

      <section aria-label={copy.eyebrow} className="px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <search>
            <form method="get" action="/help" className="mb-8 flex max-w-2xl flex-wrap items-end gap-3">
              <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1.5 text-sm font-medium text-ink">
                {copy.searchLabel}
                <input
                  type="search"
                  name="q"
                  defaultValue={query}
                  key={query}
                  maxLength={100}
                  enterKeyHint="search"
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base font-normal text-ink"
                />
              </label>
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.searchButton}
              </button>
            </form>
          </search>
          {guides.length === 0 ? (
            <p role="status" className="break-words text-sm leading-6 text-ink-muted">
              {copy.searchNone.replace('{query}', () => query.trim())}{' '}
              <a href="/help" className="inline-flex min-h-11 items-center font-medium text-ink underline underline-offset-4">
                {copy.searchClear}
              </a>
            </p>
          ) : null}
          <div className="grid gap-6 lg:grid-cols-3">
            {guides.map((guide) => (
              <article
                id={guide.id}
                key={guide.id}
                className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
              >
                {guide.badge ? (
                  <span className={`inline-flex w-fit rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${guide.badgeTone}`}>{guide.badge}</span>
                ) : null}
                <h2 className="mt-3 [overflow-wrap:anywhere] text-lg font-bold text-ink">{guide.title}</h2>
                {guide.excerpt === null ? (
                  <ul className="mt-4 flex-1 space-y-3 text-sm leading-6 text-ink-muted">
                    {guide.steps.map((step) => (
                      <li key={step}>• {step}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-4 line-clamp-4 flex-1 [overflow-wrap:anywhere] text-sm leading-6 text-ink-muted">{guide.excerpt}</p>
                )}
                <a
                  href={`/help/${guide.id}`}
                  className="ui-interactive mt-5 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {relatedAction}
                  <span className="sr-only">: {guide.title}</span>
                </a>
              </article>
            ))}
          </div>

          <section
            id="legal"
            aria-labelledby="help-legal-heading"
            className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="help-legal-heading" className="text-base font-bold text-ink">
              {copy.legalHeading}
            </h2>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{copy.legalBody}</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <a
                href="/status"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.ctaStatus}
              </a>
              <a
                href="/join"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.ctaJoin}
              </a>
            </div>
          </section>
        </div>
      </section>
    </WwwShell>
  )
}
