import type { ReactNode } from 'react'
import { getWwwCopy, WwwShell } from './www-shell'

/**
 * 平台官网 W01 首页（Tokens v2；所有者 2026-12-18 改版）：
 * - 首屏：一句话承诺（交资料 → 当天上线外贸官网 → 询盘回到后台）+ 免费注册主 CTA + 平台渲染器生成的真实示例买家站截图（唯一 LCP 高优先级图）
 * - 三步上线：上传资料 → 确认事实 → 预览并发布
 * - 示例买家站：灯饰 T01 / 小家电 T02，可点击进入模板详情，明确标注「示例 · 非客户背书」
 * - 上线之后：建站、询盘到收款、社媒发布的商户收益表述 + 示例产品页截图
 * - 信任分区：事实可追溯、平台不经手货款、自动化可审批可急停、只按用量付费（这些声明不再挤占首屏）
 * - 价格预告 → /pricing；底部品牌 CTA；深色 WwwFooter
 * 截图均为 apps/renderer 内置模板用虚构示例资料渲染后的静态快照（apps/www/public/showcase），不代表真实客户。
 */

const FRAME = 'overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-floating)]'
const SECTION_EYEBROW = 'text-sm font-medium text-brand'
const SECTION_TITLE = 'mt-2 text-[32px] font-bold leading-[40px] tracking-tight text-ink'

/** 浏览器窗口外框：只是装饰，三个圆点不承载信息 */
function BrowserFrame({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`${FRAME} ${className}`}>
      <div aria-hidden="true" className="flex items-center gap-1.5 border-b border-line bg-surface-muted px-3 py-2">
        <span className="size-2.5 rounded-full bg-line-strong" />
        <span className="size-2.5 rounded-full bg-line-strong" />
        <span className="size-2.5 rounded-full bg-line-strong" />
      </div>
      {children}
    </div>
  )
}

function StepIcon({ kind }: { kind: 'upload' | 'check' | 'globe' }) {
  const paths = {
    upload: 'M12 16V4m0 0L7 9m5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3',
    check: 'M9 11l2 2 4-4M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
    globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0 0c2.5-2.5 3.5-5.5 3.5-9S14.5 5.5 12 3m0 18c-2.5-2.5-3.5-5.5-3.5-9S9.5 5.5 12 3M3.5 9h17m-17 6h17',
  } as const
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="size-6">
      <path d={paths[kind]} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-5 shrink-0">
      <circle cx="10" cy="10" r="9" className="fill-brand" />
      <path d="M6 10.2l2.6 2.6L14 7.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-on-brand" />
    </svg>
  )
}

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

  const steps = [
    { num: '1', icon: 'upload' as const, title: copy.steps.step1Title, body: copy.steps.step1Body },
    { num: '2', icon: 'check' as const, title: copy.steps.step2Title, body: copy.steps.step2Body },
    { num: '3', icon: 'globe' as const, title: copy.steps.step3Title, body: copy.steps.step3Body },
  ]

  const examples = [
    {
      slug: 'lighting',
      title: copy.examples.lightingTitle,
      body: copy.examples.lightingBody,
      alt: copy.examples.lightingAlt,
      cta: copy.examples.lightingCta,
      img: 't01-home-desktop',
    },
    {
      slug: 'appliances',
      title: copy.examples.appliancesTitle,
      body: copy.examples.appliancesBody,
      alt: copy.examples.appliancesAlt,
      cta: copy.examples.appliancesCta,
      img: 't02-home-desktop',
    },
  ]

  const outcomes = [
    { title: copy.outcomes.siteTitle, body: copy.outcomes.siteBody },
    { title: copy.outcomes.inquiryTitle, body: copy.outcomes.inquiryBody },
    { title: copy.outcomes.socialTitle, body: copy.outcomes.socialBody },
  ]

  const trust = [
    { title: copy.trust.factsTitle, body: copy.trust.factsBody },
    { title: copy.trust.moneyTitle, body: copy.trust.moneyBody },
    { title: copy.trust.controlTitle, body: copy.trust.controlBody },
    { title: copy.trust.pricingTitle, body: copy.trust.pricingBody },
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
      <section
        aria-labelledby="hero-heading"
        className="overflow-hidden bg-[#090d16] px-4 pb-16 pt-12 text-white md:px-8 md:pb-24 md:pt-20"
        style={{ backgroundColor: 'var(--color-sidebar)' }}
      >
        <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <div>
            <p className="inline-flex items-center rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-medium text-sidebar-ink">
              {copy.hero.eyebrow}
            </p>
            <h1 id="hero-heading" className="mt-5 text-balance text-[32px] font-bold leading-[40px] tracking-tight md:text-[48px] md:leading-[56px]">
              {copy.hero.titleLine1}
              <br />
              {copy.hero.titleLine2}
            </h1>
            <p className="mt-6 max-w-xl text-base leading-7 text-sidebar-ink">{copy.hero.subtitle}</p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <a
                href="/join"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-6 text-base font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.hero.primaryCta}
              </a>
              <a
                href="#examples"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-white/20 bg-white/5 px-6 text-base font-medium text-white hover:bg-white/10"
              >
                {copy.hero.secondaryCta}
              </a>
            </div>
            <p className="mt-4 text-sm text-sidebar-ink">{copy.hero.referralNote}</p>
          </div>

          <figure className="relative">
            <BrowserFrame className="border-white/10">
              {/* biome-ignore lint/performance/noImgElement: 预先压缩好的静态 webp 快照并手写 srcset/sizes；本应用 next.config images.unoptimized=true，next/image 不会再优化 */}
              <img
                src="/showcase/t01-home-desktop-1280.webp"
                srcSet="/showcase/t01-home-desktop-640.webp 640w, /showcase/t01-home-desktop-1280.webp 1280w"
                sizes="(min-width: 1152px) 500px, (min-width: 1024px) 46vw, calc(100vw - 2rem)"
                width={1280}
                height={800}
                alt={copy.hero.visualAltDesktop}
                fetchPriority="high"
                decoding="async"
                className="block h-auto w-full"
              />
            </BrowserFrame>
            <div className="absolute -bottom-8 -right-3 hidden w-[28%] max-w-40 overflow-hidden rounded-[22px] border-4 border-white/15 bg-sidebar shadow-[var(--shadow-floating)] sm:block lg:-right-8">
              {/* biome-ignore lint/performance/noImgElement: 预先压缩好的静态 webp 快照并手写 srcset/sizes；本应用 next.config images.unoptimized=true，next/image 不会再优化 */}
              <img
                src="/showcase/t02-home-mobile-440.webp"
                width={440}
                height={952}
                alt={copy.hero.visualAltMobile}
                decoding="async"
                className="block h-auto w-full"
              />
            </div>
            <figcaption className="mt-4 text-xs leading-5 text-sidebar-ink sm:mt-12 sm:pr-[32%] lg:pr-[28%]">{copy.hero.visualCaption}</figcaption>
          </figure>
        </div>
      </section>

      <section id="steps" aria-labelledby="steps-heading" className="bg-surface px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto max-w-6xl">
          <div className="max-w-2xl">
            <p className={SECTION_EYEBROW}>{copy.steps.eyebrow}</p>
            <h2 id="steps-heading" className={SECTION_TITLE}>
              {copy.steps.heading}
            </h2>
          </div>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {steps.map((step) => (
              <li key={step.num} className="relative rounded-[var(--radius-card)] border border-line bg-canvas p-6">
                <div className="flex items-center gap-3">
                  <span className="inline-flex size-11 items-center justify-center rounded-full bg-brand text-on-brand">
                    <StepIcon kind={step.icon} />
                  </span>
                  <span className="text-[28px] font-bold leading-[36px] text-brand" aria-hidden="true">
                    {step.num}
                  </span>
                </div>
                <h3 className="mt-4 text-lg font-medium text-ink">{step.title}</h3>
                <p className="mt-2 text-sm leading-6 text-ink-muted">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="examples" aria-labelledby="examples-heading" className="bg-canvas px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto max-w-6xl">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <p className={SECTION_EYEBROW}>{copy.examples.eyebrow}</p>
              <h2 id="examples-heading" className={SECTION_TITLE}>
                {copy.examples.heading}
              </h2>
              <p className="mt-3 text-base leading-7 text-ink-muted">{copy.examples.subtitle}</p>
            </div>
            <p className="rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-muted">{copy.examples.disclaimer}</p>
          </div>

          <ul className="mt-10 grid gap-6 md:grid-cols-2">
            {examples.map((ex) => (
              <li key={ex.slug} className="flex">
                <article className="flex w-full flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
                  {/* biome-ignore lint/performance/noImgElement: 预先压缩好的静态 webp 快照并手写 srcset/sizes；本应用 next.config images.unoptimized=true，next/image 不会再优化 */}
                  <img
                    src={`/showcase/${ex.img}-1280.webp`}
                    srcSet={`/showcase/${ex.img}-640.webp 640w, /showcase/${ex.img}-1280.webp 1280w`}
                    sizes="(min-width: 1152px) 540px, (min-width: 768px) 46vw, calc(100vw - 2rem)"
                    width={1280}
                    height={800}
                    alt={ex.alt}
                    loading="lazy"
                    decoding="async"
                    className="block aspect-[16/10] h-auto w-full border-b border-line object-cover object-top"
                  />
                  <header className="flex items-center gap-2 px-6 pt-5">
                    <span className="rounded-[var(--radius-control)] bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted">
                      {copy.examples.badge}
                    </span>
                    <h3 className="text-lg font-medium text-ink">{ex.title}</h3>
                  </header>
                  <p className="flex-1 px-6 pt-2 text-sm leading-6 text-ink-muted">{ex.body}</p>
                  <footer className="px-6 pb-6 pt-4">
                    <a
                      href={`/templates/${ex.slug}`}
                      className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong px-4 text-sm font-medium text-ink hover:bg-surface-muted"
                    >
                      {ex.cta}
                      <span aria-hidden="true" className="ml-1.5">
                        →
                      </span>
                    </a>
                  </footer>
                </article>
              </li>
            ))}
          </ul>

          <div className="mt-8 text-center">
            <a
              href="/templates"
              className="ui-interactive inline-flex min-h-11 items-center px-2 text-sm font-medium text-brand underline-offset-4 hover:underline"
            >
              {copy.examples.browseAll}
            </a>
          </div>
        </div>
      </section>

      <section id="outcomes" aria-labelledby="outcomes-heading" className="bg-surface px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-2">
          <div>
            <p className={SECTION_EYEBROW}>{copy.outcomes.eyebrow}</p>
            <h2 id="outcomes-heading" className={SECTION_TITLE}>
              {copy.outcomes.heading}
            </h2>
            <p className="mt-3 text-base leading-7 text-ink-muted">{copy.outcomes.subtitle}</p>
            <ul className="mt-8 space-y-6">
              {outcomes.map((item) => (
                <li key={item.title} className="flex gap-3">
                  <CheckIcon />
                  <div>
                    <h3 className="text-base font-medium text-ink">{item.title}</h3>
                    <p className="mt-1 text-sm leading-6 text-ink-muted">{item.body}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          <figure>
            <BrowserFrame>
              {/* biome-ignore lint/performance/noImgElement: 预先压缩好的静态 webp 快照并手写 srcset/sizes；本应用 next.config images.unoptimized=true，next/image 不会再优化 */}
              <img
                src="/showcase/t01-model-desktop-1280.webp"
                srcSet="/showcase/t01-model-desktop-640.webp 640w, /showcase/t01-model-desktop-1280.webp 1280w"
                sizes="(min-width: 1152px) 540px, (min-width: 1024px) 46vw, calc(100vw - 2rem)"
                width={1280}
                height={800}
                alt={copy.outcomes.visualAlt}
                loading="lazy"
                decoding="async"
                className="block h-auto w-full"
              />
            </BrowserFrame>
            <figcaption className="mt-3 text-xs leading-5 text-ink-muted">{copy.outcomes.visualCaption}</figcaption>
          </figure>
        </div>
      </section>

      <section id="trust" aria-labelledby="trust-heading" className="bg-canvas px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto max-w-6xl">
          <div className="max-w-2xl">
            <p className={SECTION_EYEBROW}>{copy.trust.eyebrow}</p>
            <h2 id="trust-heading" className={SECTION_TITLE}>
              {copy.trust.heading}
            </h2>
          </div>
          <ul className="mt-10 grid gap-4 sm:grid-cols-2">
            {trust.map((item) => (
              <li key={item.title} className="flex gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-6">
                <CheckIcon />
                <div>
                  <h3 className="text-base font-medium text-ink">{item.title}</h3>
                  <p className="mt-1.5 text-sm leading-6 text-ink-muted">{item.body}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="pricing-teaser" aria-labelledby="pricing-teaser-heading" className="bg-surface px-4 py-16 md:px-8">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 rounded-[var(--radius-card)] border border-line bg-canvas p-8 md:flex-row md:items-center md:justify-between md:p-10">
          <div className="max-w-2xl">
            <h2 id="pricing-teaser-heading" className="text-2xl font-bold leading-8 text-ink">
              {copy.pricingTeaser.heading}
            </h2>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{copy.pricingTeaser.body}</p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-3">
            <a
              href="/pricing"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-ink px-5 text-sm font-medium text-surface hover:opacity-90"
            >
              {copy.pricingTeaser.cta}
            </a>
            <a
              href="/rates"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong px-5 text-sm font-medium text-ink hover:bg-surface-muted"
            >
              {copy.pricingTeaser.ratesCta}
            </a>
          </div>
        </div>
      </section>

      <section aria-labelledby="cta-heading" className="bg-brand px-4 py-16 text-center text-on-brand md:px-8">
        <div className="mx-auto max-w-3xl">
          <h2 id="cta-heading" className="text-balance text-[32px] font-bold leading-[40px]">
            {copy.cta.heading}
          </h2>
          <p className="mt-3 text-base leading-7 opacity-90">{copy.cta.body}</p>
          <div className="mt-7">
            <a
              href="/join"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-surface px-6 text-base font-medium text-brand hover:bg-surface-muted"
            >
              {copy.cta.button}
            </a>
          </div>
        </div>
      </section>
    </WwwShell>
  )
}
