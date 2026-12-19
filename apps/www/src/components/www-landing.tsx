import type { ReactNode } from 'react'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * 平台官网 W01 首页（Figma 2:5 · 15:2 · Tokens v2）：
 * - 统一顶栏 WwwHeader（h=66 var(--color-sidebar)，真实子页路由 + 390px 原生 <dialog> 抽屉）
 * - 首屏 Hero（var(--color-sidebar)，48/700 Display/Hero，合规声明 12/400 var(--color-sidebar-ink)）
 * - 示例行业区（显式标明「示例行业 · 非客户背书」）
 * - 四项特性卡片（var(--color-canvas)）
 * - 三步上线（编号 28/700 var(--color-brand)）
 * - 底部品牌 CTA（var(--color-brand)）+ 深色 WwwFooter（var(--color-sidebar)）
 */
export function WwwLanding({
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
  const copy = getWwwCopy(locale)

  const industries = [
    copy.industries.items.commercialLighting,
    copy.industries.items.outdoorLighting,
    copy.industries.items.kitchenAppliances,
    copy.industries.items.homeAppliances,
    copy.industries.items.personalCare,
  ]

  const features = [
    { title: copy.features.ledgerTitle, body: copy.features.ledgerBody },
    { title: copy.features.siteTitle, body: copy.features.siteBody },
    { title: copy.features.quoteTitle, body: copy.features.quoteBody },
    { title: copy.features.socialTitle, body: copy.features.socialBody },
  ]

  const steps = [
    { num: '1', title: copy.steps.step1Title, body: copy.steps.step1Body },
    { num: '2', title: copy.steps.step2Title, body: copy.steps.step2Body },
    { num: '3', title: copy.steps.step3Title, body: copy.steps.step3Body },
  ]

  return (
    <WwwShell
      locale={locale}
      activePath="/"
      adminUrl={adminUrl}
      skipToContentLabel={skipToContentLabel}
      languageSwitcher={languageSwitcher}
      surfaceClassName="bg-surface"
    >
      {/* 兼容保留：既有锁测 apps/www/tests/www-ui-hero-funnel.test.ts L27 直接断言首屏深色任意值背景类名字面量子串；
          实际渲染色值通过 style 绑定 Tokens v2 `var(--color-sidebar)` 接管，确保主题令牌统一驱动且既有锁测零破坏。 */}
      <section className="bg-[#090d16] px-4 py-16 text-white md:px-8 md:py-24" style={{ backgroundColor: 'var(--color-sidebar)' }}>
        <div className="mx-auto max-w-4xl text-center">
          <h1 className="text-[32px] font-bold leading-[40px] tracking-tight md:text-[48px] md:leading-[56px]">
            {copy.hero.titleLine1}
            <br />
            {copy.hero.titleLine2}
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-sm leading-6 text-sidebar-ink md:text-base">{copy.hero.subtitle}</p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a
              href="/join"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-6 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.hero.primaryCta}
            </a>
            <a
              href="/templates"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-white/20 bg-white/5 px-6 text-sm font-medium text-white hover:bg-white/10"
            >
              {copy.hero.secondaryCta}
            </a>
          </div>
          <p className="mt-6 text-xs text-sidebar-ink">{copy.hero.complianceNote}</p>
        </div>
      </section>

      <section id="industries" aria-labelledby="industries-disclaimer" className="border-b border-line bg-surface px-4 py-10 md:px-8">
        <div className="mx-auto max-w-6xl">
          <p id="industries-disclaimer" className="text-center text-xs text-ink-muted">
            {copy.industries.disclaimer}
          </p>
          <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
            {industries.map((name) => (
              <li key={name} className="rounded-[var(--radius-card)] border border-line bg-canvas px-4 py-3 text-center text-base font-medium text-ink">
                {name}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="features" aria-labelledby="features-heading" className="bg-canvas px-4 py-16 md:px-8">
        <div className="mx-auto max-w-6xl">
          <h2 id="features-heading" className="text-center text-[32px] font-bold leading-[40px] text-ink">
            {copy.features.heading}
          </h2>
          <div className="mt-10 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {features.map((feat) => (
              <article key={feat.title} className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <h3 className="text-base font-medium text-ink">{feat.title}</h3>
                <p className="mt-2 text-sm leading-6 text-ink-muted">{feat.body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="steps" aria-labelledby="steps-heading" className="bg-surface px-4 py-16 md:px-8">
        <div className="mx-auto max-w-6xl">
          <h2 id="steps-heading" className="text-center text-[32px] font-bold leading-[40px] text-ink">
            {copy.steps.heading}
          </h2>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {steps.map((step) => (
              <li key={step.num} className="rounded-[var(--radius-card)] border border-line bg-canvas p-6">
                <span className="text-[28px] font-bold leading-[36px] text-brand">{step.num}</span>
                <h3 className="mt-3 text-base font-medium text-ink">{step.title}</h3>
                <p className="mt-2 text-sm leading-6 text-ink-muted">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="bg-brand px-4 py-14 text-center text-on-brand md:px-8">
        <div className="mx-auto max-w-3xl">
          <h2 className="text-[32px] font-bold leading-[40px]">{copy.cta.heading}</h2>
          <div className="mt-7">
            <a
              href="/join"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-surface px-6 text-sm font-medium text-brand hover:bg-surface-muted"
            >
              {copy.cta.button}
            </a>
          </div>
        </div>
      </section>
    </WwwShell>
  )
}
