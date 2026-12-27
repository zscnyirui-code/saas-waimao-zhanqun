import type { ReactNode } from 'react'
import { WwwShell } from '@/components/www-shell'
import { getDetailPagesCopy, type HelpArticleDetailRecord, type HelpBadgeTone } from './detail-pages-model'
import { GuideMarkdown } from './guide-markdown'

function resolveBadgeToneClass(tone: HelpBadgeTone): string {
  switch (tone) {
    case 'danger':
      return 'bg-danger-soft text-danger'
    case 'ok':
      return 'bg-ok-soft text-ok'
    default:
      return 'bg-info-soft text-info'
  }
}

export function HelpArticleDetailView({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  article,
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  article: HelpArticleDetailRecord
}) {
  const ui = getDetailPagesCopy(locale).helpUi
  const badgeToneClass = resolveBadgeToneClass(article.badgeTone)

  return (
    <WwwShell locale={locale} activePath="/help" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <article>
        <header className="border-b border-line bg-surface px-4 py-10 md:px-8 md:py-14">
          <div className="mx-auto max-w-5xl space-y-5">
            <nav aria-label={ui.breadcrumbsNavLabel}>
              <ol className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                <li>
                  <a
                    href="/help"
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-2.5 font-medium text-ink underline-offset-4 hover:bg-surface-hover hover:underline"
                  >
                    {ui.breadcrumbHelp}
                  </a>
                </li>
                <li className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="text-ink-subtle">
                    /
                  </span>
                  <a
                    href={`/help/${article.slug}`}
                    aria-current="page"
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-surface-muted px-2.5 font-semibold text-ink"
                  >
                    {article.title}
                  </a>
                </li>
              </ol>
            </nav>

            <div className="flex flex-wrap items-center gap-2.5">
              <p className="text-xs font-medium text-brand-strong">{ui.eyebrow}</p>
              <span className={`inline-flex rounded-[var(--radius-pill)] px-3 py-0.5 text-xs font-medium ${badgeToneClass}`}>{article.categoryBadge}</span>
              <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-0.5 text-xs font-medium text-ink-muted">
                {article.readingTimeLabel}
              </span>
            </div>

            <h1 className="max-w-4xl text-[26px] font-bold leading-[34px] text-ink md:text-[38px] md:leading-[46px]">{article.title}</h1>
            <p className="max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{article.summary}</p>
          </div>
        </header>

        <div className="mx-auto max-w-5xl space-y-8 px-4 py-10 md:px-8 md:py-12">
          <div className="rounded-[var(--radius-card)] border border-line bg-warn-soft p-5 text-sm leading-6 text-warn">
            <p className="font-medium">{article.guardrailNotice}</p>
          </div>

          <div className="grid gap-8 lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start">
            <nav
              aria-label={ui.tocNavLabel}
              className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] lg:sticky lg:top-6"
            >
              <h2 className="text-sm font-bold text-ink">{ui.tocHeading}</h2>
              <ol className="mt-3 space-y-1.5 text-xs">
                {article.tocItems.map((item) => (
                  <li key={item.anchorId}>
                    <a
                      href={`#${item.anchorId}`}
                      className="ui-interactive flex min-h-11 items-center rounded-[var(--radius-control)] px-3 py-2 font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
                    >
                      {item.label}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>

            <div className="space-y-6">
              {article.sections.map((section) => (
                <section
                  id={section.anchorId}
                  key={section.anchorId}
                  className="scroll-mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
                >
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                    {section.stepNumber}
                  </span>
                  <h2 className="mt-3 text-lg font-bold text-ink">{section.heading}</h2>
                  <p className="mt-2.5 text-sm leading-6 text-ink-muted">{section.body}</p>

                  <div className="mt-5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                    <h3 className="text-xs font-bold text-ink">{ui.checklistHeading}</h3>
                    <ul className="mt-2.5 space-y-2 text-sm leading-6 text-ink-muted">
                      {section.checklist.map((point) => (
                        <li key={point} className="flex items-start gap-2">
                          <span aria-hidden="true" className="mt-1 text-xs font-bold text-brand-strong">
                            •
                          </span>
                          <span>{point}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              ))}
            </div>
          </div>

          <nav aria-label={ui.relatedNavLabel} className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <h2 className="text-lg font-bold text-ink">{ui.relatedHeading}</h2>
            <ul className="mt-4 grid gap-4 md:grid-cols-2">
              {article.relatedArticles.map((rel) => (
                <li key={rel.slug} className="flex flex-col justify-between rounded-[var(--radius-control)] border border-line bg-canvas p-5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                        {rel.categoryBadge}
                      </span>
                      <span className="text-xs text-ink-muted">{rel.readingTimeLabel}</span>
                    </div>
                    <h3 className="mt-2.5 text-base font-bold text-ink">{rel.title}</h3>
                    <p className="mt-1.5 text-sm leading-6 text-ink-muted">{rel.summary}</p>
                  </div>
                  <div className="mt-4">
                    <a
                      href={rel.href}
                      className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                    >
                      {ui.relatedAction}
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </nav>

          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <h2 className="text-lg font-bold text-ink">{ui.ctaSectionHeading}</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-muted">{ui.ctaSectionBody}</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <a
                href="/join"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {ui.primaryJoinCta}
              </a>
              <a
                href="/help"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {ui.secondaryHelpCta}
              </a>
            </div>
          </div>
        </div>
      </article>
    </WwwShell>
  )
}

/** An article written in Ops. Its text is shown as text: markup in it is never interpreted. */
export function PublishedHelpArticleView({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  article,
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  article: { readonly title: string; readonly body: string }
}) {
  const ui = getDetailPagesCopy(locale).helpUi

  return (
    <WwwShell locale={locale} activePath="/help" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <article className="mx-auto max-w-3xl space-y-6 px-4 py-10 md:px-8 md:py-14">
        <a
          href="/help"
          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-2.5 text-xs font-medium text-ink underline-offset-4 hover:bg-surface-hover hover:underline"
        >
          {ui.breadcrumbHelp}
        </a>
        <h1 className="[overflow-wrap:anywhere] text-[26px] font-bold leading-[34px] text-ink md:text-[38px] md:leading-[46px]">{article.title}</h1>
        <div className="space-y-3 [overflow-wrap:anywhere] rounded-[var(--radius-card)] border border-line bg-surface p-6 text-sm leading-7 text-ink shadow-[var(--shadow-card)]">
          <GuideMarkdown source={article.body} adminUrl={adminUrl} />
        </div>
      </article>
    </WwwShell>
  )
}

export function HelpArticleNotFoundView({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
}) {
  const ui = getDetailPagesCopy(locale).helpUi

  return (
    <WwwShell locale={locale} activePath="/help" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <div className="px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto max-w-2xl rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)] md:p-8">
          <nav aria-label={ui.breadcrumbsNavLabel} className="mb-4">
            <ol className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
              <li>
                <a
                  href="/help"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-2.5 font-medium text-ink underline-offset-4 hover:bg-surface-hover hover:underline"
                >
                  {ui.breadcrumbHelp}
                </a>
              </li>
            </ol>
          </nav>
          <p className="text-xs font-medium text-brand-strong">{ui.notFoundEyebrow}</p>
          <h1 className="mt-2 text-[28px] font-bold leading-[36px] text-ink">{ui.notFoundTitle}</h1>
          <p className="mt-3 text-sm leading-6 text-ink-muted">{ui.notFoundBody}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a
              href="/help"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {ui.notFoundBackCta}
            </a>
            <a
              href="/join"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {ui.notFoundJoinCta}
            </a>
          </div>
        </div>
      </div>
    </WwwShell>
  )
}
