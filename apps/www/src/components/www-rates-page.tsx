import type { ReactNode } from 'react'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * /rates 模型公开价目表与计量规则页（Figma 2:5 · 54:54 / 237:73497）：
 * 涨价提前 30 天公告承诺、原价 × 1.30 统一加价率、输入输出 token 分计、
 * 国际/境内模型独立核验、1.5 倍熔断确认与第三方按次规则（不伪造当日供应商报价）。
 */
export function WwwRatesPage({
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
  const copy = getWwwCopy(locale).pages.rates

  const rules = [
    { title: copy.rule1Title, body: copy.rule1Body },
    { title: copy.rule2Title, body: copy.rule2Body },
    { title: copy.rule3Title, body: copy.rule3Body },
    { title: copy.rule4Title, body: copy.rule4Body },
  ]

  const rows = [
    { item: copy.row1Item, meter: copy.row1Meter, markup: copy.row1Markup, compliance: copy.row1Compliance },
    { item: copy.row2Item, meter: copy.row2Meter, markup: copy.row2Markup, compliance: copy.row2Compliance },
    { item: copy.row3Item, meter: copy.row3Meter, markup: copy.row3Markup, compliance: copy.row3Compliance },
    { item: copy.row4Item, meter: copy.row4Meter, markup: copy.row4Markup, compliance: copy.row4Compliance },
    { item: copy.row5Item, meter: copy.row5Meter, markup: copy.row5Markup, compliance: copy.row5Compliance },
  ]

  return (
    <WwwShell locale={locale} activePath="/rates" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-3 py-0.5 text-xs font-medium text-ok">{copy.noticeBadge}</span>
          </div>
          <h1 className="mt-2 max-w-4xl text-[28px] font-bold leading-[36px] text-ink md:text-[36px] md:leading-[44px]">{copy.title}</h1>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{copy.subtitle}</p>
          <div className="mt-6 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
            <p className="text-xs font-medium text-ink-muted">{copy.formulaLabel}</p>
            <p className="mt-1 text-sm font-medium text-ink">{copy.formulaValue}</p>
          </div>
        </div>
      </section>

      <section id="rules" aria-labelledby="rates-rules-heading" className="px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <h2 id="rates-rules-heading" className="type-h1 text-ink">
            {copy.rulesHeading}
          </h2>
          <div className="mt-6 grid gap-4 md:grid-cols-2">
            {rules.map((rule) => (
              <article key={rule.title} className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <h3 className="text-base font-bold text-ink">{rule.title}</h3>
                <p className="mt-2 text-sm leading-6 text-ink-muted">{rule.body}</p>
              </article>
            ))}
          </div>

          <section
            aria-labelledby="rates-table-heading"
            className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="rates-table-heading" className="text-base font-bold text-ink">
              {copy.tableHeading}
            </h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                <caption className="sr-only">{copy.tableHeading}</caption>
                <thead>
                  <tr className="border-b border-line text-xs text-ink-muted">
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.colItem}
                    </th>
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.colMeter}
                    </th>
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.colMarkup}
                    </th>
                    <th scope="col" className="py-2.5 font-medium">
                      {copy.colCompliance}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((row) => (
                    <tr key={row.item}>
                      <td className="py-3 pr-4 font-medium text-ink">{row.item}</td>
                      <td className="py-3 pr-4 text-ink-muted">{row.meter}</td>
                      <td className="py-3 pr-4 font-medium text-brand-strong">{row.markup}</td>
                      <td className="py-3 text-ink-muted">{row.compliance}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-6 flex flex-wrap gap-3">
              <a
                href="/pricing"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.ctaPricing}
              </a>
              <a
                href="/help"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.ctaHelp}
              </a>
            </div>
          </section>
        </div>
      </section>
    </WwwShell>
  )
}
