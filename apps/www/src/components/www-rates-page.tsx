import type { ReactNode } from 'react'
import type { PublicPriceList } from '@/server/public-price-list'
import { buildJoinWizardHref } from './join-handoff'
import { followPublishedMarkup, WwwPriceList } from './www-price-list'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * /rates 模型公开价目表与资金不经手透明费率页（UI-WW-02 · Figma 2:5 · 54:54 / 237:73497）：
 * - 严守“平台不碰钱”架构原则，清晰区分平台零月费/预充值钱包按量（原价 × 1.30）与第三方 PSP 直连收单费率说明；
 * - 涨价提前 30 天公告承诺、输入输出 token 分计、国际/境内模型独立核验、1.5 倍熔断确认；
 * - 零隐藏收费、零伪造当日供应商报价、零编造第三方支付机构手续费率承诺。
 */
export function WwwRatesPage({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  priceList,
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  priceList?: PublicPriceList
}) {
  const normalizedLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = followPublishedMarkup(getWwwCopy(normalizedLocale).pages.rates, priceList)

  const pspCards = [
    { title: copy.pspCard1Title, badge: copy.pspCard1Badge, body: copy.pspCard1Body },
    { title: copy.pspCard2Title, badge: copy.pspCard2Badge, body: copy.pspCard2Body },
    { title: copy.pspCard3Title, badge: copy.pspCard3Badge, body: copy.pspCard3Body },
  ]

  const pspBoundaryRows = [
    { cat: copy.pspRow1Cat, collector: copy.pspRow1Collector, rule: copy.pspRow1Rule, flow: copy.pspRow1Flow },
    { cat: copy.pspRow2Cat, collector: copy.pspRow2Collector, rule: copy.pspRow2Rule, flow: copy.pspRow2Flow },
    { cat: copy.pspRow3Cat, collector: copy.pspRow3Collector, rule: copy.pspRow3Rule, flow: copy.pspRow3Flow },
  ]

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

  const joinHref = buildJoinWizardHref({
    plan: 'growth',
    billing: 'monthly',
    lang: normalizedLocale,
    from: 'rates',
  })

  return (
    <WwwShell locale={normalizedLocale} activePath="/rates" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-wrap items-center gap-3">
            <p className="type-caption font-medium text-brand-strong">{copy.eyebrow}</p>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-3 py-0.5 text-xs font-medium text-ok">{copy.noticeBadge}</span>
          </div>
          <h1 className="type-display-hero max-md:text-[1.75rem] max-md:leading-[2.25rem] mt-2 max-w-4xl text-ink">{copy.title}</h1>
          <p className="type-body mt-4 max-w-3xl text-ink-muted md:text-base">{copy.subtitle}</p>
          <div className="mt-6 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
            <p className="type-caption font-medium text-ink-muted">{copy.formulaLabel}</p>
            <p className="type-body-strong mt-1 text-ink">{copy.formulaValue}</p>
          </div>
        </div>
      </section>

      {priceList ? <WwwPriceList locale={normalizedLocale} priceList={priceList} /> : null}

      <section id="psp-boundary" data-psp-disclosure="true" aria-labelledby="rates-psp-heading" className="border-b border-line bg-canvas px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <h2 id="rates-psp-heading" className="type-display-section text-ink">
            {copy.pspHeading}
          </h2>
          <p className="type-body mt-3 max-w-4xl text-ink-muted">{copy.pspSubtitle}</p>

          <div className="mt-6 grid gap-4 lg:grid-cols-3">
            {pspCards.map((card) => (
              <article key={card.title} className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <span className="inline-flex w-fit rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                  {card.badge}
                </span>
                <h3 className="type-h2 mt-3 text-ink">{card.title}</h3>
                <p className="type-body mt-2 flex-1 text-ink-muted">{card.body}</p>
              </article>
            ))}
          </div>

          <section
            aria-labelledby="rates-boundary-table-heading"
            className="mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h3 id="rates-boundary-table-heading" className="type-h2 text-ink">
              {copy.pspTableHeading}
            </h3>
            {/* biome-ignore lint/a11y/useSemanticElements: mwg responsive-table 可滚动表格区域需显式 role="region" */}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table 要求窄屏横向滚动容器可由纯键盘聚焦滚动 */}
            <div tabIndex={0} role="region" aria-labelledby="rates-boundary-table-heading" className="mt-4 overflow-x-auto">
              <table data-rates-boundary-table="true" className="w-full min-w-[600px] border-collapse text-left text-sm">
                <caption className="sr-only">{copy.pspTableHeading}</caption>
                <thead>
                  <tr className="border-b border-line text-xs text-ink-muted">
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.pspColCategory}
                    </th>
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.pspColCollector}
                    </th>
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.pspColRule}
                    </th>
                    <th scope="col" className="py-2.5 font-medium">
                      {copy.pspColFundFlow}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {pspBoundaryRows.map((row) => (
                    <tr key={row.cat}>
                      <th scope="row" className="py-3 pr-4 font-medium text-ink">
                        {row.cat}
                      </th>
                      <td className="py-3 pr-4 text-ink-muted">{row.collector}</td>
                      <td className="py-3 pr-4 font-medium text-brand-strong">{row.rule}</td>
                      <td className="py-3 text-ink-muted">{row.flow}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </section>

      <section id="rules" aria-labelledby="rates-rules-heading" className="px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <h2 id="rates-rules-heading" className="type-display-section text-ink">
            {copy.rulesHeading}
          </h2>
          <div className="mt-6 grid gap-4 md:grid-cols-2">
            {rules.map((rule) => (
              <article key={rule.title} className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <h3 className="type-h3 font-bold text-ink">{rule.title}</h3>
                <p className="type-body mt-2 text-ink-muted">{rule.body}</p>
              </article>
            ))}
          </div>

          <section
            aria-labelledby="rates-table-heading"
            className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="rates-table-heading" className="type-h2 text-ink">
              {copy.tableHeading}
            </h2>
            {/* biome-ignore lint/a11y/useSemanticElements: mwg responsive-table 可滚动表格区域需显式 role="region" */}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table 要求窄屏横向滚动容器可由纯键盘聚焦滚动 */}
            <div tabIndex={0} role="region" aria-labelledby="rates-table-heading" className="mt-4 overflow-x-auto">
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
                      <th scope="row" className="py-3 pr-4 font-medium text-ink">
                        {row.item}
                      </th>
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
                href={joinHref}
                data-rates-join-cta="true"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.ctaJoinFromRates}
              </a>
              <a
                href="/pricing"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.ctaPricing}
              </a>
              <a
                href="/help"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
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
