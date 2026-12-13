import type { ReactNode } from 'react'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

/**
 * 平台官网 W01 首页（Figma 2:5 · 15:2）：
 * - 顶栏 Nav（h=66 bg=#090d16）+ 首屏 Hero（bg=#090d16，48/700 Display/Hero，合规声明 12/400 #cbd5e1）
 * - 示例行业区（显式标明「示例行业 · 非客户背书」）
 * - 四项特性卡片（bg=#f8fafc）
 * - 三步上线（编号 28/700 #4f46e5）
 * - 底部品牌 CTA（bg=#4f46e5）+ 深色 Footer（bg=#090d16）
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
  const copy = locale === 'en' ? en : zhCN
  const loginHref = `${adminUrl.replace(/\/$/, '')}/login`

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
    <div className="flex min-h-dvh flex-col bg-surface text-ink">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:bg-surface focus:px-3 focus:py-2 focus:text-ink"
      >
        {skipToContentLabel}
      </a>

      <header className="bg-[#090d16] text-sidebar-ink">
        <div className="mx-auto flex min-h-[66px] max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3 md:px-8">
          <a href="/" aria-current="page" className="flex items-center gap-2.5 text-base font-medium text-white">
            <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
            <span>{copy.brandName}</span>
          </a>

          <nav aria-label={copy.navLabel} className="hidden items-center gap-6 text-sm text-sidebar-ink lg:flex">
            <a href="#features" className="ui-interactive hover:text-white">
              {copy.nav.product}
            </a>
            <a href="#industries" className="ui-interactive hover:text-white">
              {copy.nav.industries}
            </a>
            <a href="#steps" className="ui-interactive hover:text-white">
              {copy.nav.pricing}
            </a>
            <a href="#industries" className="ui-interactive hover:text-white">
              {copy.nav.cases}
            </a>
            <a href="/join" className="ui-interactive hover:text-white">
              {copy.nav.help}
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            {languageSwitcher}
            <a
              href={loginHref}
              className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-white/15 px-3 text-xs font-medium text-white hover:bg-white/10"
            >
              {copy.nav.signIn}
            </a>
            <a
              href="/join"
              className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] bg-brand px-3.5 text-xs font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.nav.join}
            </a>
          </div>
        </div>
      </header>

      <main id="main" className="flex-1">
        <section className="bg-[#090d16] px-4 py-16 text-white md:px-8 md:py-24">
          <div className="mx-auto max-w-4xl text-center">
            <h1 className="text-[36px] font-bold leading-[44px] tracking-tight md:text-[48px] md:leading-[56px]">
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
                href="#industries"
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
      </main>

      <footer className="bg-[#090d16] px-4 py-12 text-sidebar-ink md:px-8">
        <div className="mx-auto grid max-w-6xl gap-8 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div>
            <p className="text-base font-medium text-white">{copy.brandName}</p>
            <p className="mt-2 text-xs text-sidebar-ink">{copy.footer.copyright}</p>
          </div>
          <div>
            <h3 className="text-sm font-medium text-white">{copy.footer.colProduct}</h3>
            <ul className="mt-3 space-y-2 text-xs">
              <li>
                <a href="#features" className="ui-interactive hover:text-white">
                  {copy.footer.aiSite}
                </a>
              </li>
              <li>
                <a href="#features" className="ui-interactive hover:text-white">
                  {copy.footer.inquiryQuote}
                </a>
              </li>
              <li>
                <a href="#features" className="ui-interactive hover:text-white">
                  {copy.footer.socialAuto}
                </a>
              </li>
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-medium text-white">{copy.footer.colCompany}</h3>
            <ul className="mt-3 space-y-2 text-xs">
              <li>
                <a href="/join" className="ui-interactive hover:text-white">
                  {copy.footer.about}
                </a>
              </li>
              <li>
                <a href="/join" className="ui-interactive hover:text-white">
                  {copy.footer.security}
                </a>
              </li>
              <li>
                <a href="/.well-known/security.txt" className="ui-interactive hover:text-white">
                  {copy.footer.securityTxt}
                </a>
              </li>
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-medium text-white">{copy.footer.colLegal}</h3>
            <ul className="mt-3 space-y-2 text-xs">
              <li>
                <a href="/join" className="ui-interactive hover:text-white">
                  {copy.footer.terms}
                </a>
              </li>
              <li>
                <a href="/join" className="ui-interactive hover:text-white">
                  {copy.footer.privacy}
                </a>
              </li>
              <li>
                <a href="/join" className="ui-interactive hover:text-white">
                  {copy.footer.subprocessors}
                </a>
              </li>
            </ul>
          </div>
        </div>
      </footer>
    </div>
  )
}
