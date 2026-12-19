'use client'

import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react'
import { buildJoinWizardHref, type MarketingIndustryId } from './join-handoff'
import { getWwwCopy, WwwShell } from './www-shell'

const INDUSTRY_FILTERS = ['all', 'lighting', 'appliances'] as const
type IndustryFilter = (typeof INDUSTRY_FILTERS)[number]

/**
 * /cases 外贸行业方案架构验证与经营示例页（UI-WW-04 · Figma 2:5 · 54:79 / 237:73549）：
 * - 严守诚实红线：显式标明「示例场景 · 非真实客户背书」，零虚构客户公司名、零假老板证言、零假 GMV/转化率百分比；
 * - 仅展示可核实的内置行业属性字典、解析格式、合规措辞守卫与买家端结构化询盘架构；
 * - 支持键盘行业筛选与一键携带 industry 参数平滑跳转 /join 入驻向导。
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
  const normalizedLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = getWwwCopy(normalizedLocale).pages.cases

  const [activeFilter, setActiveFilter] = useState<IndustryFilter>('all')
  const filterRefs = useRef<Record<IndustryFilter, HTMLButtonElement | null>>({
    all: null,
    lighting: null,
    appliances: null,
  })

  const handleFilterKeyDown = (current: IndustryFilter, event: KeyboardEvent<HTMLButtonElement>) => {
    const idx = INDUSTRY_FILTERS.indexOf(current)
    let nextIdx = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIdx = (idx + 1) % INDUSTRY_FILTERS.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIdx = (idx - 1 + INDUSTRY_FILTERS.length) % INDUSTRY_FILTERS.length
    } else if (event.key === 'Home') {
      nextIdx = 0
    } else if (event.key === 'End') {
      nextIdx = INDUSTRY_FILTERS.length - 1
    }
    if (nextIdx >= 0) {
      event.preventDefault()
      const target = INDUSTRY_FILTERS[nextIdx]
      if (target) {
        setActiveFilter(target)
        filterRefs.current[target]?.focus()
      }
    }
  }

  const filterButtons: ReadonlyArray<{ id: IndustryFilter; label: string }> = [
    { id: 'all', label: copy.filterAll },
    { id: 'lighting', label: copy.filterLighting },
    { id: 'appliances', label: copy.filterAppliances },
  ]

  const caseBlueprints: ReadonlyArray<{
    id: MarketingIndustryId
    tag: string
    title: string
    summary: string
    points: readonly string[]
    flow: string
    templateHref: string
    templateCta: string
    joinCta: string
  }> = [
    {
      id: 'lighting',
      tag: copy.lightingTag,
      title: copy.lightingTitle,
      summary: copy.lightingSummary,
      points: [copy.lightingPoint1, copy.lightingPoint2],
      flow: copy.lightingFlow,
      templateHref: '/templates#lighting',
      templateCta: copy.lightingCta,
      joinCta: copy.lightingJoinCta,
    },
    {
      id: 'appliances',
      tag: copy.applianceTag,
      title: copy.applianceTitle,
      summary: copy.applianceSummary,
      points: [copy.appliancePoint1, copy.appliancePoint2],
      flow: copy.applianceFlow,
      templateHref: '/templates#appliances',
      templateCta: copy.applianceCta,
      joinCta: copy.applianceJoinCta,
    },
  ]

  const visibleBlueprints = activeFilter === 'all' ? caseBlueprints : caseBlueprints.filter((item) => item.id === activeFilter)

  const archRows = [
    { dim: copy.archRow1Dim, lighting: copy.archRow1Lighting, appliances: copy.archRow1Appliances },
    { dim: copy.archRow2Dim, lighting: copy.archRow2Lighting, appliances: copy.archRow2Appliances },
    { dim: copy.archRow3Dim, lighting: copy.archRow3Lighting, appliances: copy.archRow3Appliances },
    { dim: copy.archRow4Dim, lighting: copy.archRow4Lighting, appliances: copy.archRow4Appliances },
  ]

  return (
    <WwwShell locale={normalizedLocale} activePath="/cases" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-wrap items-center gap-3">
            <p className="type-caption font-medium text-brand-strong">{copy.eyebrow}</p>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{copy.disclaimerBadge}</span>
          </div>
          <h1 className="type-display-hero max-md:text-[1.75rem] max-md:leading-[2.25rem] mt-2 max-w-4xl text-ink">{copy.title}</h1>
          <p className="type-body mt-4 max-w-3xl text-ink-muted md:text-base">{copy.subtitle}</p>

          <div data-honesty-guard="true" className="mt-6 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
            <p className="type-body-strong text-ink">{copy.honestyHeading}</p>
            <p className="type-body mt-1 text-ink-muted">{copy.honestyBody}</p>
          </div>
        </div>
      </section>

      <section aria-label={copy.eyebrow} className="px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <fieldset>
            <legend className="sr-only">{copy.filterGroupLabel}</legend>
            <div className="inline-flex flex-wrap gap-2">
              {filterButtons.map((btn) => (
                <button
                  key={btn.id}
                  ref={(el) => {
                    filterRefs.current[btn.id] = el
                  }}
                  type="button"
                  data-industry-filter={btn.id}
                  aria-pressed={activeFilter === btn.id}
                  onClick={() => setActiveFilter(btn.id)}
                  onKeyDown={(e) => handleFilterKeyDown(btn.id, e)}
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:border-brand aria-pressed:bg-brand aria-pressed:text-on-brand"
                >
                  {btn.label}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            {visibleBlueprints.map((item) => {
              const joinHref = buildJoinWizardHref({
                plan: 'growth',
                industry: item.id,
                lang: normalizedLocale,
                from: 'cases',
              })
              return (
                <article
                  key={item.id}
                  data-case-card={item.id}
                  className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
                >
                  <span className="inline-flex w-fit rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{item.tag}</span>
                  <h2 className="type-h2 mt-3 text-ink">{item.title}</h2>
                  <p className="type-body mt-2 text-ink-muted">{item.summary}</p>
                  <ul className="type-body mt-4 flex-1 space-y-2.5 text-ink-muted">
                    {item.points.map((pt) => (
                      <li key={pt}>• {pt}</li>
                    ))}
                  </ul>
                  <p className="type-caption mt-5 rounded-[var(--radius-control)] bg-canvas px-4 py-3 text-ink">{item.flow}</p>
                  <div className="mt-5 flex flex-wrap gap-3">
                    <a
                      href={joinHref}
                      data-case-join={item.id}
                      className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                    >
                      {item.joinCta}
                    </a>
                    <a
                      href={item.templateHref}
                      className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                    >
                      {item.templateCta}
                    </a>
                  </div>
                </article>
              )
            })}
          </div>

          <section
            aria-labelledby="cases-arch-table-heading"
            className="mt-10 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="cases-arch-table-heading" className="type-display-section text-ink">
              {copy.archTableHeading}
            </h2>
            <p className="type-body mt-2 text-ink-muted">{copy.archTableNote}</p>

            {/* biome-ignore lint/a11y/useSemanticElements: mwg responsive-table 可滚动表格区域需显式 role="region" */}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table 要求窄屏横向滚动容器可由纯键盘聚焦滚动 */}
            <div tabIndex={0} role="region" aria-labelledby="cases-arch-table-heading" className="mt-4 overflow-x-auto">
              <table data-cases-architecture-table="true" className="w-full min-w-[600px] border-collapse text-left text-sm">
                <caption className="sr-only">{copy.archTableHeading}</caption>
                <thead>
                  <tr className="border-b border-line text-xs text-ink-muted">
                    <th scope="col" className="py-3 pr-4 font-medium">
                      {copy.archColDimension}
                    </th>
                    <th scope="col" className="py-3 pr-4 font-medium">
                      {copy.archColLighting}
                    </th>
                    <th scope="col" className="py-3 font-medium">
                      {copy.archColAppliances}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {archRows.map((row) => (
                    <tr key={row.dim}>
                      <th scope="row" className="py-3 pr-4 font-medium text-ink">
                        {row.dim}
                      </th>
                      <td className="py-3 pr-4 text-ink-muted">{row.lighting}</td>
                      <td className="py-3 text-ink-muted">{row.appliances}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="mt-8 flex flex-wrap gap-3">
            <a
              href="/templates"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.ctaTemplates}
            </a>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.ctaHome}
            </a>
          </div>
        </div>
      </section>
    </WwwShell>
  )
}
