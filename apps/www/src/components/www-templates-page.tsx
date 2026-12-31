import { BUILTIN_DEMOS } from '@platform/renderer/builtin-demos'
import type { ReactNode } from 'react'
import { DemoGallery } from './demo-gallery'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * /templates 买家站行业模板预览页（Figma 2:5 · 237:73595 / 237:73645 / 237:73691）：
 * 显式标明「示例场景 · 非真实客户背书」，呈现工程灯饰（DL-12）与小家电目录双模板卡片。
 */
export function WwwTemplatesPage({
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
  const copy = getWwwCopy(locale).pages.templates

  const demoCards = BUILTIN_DEMOS.map((demo) => {
    const name = demo.name[locale === 'zh-CN' ? 'zh-CN' : 'en']
    return {
      id: demo.id,
      industry: demo.industry,
      name,
      trade: copy.demos.trades[demo.industry as keyof typeof copy.demos.trades],
      // STEP 2: replace with `/demo-pictures/${demo.id}.webp`, made by scripts/demo-pictures.mjs
      picture: '/demo-pictures/placeholder.svg',
      alt: copy.demos.alt.replace('{name}', name),
    }
  })

  const templates = [
    {
      id: 'lighting',
      detailCta: copy.lightingDetailCta,
      badge: copy.lightingBadge,
      category: copy.lightingCategory,
      title: copy.lightingTitle,
      desc: copy.lightingDesc,
      sampleLabel: copy.lightingSampleLabel,
      sampleValue: copy.lightingSampleValue,
      keyLabel: copy.lightingKeyLabel,
      keyValue: copy.lightingKeyValue,
      themeLabel: copy.lightingThemeLabel,
      themeValue: copy.lightingThemeValue,
    },
    {
      id: 'appliances',
      detailCta: copy.applianceDetailCta,
      badge: copy.applianceBadge,
      category: copy.applianceCategory,
      title: copy.applianceTitle,
      desc: copy.applianceDesc,
      sampleLabel: copy.applianceSampleLabel,
      sampleValue: copy.applianceSampleValue,
      keyLabel: copy.applianceKeyLabel,
      keyValue: copy.applianceKeyValue,
      themeLabel: copy.applianceThemeLabel,
      themeValue: copy.applianceThemeValue,
    },
  ]

  return (
    <WwwShell locale={locale} activePath="/templates" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="border-b border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{copy.disclaimerBadge}</span>
          </div>
          <h1 className="mt-2 max-w-3xl text-[28px] font-bold leading-[36px] text-ink md:text-[40px] md:leading-[48px]">{copy.title}</h1>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{copy.subtitle}</p>
        </div>
      </section>

      <section aria-labelledby="demos-heading" className="border-b border-line px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <h2 id="demos-heading" className="text-2xl font-bold text-ink">
            {copy.demos.heading}
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-muted">{copy.demos.intro}</p>
          <DemoGallery
            cards={demoCards}
            filterLabel={copy.demos.filterLabel}
            allLabel={copy.demos.all}
            sampleLabel={copy.demos.sample}
            openLabel={copy.demos.open}
          />
        </div>
      </section>

      <section aria-label={copy.eyebrow} className="px-4 py-12 md:px-8">
        <div className="mx-auto max-w-6xl">
          <div className="grid gap-6 lg:grid-cols-2">
            {templates.map((tpl) => (
              <article
                id={tpl.id}
                key={tpl.id}
                className="flex flex-col rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-brand-strong">{tpl.category}</span>
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{tpl.badge}</span>
                </div>
                <h2 className="mt-3 text-xl font-bold text-ink">{tpl.title}</h2>
                <p className="mt-2 text-sm leading-6 text-ink-muted">{tpl.desc}</p>

                <dl className="mt-5 flex-1 space-y-3 border-t border-line pt-4 text-sm">
                  <div className="rounded-[var(--radius-control)] bg-canvas p-3.5">
                    <dt className="text-xs font-medium text-ink-muted">{tpl.sampleLabel}</dt>
                    <dd className="mt-1 font-medium text-ink">{tpl.sampleValue}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] bg-canvas p-3.5">
                    <dt className="text-xs font-medium text-ink-muted">{tpl.keyLabel}</dt>
                    <dd className="mt-1 text-ink-muted">{tpl.keyValue}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] bg-canvas p-3.5">
                    <dt className="text-xs font-medium text-ink-muted">{tpl.themeLabel}</dt>
                    <dd className="mt-1 text-ink-muted">{tpl.themeValue}</dd>
                  </div>
                </dl>
                <a
                  href={`/templates/${tpl.id}`}
                  className="ui-interactive mt-5 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {tpl.detailCta}
                </a>
              </article>
            ))}
          </div>

          <section
            aria-labelledby="templates-baseline-heading"
            className="mt-8 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="templates-baseline-heading" className="text-base font-bold text-ink">
              {copy.previewHeading}
            </h2>
            <ul className="mt-4 grid gap-3 md:grid-cols-3">
              <li className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm leading-6 text-ink-muted">{copy.baseline1}</li>
              <li className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm leading-6 text-ink-muted">{copy.baseline2}</li>
              <li className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm leading-6 text-ink-muted">{copy.baseline3}</li>
            </ul>
            <div className="mt-6 flex flex-wrap gap-3">
              <a
                href="/cases"
                className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.ctaCases}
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
