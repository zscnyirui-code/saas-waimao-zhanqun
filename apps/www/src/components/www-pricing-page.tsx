import { PublicPriceSection, type PublicPrices } from './public-price-table'

;('use client')

import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react'
import { buildJoinWizardHref, MARKETING_BILLING_CYCLES, MARKETING_PLAN_IDS, type MarketingBillingCycle, type MarketingPlanId } from './join-handoff'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * /pricing 按量付费与价格方案对比页（UI-WW-01 · Figma 2:5 · 15:119 / 237:73445）：
 * - 三档开通方案预设（建站起步档 / 询盘增长档 / 全渠道经营档）与语义功能对比矩阵表；
 * - 键盘无障碍切换预算周期视图（按月 / 按年零锁定期）与高亮对比列，点击 CTA 携带准确 plan/billing/lang/from 跳入 /join；
 * - 严守平台核心功能免费无月费、模型与第三方按次原价 +30%、执行前预估、1.5 倍再确认与计量单位非报价说明。
 */
export function WwwPricingPage({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  prices = null,
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  /** A5-04 prices in force; null when they could not be loaded */
  prices?: PublicPrices | null
}) {
  const normalizedLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = getWwwCopy(normalizedLocale).pages.pricing

  const [billing, setBilling] = useState<MarketingBillingCycle>('monthly')
  const [selectedPlan, setSelectedPlan] = useState<MarketingPlanId>('growth')

  const billingRefs = useRef<Record<MarketingBillingCycle, HTMLButtonElement | null>>({
    monthly: null,
    annual: null,
  })
  const tierRefs = useRef<Record<MarketingPlanId, HTMLButtonElement | null>>({
    starter: null,
    growth: null,
    scale: null,
  })

  const handleBillingKeyDown = (current: MarketingBillingCycle, event: KeyboardEvent<HTMLButtonElement>) => {
    const idx = MARKETING_BILLING_CYCLES.indexOf(current)
    let nextIdx = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIdx = (idx + 1) % MARKETING_BILLING_CYCLES.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIdx = (idx - 1 + MARKETING_BILLING_CYCLES.length) % MARKETING_BILLING_CYCLES.length
    } else if (event.key === 'Home') {
      nextIdx = 0
    } else if (event.key === 'End') {
      nextIdx = MARKETING_BILLING_CYCLES.length - 1
    }
    if (nextIdx >= 0) {
      event.preventDefault()
      const target = MARKETING_BILLING_CYCLES[nextIdx]
      if (target) {
        setBilling(target)
        billingRefs.current[target]?.focus()
      }
    }
  }

  const handleTierKeyDown = (current: MarketingPlanId, event: KeyboardEvent<HTMLButtonElement>) => {
    const idx = MARKETING_PLAN_IDS.indexOf(current)
    let nextIdx = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIdx = (idx + 1) % MARKETING_PLAN_IDS.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIdx = (idx - 1 + MARKETING_PLAN_IDS.length) % MARKETING_PLAN_IDS.length
    } else if (event.key === 'Home') {
      nextIdx = 0
    } else if (event.key === 'End') {
      nextIdx = MARKETING_PLAN_IDS.length - 1
    }
    if (nextIdx >= 0) {
      event.preventDefault()
      const target = MARKETING_PLAN_IDS[nextIdx]
      if (target) {
        setSelectedPlan(target)
        tierRefs.current[target]?.focus()
      }
    }
  }

  const planUnitText = billing === 'annual' ? copy.planUnitAnnual : copy.planUnitMonthly

  const plans: ReadonlyArray<{
    id: MarketingPlanId
    name: string
    badge: string
    recommended?: boolean
    desc: string
    features: readonly string[]
    ctaLabel: string
  }> = [
    {
      id: 'starter',
      name: copy.planStarterName,
      badge: copy.planStarterTag,
      desc: copy.planStarterDesc,
      features: [copy.planStarterFeat1, copy.planStarterFeat2, copy.planStarterFeat3],
      ctaLabel: copy.planStarterCta,
    },
    {
      id: 'growth',
      name: copy.planGrowthName,
      badge: copy.planGrowthBadge,
      recommended: true,
      desc: copy.planGrowthDesc,
      features: [copy.planGrowthFeat1, copy.planGrowthFeat2, copy.planGrowthFeat3],
      ctaLabel: copy.planGrowthCta,
    },
    {
      id: 'scale',
      name: copy.planScaleName,
      badge: copy.planScaleTag,
      desc: copy.planScaleDesc,
      features: [copy.planScaleFeat1, copy.planScaleFeat2, copy.planScaleFeat3],
      ctaLabel: copy.planScaleCta,
    },
  ]

  const matrixRows = [
    { label: copy.matrixRow1Label, starter: copy.matrixRow1Starter, growth: copy.matrixRow1Growth, scale: copy.matrixRow1Scale },
    { label: copy.matrixRow2Label, starter: copy.matrixRow2Starter, growth: copy.matrixRow2Growth, scale: copy.matrixRow2Scale },
    { label: copy.matrixRow3Label, starter: copy.matrixRow3Starter, growth: copy.matrixRow3Growth, scale: copy.matrixRow3Scale },
    { label: copy.matrixRow4Label, starter: copy.matrixRow4Starter, growth: copy.matrixRow4Growth, scale: copy.matrixRow4Scale },
    { label: copy.matrixRow5Label, starter: copy.matrixRow5Starter, growth: copy.matrixRow5Growth, scale: copy.matrixRow5Scale },
    { label: copy.matrixRow6Label, starter: copy.matrixRow6Starter, growth: copy.matrixRow6Growth, scale: copy.matrixRow6Scale },
    { label: copy.matrixRow7Label, starter: copy.matrixRow7Starter, growth: copy.matrixRow7Growth, scale: copy.matrixRow7Scale },
  ]

  const units = [
    { cat: copy.unitRow1Cat, unit: copy.unitRow1Unit, rule: copy.unitRow1Rule },
    { cat: copy.unitRow2Cat, unit: copy.unitRow2Unit, rule: copy.unitRow2Rule },
    { cat: copy.unitRow3Cat, unit: copy.unitRow3Unit, rule: copy.unitRow3Rule },
    { cat: copy.unitRow4Cat, unit: copy.unitRow4Unit, rule: copy.unitRow4Rule },
    { cat: copy.unitRow5Cat, unit: copy.unitRow5Unit, rule: copy.unitRow5Rule },
  ]

  return (
    <WwwShell locale={normalizedLocale} activePath="/pricing" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <p className="type-caption font-medium text-brand-strong">{copy.eyebrow}</p>
          <h1 className="type-display-hero max-md:text-[1.75rem] max-md:leading-[2.25rem] mt-2 max-w-3xl text-ink">{copy.title}</h1>
          <p className="type-body mt-4 max-w-3xl text-ink-muted md:text-base">{copy.subtitle}</p>
        </div>
      </section>

      <PublicPriceSection locale={normalizedLocale} prices={prices} />

      <section data-pricing-plans="true" aria-labelledby="pricing-plans-heading" className="border-b border-line bg-canvas px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-3xl">
              <h2 id="pricing-plans-heading" className="type-display-section text-ink">
                {copy.plansHeading}
              </h2>
              <p className="type-body mt-2 text-ink-muted">{copy.plansSubheading}</p>
            </div>

            <fieldset className="shrink-0">
              <legend className="sr-only">{copy.billingGroupLabel}</legend>
              <div className="inline-flex flex-wrap gap-1 rounded-[var(--radius-control)] border border-line-strong bg-surface p-1">
                <button
                  ref={(el) => {
                    billingRefs.current.monthly = el
                  }}
                  type="button"
                  data-billing-option="monthly"
                  aria-pressed={billing === 'monthly'}
                  onClick={() => setBilling('monthly')}
                  onKeyDown={(e) => handleBillingKeyDown('monthly', e)}
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[calc(var(--radius-control)-2px)] px-4 text-sm font-medium text-ink-muted hover:text-ink aria-pressed:bg-brand aria-pressed:text-on-brand"
                >
                  {copy.billingMonthlyLabel}
                </button>
                <button
                  ref={(el) => {
                    billingRefs.current.annual = el
                  }}
                  type="button"
                  data-billing-option="annual"
                  aria-pressed={billing === 'annual'}
                  onClick={() => setBilling('annual')}
                  onKeyDown={(e) => handleBillingKeyDown('annual', e)}
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[calc(var(--radius-control)-2px)] px-4 text-sm font-medium text-ink-muted hover:text-ink aria-pressed:bg-brand aria-pressed:text-on-brand"
                >
                  {copy.billingAnnualLabel}
                </button>
              </div>
            </fieldset>
          </div>

          <p data-billing-disclosure={billing} className="type-body mt-4 rounded-[var(--radius-control)] border border-line bg-surface px-4 py-3 text-ink">
            {billing === 'annual' ? copy.billingAnnualNote : copy.billingMonthlyNote}
          </p>

          <div className="mt-6 grid gap-5 lg:grid-cols-3">
            {plans.map((plan) => {
              const isSelected = selectedPlan === plan.id
              const joinHref = buildJoinWizardHref({
                plan: plan.id,
                billing,
                lang: normalizedLocale,
                from: 'pricing',
              })
              return (
                <article
                  key={plan.id}
                  data-plan-card={plan.id}
                  className={`flex flex-col rounded-[var(--radius-card)] bg-surface p-6 shadow-[var(--shadow-card)] ${
                    plan.recommended || isSelected ? 'border-2 border-brand' : 'border border-line'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="type-h2 text-ink">{plan.name}</h3>
                    <span
                      className={`rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                        plan.recommended ? 'bg-brand-soft text-brand-strong' : 'bg-surface-muted text-ink-muted'
                      }`}
                    >
                      {plan.badge}
                    </span>
                  </div>
                  <p className="type-body mt-2 text-ink-muted">{plan.desc}</p>
                  <div className="mt-5 flex flex-wrap items-baseline gap-2 border-b border-line pb-4">
                    <span className="type-metric text-ink">{copy.planPriceZero}</span>
                    <span className="type-caption text-ink-muted">{planUnitText}</span>
                  </div>
                  <ul className="type-body mt-4 flex-1 space-y-2.5 text-ink-muted">
                    {plan.features.map((feat) => (
                      <li key={feat}>✓ {feat}</li>
                    ))}
                  </ul>
                  <div className="mt-6">
                    <a
                      href={joinHref}
                      data-plan-cta={plan.id}
                      className={`ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] px-4 text-sm font-medium ${
                        plan.recommended
                          ? 'bg-brand text-on-brand hover:bg-brand-strong'
                          : 'border border-line-strong bg-surface text-ink hover:bg-surface-hover'
                      }`}
                    >
                      {plan.ctaLabel}
                    </a>
                  </div>
                </article>
              )
            })}
          </div>

          <section
            aria-labelledby="pricing-matrix-heading"
            className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div>
                <h3 id="pricing-matrix-heading" className="type-h2 text-ink">
                  {copy.matrixHeading}
                </h3>
                <p className="type-caption mt-1 text-ink-muted">{copy.matrixNote}</p>
              </div>

              <fieldset>
                <legend className="sr-only">{copy.tierFilterLabel}</legend>
                <div className="inline-flex flex-wrap gap-1.5">
                  {plans.map((plan) => (
                    <button
                      key={plan.id}
                      ref={(el) => {
                        tierRefs.current[plan.id] = el
                      }}
                      type="button"
                      data-tier-select={plan.id}
                      aria-pressed={selectedPlan === plan.id}
                      onClick={() => setSelectedPlan(plan.id)}
                      onKeyDown={(e) => handleTierKeyDown(plan.id, e)}
                      className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand-strong"
                    >
                      {plan.name}
                    </button>
                  ))}
                </div>
              </fieldset>
            </div>

            {/* biome-ignore lint/a11y/useSemanticElements: mwg responsive-table 可滚动表格区域需显式 role="region" */}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table 要求窄屏横向滚动容器可由纯键盘聚焦滚动 */}
            <div tabIndex={0} role="region" aria-labelledby="pricing-matrix-heading" className="mt-4 overflow-x-auto">
              <table data-pricing-comparison-table="true" className="w-full min-w-[600px] border-collapse text-left text-sm">
                <caption className="sr-only">{copy.matrixHeading}</caption>
                <thead>
                  <tr className="border-b border-line text-xs text-ink-muted">
                    <th scope="col" className="py-3 pr-4 font-medium">
                      {copy.matrixColFeature}
                    </th>
                    {plans.map((plan) => (
                      <th
                        key={plan.id}
                        scope="col"
                        data-plan-col={plan.id}
                        data-selected-col={selectedPlan === plan.id ? 'true' : 'false'}
                        className={`px-3 py-3 font-medium ${selectedPlan === plan.id ? 'bg-brand-soft text-brand-strong' : ''}`}
                      >
                        {plan.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {matrixRows.map((row) => (
                    <tr key={row.label}>
                      <th scope="row" className="py-3 pr-4 font-medium text-ink">
                        {row.label}
                      </th>
                      <td className={`px-3 py-3 ${selectedPlan === 'starter' ? 'bg-brand-soft font-medium text-ink' : 'text-ink-muted'}`}>{row.starter}</td>
                      <td className={`px-3 py-3 ${selectedPlan === 'growth' ? 'bg-brand-soft font-medium text-ink' : 'text-ink-muted'}`}>{row.growth}</td>
                      <td className={`px-3 py-3 ${selectedPlan === 'scale' ? 'bg-brand-soft font-medium text-ink' : 'text-ink-muted'}`}>{row.scale}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </section>

      <section aria-label={copy.eyebrow} className="px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <div className="grid gap-5 lg:grid-cols-3">
            <article className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
              <h2 className="type-h2 text-ink">{copy.cardPlatformTitle}</h2>
              <p className="type-caption mt-1 text-ink-muted">{copy.cardPlatformSubtitle}</p>
              <div className="mt-5 flex items-baseline gap-2 border-b border-line pb-4">
                <span className="type-metric text-ink">{copy.cardPlatformPrice}</span>
                <span className="type-caption text-ink-muted">{copy.cardPlatformUnit}</span>
              </div>
              <ul className="type-body mt-4 flex-1 space-y-2.5 text-ink-muted">
                <li>✓ {copy.cardPlatformItem1}</li>
                <li>✓ {copy.cardPlatformItem2}</li>
                <li>✓ {copy.cardPlatformItem3}</li>
                <li>✓ {copy.cardPlatformItem4}</li>
              </ul>
              <div className="mt-6">
                <a
                  href="/features"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.cardPlatformCta}
                </a>
              </div>
            </article>

            <article className="flex flex-col rounded-[var(--radius-card)] border-2 border-brand bg-surface p-6 shadow-[var(--shadow-card)]">
              <div className="flex items-center justify-between gap-2">
                <h2 className="type-h2 text-ink">{copy.cardModelTitle}</h2>
                <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">{copy.cardModelBadge}</span>
              </div>
              <p className="type-caption mt-1 text-ink-muted">{copy.cardModelSubtitle}</p>
              <div className="mt-5 flex items-baseline gap-2 border-b border-line pb-4">
                <span className="type-metric text-brand">{copy.cardModelPrice}</span>
                <span className="type-caption text-ink-muted">{copy.cardModelUnit}</span>
              </div>
              <ul className="type-body mt-4 flex-1 space-y-2.5 text-ink-muted">
                <li>✓ {copy.cardModelItem1}</li>
                <li>✓ {copy.cardModelItem2}</li>
                <li>✓ {copy.cardModelItem3}</li>
                <li>✓ {copy.cardModelItem4}</li>
                <li>✓ {copy.cardModelItem5}</li>
              </ul>
              <div className="mt-6">
                <a
                  href="/rates"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {copy.cardModelCta}
                </a>
              </div>
            </article>

            <article className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
              <h2 className="type-h2 text-ink">{copy.cardThirdTitle}</h2>
              <p className="type-caption mt-1 text-ink-muted">{copy.cardThirdSubtitle}</p>
              <div className="mt-5 flex items-baseline gap-2 border-b border-line pb-4">
                <span className="type-metric text-ink">{copy.cardThirdPrice}</span>
                <span className="type-caption text-ink-muted">{copy.cardThirdUnit}</span>
              </div>
              <ul className="type-body mt-4 flex-1 space-y-2.5 text-ink-muted">
                <li>✓ {copy.cardThirdItem1}</li>
                <li>✓ {copy.cardThirdItem2}</li>
                <li>✓ {copy.cardThirdItem3}</li>
                <li>✓ {copy.cardThirdItem4}</li>
              </ul>
              <div className="mt-6">
                <a
                  href="/rates#rules"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.cardThirdCta}
                </a>
              </div>
            </article>
          </div>

          <div className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <h2 className="type-h3 font-bold text-ink">{copy.walletHeading}</h2>
            <p className="type-body mt-2 text-ink-muted">{copy.walletBody}</p>
          </div>

          <section
            aria-labelledby="pricing-units-heading"
            className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="pricing-units-heading" className="type-h3 font-bold text-ink">
              {copy.unitsHeading}
            </h2>
            <p className="type-caption mt-1.5 text-ink-muted">{copy.unitsNote}</p>
            {/* biome-ignore lint/a11y/useSemanticElements: mwg responsive-table 可滚动表格区域需显式 role="region" */}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table 要求窄屏横向滚动容器可由纯键盘聚焦滚动 */}
            <div tabIndex={0} role="region" aria-labelledby="pricing-units-heading" className="mt-4 overflow-x-auto">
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
                      <th scope="row" className="py-3 pr-4 font-medium text-ink">
                        {row.cat}
                      </th>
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
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.ctaRates}
              </a>
              <a
                href={buildJoinWizardHref({ plan: selectedPlan, billing, lang: normalizedLocale, from: 'pricing' })}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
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
