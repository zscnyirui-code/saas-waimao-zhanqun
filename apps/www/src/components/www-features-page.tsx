import type { ReactNode } from 'react'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * /features 核心功能与事实溯源全链路页（Figma 2:5 · 54:24 / 237:73399）：
 * 资料上传 → 事实账本人工确认 → 静态建站与多语询盘 → 零抽佣收款与七道闸门社媒。
 */
export function WwwFeaturesPage({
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
  const copy = getWwwCopy(locale).pages.features

  const stages = [
    { badge: copy.stage1Badge, title: copy.stage1Title, body: copy.stage1Body },
    { badge: copy.stage2Badge, title: copy.stage2Title, body: copy.stage2Body },
    { badge: copy.stage3Badge, title: copy.stage3Title, body: copy.stage3Body },
    { badge: copy.stage4Badge, title: copy.stage4Title, body: copy.stage4Body },
  ]

  const tracks = [
    { title: copy.trackBuildTitle, body: copy.trackBuildBody },
    { title: copy.trackOperateTitle, body: copy.trackOperateBody },
  ]

  return (
    <WwwShell locale={locale} activePath="/features" adminUrl={adminUrl} skipToContentLabel={skipToContentLabel} languageSwitcher={languageSwitcher}>
      <section className="bg-[#090d16] px-4 py-14 text-white md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <p className="text-xs font-medium text-sidebar-ink">{copy.eyebrow}</p>
          <h1 className="mt-2 max-w-3xl text-[28px] font-bold leading-[36px] md:text-[40px] md:leading-[48px]">{copy.title}</h1>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-sidebar-ink md:text-base">{copy.subtitle}</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <a
              href="/join"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.ctaJoin}
            </a>
            <a
              href="/cases"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-white/20 bg-white/5 px-5 text-sm font-medium text-white hover:bg-white/10"
            >
              {copy.ctaCases}
            </a>
            <a
              href="/pricing"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-white/20 bg-white/5 px-5 text-sm font-medium text-white hover:bg-white/10"
            >
              {copy.ctaPricing}
            </a>
          </div>
        </div>
      </section>

      <section id="pipeline" aria-labelledby="features-pipeline-heading" className="px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <h2 id="features-pipeline-heading" className="type-display-section text-ink">
            {copy.pipelineHeading}
          </h2>
          <ol className="mt-8 grid gap-5 md:grid-cols-2">
            {stages.map((stage) => (
              <li key={stage.badge} className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
                <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-3 py-1 text-xs font-medium text-brand-strong">{stage.badge}</span>
                <h3 className="mt-3 text-lg font-bold text-ink">{stage.title}</h3>
                <p className="mt-2 text-sm leading-6 text-ink-muted">{stage.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="tracks" aria-labelledby="features-tracks-heading" className="border-t border-line bg-surface px-4 py-12 md:px-8 md:py-16">
        <div className="mx-auto max-w-6xl">
          <h2 id="features-tracks-heading" className="type-h1 text-ink">
            {copy.tracksHeading}
          </h2>
          <div className="mt-6 grid gap-5 md:grid-cols-2">
            {tracks.map((track) => (
              <article key={track.title} className="rounded-[var(--radius-card)] border border-line bg-canvas p-6">
                <h3 className="text-base font-bold text-ink">{track.title}</h3>
                <p className="mt-2 text-sm leading-6 text-ink-muted">{track.body}</p>
              </article>
            ))}
          </div>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <a
              href="/cases"
              className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.ctaCases}
            </a>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-10 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.ctaHome}
            </a>
          </div>
        </div>
      </section>
    </WwwShell>
  )
}
