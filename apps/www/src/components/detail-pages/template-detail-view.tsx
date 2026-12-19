import type { ReactNode } from 'react'
import { WwwShell } from '@/components/www-shell'
import { getDetailPagesCopy, type TemplateDetailRecord } from './detail-pages-model'

/**
 * 买家站行业模板架构线框示意（零硬编码色值，统一由 Tokens v2 CSS 变量与 currentColor 驱动）：
 * 直观展示桌面端规格矩阵 + 证书溯源带 + 390px 移动端粘性询盘栏。
 */
function TemplateArchitectureIllustration({ slug }: { slug: TemplateDetailRecord['slug'] }) {
  const isLighting = slug === 'lighting'

  return (
    <div className="rounded-[var(--radius-card)] border border-line bg-canvas p-4 md:p-6">
      <svg
        aria-hidden="true"
        viewBox="0 0 640 240"
        fill="none"
        className="h-auto w-full rounded-[var(--radius-control)] border border-line bg-surface text-ink"
      >
        <rect x="16" y="16" width="420" height="208" rx="8" fill="var(--color-canvas)" stroke="var(--color-line-strong)" />
        <rect x="28" y="28" width="120" height="12" rx="4" fill="var(--color-brand)" />
        <rect x="160" y="28" width="84" height="12" rx="4" fill="var(--color-surface-muted)" />
        <rect x="252" y="28" width="84" height="12" rx="4" fill="var(--color-surface-muted)" />

        <rect x="28" y="52" width="184" height="84" rx="6" fill="var(--color-brand-soft)" stroke="var(--color-brand)" />
        {isLighting ? (
          <>
            <circle cx="120" cy="84" r="18" stroke="var(--color-brand-strong)" strokeWidth="2" />
            <path d="M96 118L120 90L144 118" stroke="var(--color-brand)" strokeWidth="2" strokeLinecap="round" />
          </>
        ) : (
          <>
            <rect x="92" y="68" width="56" height="44" rx="6" stroke="var(--color-brand-strong)" strokeWidth="2" />
            <path d="M104 120H136" stroke="var(--color-brand)" strokeWidth="2.5" strokeLinecap="round" />
          </>
        )}

        <rect x="224" y="52" width="200" height="18" rx="4" fill="var(--color-surface)" stroke="var(--color-line)" />
        <rect x="224" y="78" width="200" height="18" rx="4" fill="var(--color-surface)" stroke="var(--color-line)" />
        <rect x="224" y="104" width="136" height="18" rx="4" fill="var(--color-ok-soft)" />
        <rect x="368" y="104" width="56" height="18" rx="4" fill="var(--color-warn-soft)" />

        <rect x="28" y="148" width="396" height="64" rx="6" fill="var(--color-surface)" stroke="var(--color-line)" />
        <rect x="40" y="160" width="160" height="10" rx="3" fill="var(--color-surface-muted)" />
        <rect x="40" y="178" width="236" height="10" rx="3" fill="var(--color-surface-muted)" />
        <rect x="320" y="164" width="92" height="32" rx="6" fill="var(--color-brand)" />

        <rect x="456" y="16" width="168" height="208" rx="12" fill="var(--color-canvas)" stroke="var(--color-line-strong)" />
        <rect x="470" y="32" width="84" height="10" rx="3" fill="var(--color-brand)" />
        <rect x="470" y="52" width="140" height="56" rx="6" fill="var(--color-surface)" stroke="var(--color-line)" />
        <rect x="470" y="118" width="140" height="44" rx="6" fill="var(--color-surface)" stroke="var(--color-line)" />
        <rect x="470" y="176" width="140" height="34" rx="6" fill="var(--color-brand)" />
      </svg>
    </div>
  )
}

export function TemplateDetailView({
  locale,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  template,
}: {
  locale: string
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  template: TemplateDetailRecord
}) {
  const ui = getDetailPagesCopy(locale).templateUi

  return (
    <WwwShell locale={locale} activePath="/templates" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <article>
        <header className="border-b border-line bg-surface px-4 py-10 md:px-8 md:py-14">
          <div className="mx-auto max-w-6xl space-y-5">
            <nav aria-label={ui.breadcrumbsNavLabel}>
              <ol className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                <li>
                  <a
                    href="/templates"
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-2.5 font-medium text-ink underline-offset-4 hover:bg-surface-hover hover:underline"
                  >
                    {ui.breadcrumbTemplates}
                  </a>
                </li>
                <li className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="text-ink-subtle">
                    /
                  </span>
                  <a
                    href={`/templates/${template.slug}`}
                    aria-current="page"
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-surface-muted px-2.5 font-semibold text-ink"
                  >
                    {template.title}
                  </a>
                </li>
              </ol>
            </nav>

            <div className="flex flex-wrap items-center gap-2.5">
              <p className="text-xs font-medium text-brand-strong">{ui.eyebrow}</p>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-3 py-0.5 text-xs font-medium text-brand-strong">
                {template.industryCategory}
              </span>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">
                {template.disclaimerBadge}
              </span>
            </div>

            <h1 className="max-w-4xl text-[28px] font-bold leading-[36px] text-ink md:text-[40px] md:leading-[48px]">{template.title}</h1>
            <p className="max-w-3xl text-sm leading-6 text-ink-muted md:text-base">{template.summary}</p>

            <dl className="inline-flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2 text-xs">
              <dt className="font-medium text-ink-muted">{ui.sampleCodeLabel}:</dt>
              <dd className="font-semibold text-ink">{template.sampleCode}</dd>
            </dl>

            <div className="flex flex-wrap gap-3 pt-1">
              <a
                href={template.joinHref}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {ui.primaryJoinCta}
              </a>
              <a
                href="/templates"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {ui.backToTemplates}
              </a>
            </div>
          </div>
        </header>

        <div className="mx-auto max-w-6xl space-y-8 px-4 py-10 md:px-8 md:py-12">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <TemplateArchitectureIllustration slug={template.slug} />
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs leading-5 text-ink-muted">{ui.wireframeCaption}</p>
              <div className="flex flex-wrap gap-2">
                <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1 text-xs font-medium text-ink">
                  {ui.wireframeDesktopBadge}
                </span>
                <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1 text-xs font-medium text-ink">
                  {ui.wireframeMobileBadge}
                </span>
                <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-3 py-1 text-xs font-medium text-ok">{ui.wireframeFactBadge}</span>
              </div>
            </div>
          </div>

          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <h2 className="text-xl font-bold text-ink">{ui.layoutHeading}</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-muted">{ui.layoutSubheading}</p>
            <ol className="mt-6 grid gap-4 md:grid-cols-2">
              {template.layoutSections.map((sec) => (
                <li key={sec.id} className="rounded-[var(--radius-control)] border border-line bg-canvas p-5">
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                    {sec.badge}
                  </span>
                  <h3 className="mt-2.5 text-base font-bold text-ink">{sec.title}</h3>
                  <p className="mt-1.5 text-sm leading-6 text-ink-muted">{sec.detail}</p>
                </li>
              ))}
            </ol>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
              <h2 className="text-lg font-bold text-ink">{template.multilingualRtl.heading}</h2>
              <ul className="mt-4 space-y-3 text-sm leading-6 text-ink-muted">
                <li className="rounded-[var(--radius-control)] bg-canvas p-3.5">{template.multilingualRtl.localesSummary}</li>
                <li className="rounded-[var(--radius-control)] bg-canvas p-3.5">{template.multilingualRtl.rtlReadiness}</li>
                <li className="rounded-[var(--radius-control)] bg-canvas p-3.5">{template.multilingualRtl.currencyAndUnits}</li>
              </ul>
            </div>

            <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
              <h2 className="text-lg font-bold text-ink">{template.seoReadiness.heading}</h2>
              <ul className="mt-4 space-y-3 text-sm leading-6 text-ink-muted">
                <li className="rounded-[var(--radius-control)] bg-canvas p-3.5">{template.seoReadiness.staticArchitecture}</li>
                <li className="rounded-[var(--radius-control)] bg-canvas p-3.5">{template.seoReadiness.structuredMetadata}</li>
                <li className="rounded-[var(--radius-control)] bg-canvas p-3.5">{template.seoReadiness.mobileVitals}</li>
              </ul>
            </div>
          </div>

          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <h2 className="text-lg font-bold text-ink">{ui.previewHeading}</h2>
            <ul className="mt-4 grid gap-4 md:grid-cols-3">
              {template.livePreviewFeatures.map((feat) => (
                <li key={feat.id} className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <h3 className="text-sm font-bold text-ink">{feat.title}</h3>
                  <p className="mt-2 text-sm leading-6 text-ink-muted">{feat.detail}</p>
                </li>
              ))}
            </ul>
          </div>

          <nav aria-label={ui.peerTemplatesNavLabel} className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
              <div>
                <p className="text-xs font-medium text-brand-strong">{ui.peerTemplateHeading}</p>
                <h2 className="mt-1 text-base font-bold text-ink">{template.peerTemplate.title}</h2>
                <p className="mt-1 text-xs text-ink-muted">{template.peerTemplate.industryCategory}</p>
              </div>
              <a
                href={template.peerTemplate.href}
                className="ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-canvas px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {ui.peerTemplateAction}
              </a>
            </div>
          </nav>

          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
            <h2 className="text-lg font-bold text-ink">{ui.ctaSectionHeading}</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-muted">{ui.ctaSectionBody}</p>
            <div className="mt-5 flex flex-wrap gap-3">
              <a
                href={template.joinHref}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {ui.primaryJoinCta}
              </a>
              <a
                href="/cases"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {ui.secondaryCasesCta}
              </a>
              <a
                href="/templates"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {ui.secondaryTemplatesCta}
              </a>
            </div>
          </div>
        </div>
      </article>
    </WwwShell>
  )
}

export function TemplateNotFoundView({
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
  const ui = getDetailPagesCopy(locale).templateUi

  return (
    <WwwShell locale={locale} activePath="/templates" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <div className="px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto max-w-2xl rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)] md:p-8">
          <nav aria-label={ui.breadcrumbsNavLabel} className="mb-4">
            <ol className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
              <li>
                <a
                  href="/templates"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-2.5 font-medium text-ink underline-offset-4 hover:bg-surface-hover hover:underline"
                >
                  {ui.breadcrumbTemplates}
                </a>
              </li>
            </ol>
          </nav>
          <p className="text-xs font-medium text-brand-strong">{ui.notFoundEyebrow}</p>
          <h1 className="mt-2 text-[28px] font-bold leading-[36px] text-ink">{ui.notFoundTitle}</h1>
          <p className="mt-3 text-sm leading-6 text-ink-muted">{ui.notFoundBody}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a
              href="/templates"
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
