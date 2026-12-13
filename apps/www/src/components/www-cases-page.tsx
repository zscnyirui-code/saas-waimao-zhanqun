import type { ReactNode } from 'react'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * /cases 外贸工厂经营示例页（Figma 2:5 · 54:79 / 237:73549）：
 * 显式标明「示例场景 · 非真实客户背书」，呈现灯饰照明与小家电两大核心产业带经营示例。
 */
export function WwwCasesPage({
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
  const copy = getWwwCopy(locale).pages.cases

  return (
    <WwwShell locale={locale} activePath="/cases" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{copy.disclaimerBadge}</span>
          </div>
          <h1 className="mt-2 max-w-4xl text-[28px] font-bold leading-[36px] text-ink md:text-[36px] md:leading-[44px]">{copy.title}</h1>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{copy.subtitle}</p>
        </div>
      </section>

      <section aria-label={copy.eyebrow} className="px-4 py-12 md:px-8">
        <div className="mx-auto grid max-w-6xl gap-6 lg:grid-cols-2">
          <article className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <span className="inline-flex w-fit rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{copy.lightingTag}</span>
            <h2 className="mt-3 text-xl font-bold text-ink">{copy.lightingTitle}</h2>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{copy.lightingSummary}</p>
            <ul className="mt-4 flex-1 space-y-2.5 text-sm leading-6 text-ink-muted">
              <li>• {copy.lightingPoint1}</li>
              <li>• {copy.lightingPoint2}</li>
            </ul>
            <p className="mt-5 rounded-[var(--radius-control)] bg-canvas px-4 py-3 text-xs leading-5 text-ink">{copy.lightingFlow}</p>
            <div className="mt-5">
              <a
                href="/templates#lighting"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.lightingCta}
              </a>
            </div>
          </article>

          <article className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <span className="inline-flex w-fit rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{copy.applianceTag}</span>
            <h2 className="mt-3 text-xl font-bold text-ink">{copy.applianceTitle}</h2>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{copy.applianceSummary}</p>
            <ul className="mt-4 flex-1 space-y-2.5 text-sm leading-6 text-ink-muted">
              <li>• {copy.appliancePoint1}</li>
              <li>• {copy.appliancePoint2}</li>
            </ul>
            <p className="mt-5 rounded-[var(--radius-control)] bg-canvas px-4 py-3 text-xs leading-5 text-ink">{copy.applianceFlow}</p>
            <div className="mt-5">
              <a
                href="/templates#appliances"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.applianceCta}
              </a>
            </div>
          </article>
        </div>

        <div className="mx-auto mt-8 flex max-w-6xl flex-wrap gap-3">
          <a
            href="/templates"
            className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.ctaTemplates}
          </a>
          <a
            href="/"
            className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.ctaHome}
          </a>
        </div>
      </section>
    </WwwShell>
  )
}
