import type { ReactNode } from 'react'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * /pricing 按量付费与价格方案页（Figma 2:5 · 15:119 / 237:73445）：
 * 平台功能免费无月费、模型与第三方按次原价 +30%、执行前预估、1.5 倍再确认与计量单位非报价说明。
 */
export function WwwPricingPage({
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
  const copy = getWwwCopy(locale).pages.pricing

  const units = [
    { cat: copy.unitRow1Cat, unit: copy.unitRow1Unit, rule: copy.unitRow1Rule },
    { cat: copy.unitRow2Cat, unit: copy.unitRow2Unit, rule: copy.unitRow2Rule },
    { cat: copy.unitRow3Cat, unit: copy.unitRow3Unit, rule: copy.unitRow3Rule },
    { cat: copy.unitRow4Cat, unit: copy.unitRow4Unit, rule: copy.unitRow4Rule },
    { cat: copy.unitRow5Cat, unit: copy.unitRow5Unit, rule: copy.unitRow5Rule },
  ]

  return (
    <WwwShell locale={locale} activePath="/pricing" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
          <h1 className="mt-2 max-w-3xl text-[28px] font-bold leading-[36px] text-ink md:text-[40px] md:leading-[48px]">{copy.title}</h1>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{copy.subtitle}</p>
        </div>
      </section>

      <section aria-label={copy.eyebrow} className="px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <div className="grid gap-5 lg:grid-cols-3">
            <article className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
              <h2 className="text-lg font-bold text-ink">{copy.cardPlatformTitle}</h2>
              <p className="mt-1 text-xs text-ink-muted">{copy.cardPlatformSubtitle}</p>
              <div className="mt-5 flex items-baseline gap-2 border-b border-line pb-4">
                <span className="type-metric text-ink">{copy.cardPlatformPrice}</span>
                <span className="text-xs text-ink-muted">{copy.cardPlatformUnit}</span>
              </div>
              <ul className="mt-4 flex-1 space-y-2.5 text-sm text-ink-muted">
                <li>✓ {copy.cardPlatformItem1}</li>
                <li>✓ {copy.cardPlatformItem2}</li>
                <li>✓ {copy.cardPlatformItem3}</li>
                <li>✓ {copy.cardPlatformItem4}</li>
              </ul>
              <div className="mt-6">
                <a
                  href="/features"
                  className="ui-interactive inline-flex min-h-10 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.cardPlatformCta}
                </a>
              </div>
            </article>

            <article className="flex flex-col rounded-[var(--radius-card)] border-2 border-brand bg-surface p-6 shadow-[var(--shadow-card)]">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">{copy.cardModelTitle}</h2>
                <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">{copy.cardModelBadge}</span>
              </div>
              <p className="mt-1 text-xs text-ink-muted">{copy.cardModelSubtitle}</p>
              <div className="mt-5 flex items-baseline gap-2 border-b border-line pb-4">
                <span className="type-metric text-brand">{copy.cardModelPrice}</span>
                <span className="text-xs text-ink-muted">{copy.cardModelUnit}</span>
              </div>
              <ul className="mt-4 flex-1 space-y-2.5 text-sm text-ink-muted">
                <li>✓ {copy.cardModelItem1}</li>
                <li>✓ {copy.cardModelItem2}</li>
                <li>✓ {copy.cardModelItem3}</li>
                <li>✓ {copy.cardModelItem4}</li>
                <li>✓ {copy.cardModelItem5}</li>
              </ul>
              <div className="mt-6">
                <a
                  href="/rates"
                  className="ui-interactive inline-flex min-h-10 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {copy.cardModelCta}
                </a>
              </div>
            </article>

            <article className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
              <h2 className="text-lg font-bold text-ink">{copy.cardThirdTitle}</h2>
              <p className="mt-1 text-xs text-ink-muted">{copy.cardThirdSubtitle}</p>
              <div className="mt-5 flex items-baseline gap-2 border-b border-line pb-4">
                <span className="type-metric text-ink">{copy.cardThirdPrice}</span>
                <span className="text-xs text-ink-muted">{copy.cardThirdUnit}</span>
              </div>
              <ul className="mt-4 flex-1 space-y-2.5 text-sm text-ink-muted">
                <li>✓ {copy.cardThirdItem1}</li>
                <li>✓ {copy.cardThirdItem2}</li>
                <li>✓ {copy.cardThirdItem3}</li>
                <li>✓ {copy.cardThirdItem4}</li>
              </ul>
              <div className="mt-6">
                <a
                  href="/rates#rules"
                  className="ui-interactive inline-flex min-h-10 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.cardThirdCta}
                </a>
              </div>
            </article>
          </div>

          <div className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-bold text-ink">{copy.walletHeading}</h2>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{copy.walletBody}</p>
          </div>

          <section
            aria-labelledby="pricing-units-heading"
            className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="pricing-units-heading" className="text-base font-bold text-ink">
              {copy.unitsHeading}
            </h2>
            <p className="mt-1.5 text-xs text-ink-muted">{copy.unitsNote}</p>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[480px] border-collapse text-left text-sm">
                <caption className="sr-only">{copy.unitsHeading}</caption>
                <thead>
                  <tr className="border-b border-line text-xs text-ink-muted">
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.unitColCategory}
                    </th>
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.unitColUnit}
                    </th>
                    <th scope="col" className="py-2.5 font-medium">
                      {copy.unitColRule}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {units.map((row) => (
                    <tr key={row.cat}>
                      <td className="py-3 pr-4 font-medium text-ink">{row.cat}</td>
                      <td className="py-3 pr-4 text-ink-muted">{row.unit}</td>
                      <td className="py-3 text-ink-muted">{row.rule}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-6 flex flex-wrap gap-3">
              <a
                href="/rates"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.ctaRates}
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
