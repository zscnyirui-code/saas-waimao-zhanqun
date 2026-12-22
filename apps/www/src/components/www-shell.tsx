import type { ReactNode } from 'react'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { WwwMobileDrawer, type WwwNavItem, type WwwRoutePath } from './www-mobile-drawer'

export type { WwwRoutePath }

/** 官网全部公开子页路由（桌面顶栏 + 手机抽屉「更多」分组 + 页脚共同覆盖），顺序保持既有锁测约定 */
export const WWW_PRIMARY_NAV_ROUTES: readonly WwwRoutePath[] = ['/features', '/pricing', '/rates', '/cases', '/templates', '/help', '/status'] as const

/**
 * 桌面顶栏只放买家决策最常用的 5 个入口（所有者 2026-12-18 评审：顶栏过挤）：
 * 「公开价目表」并入「价格」页内链接，「系统状态」移到页脚与手机抽屉的「更多」分组。
 */
export const WWW_HEADER_NAV_ROUTES: readonly WwwRoutePath[] = ['/features', '/templates', '/cases', '/pricing', '/help'] as const

/** 只出现在手机抽屉「更多」分组与页脚的次要入口 */
export const WWW_SECONDARY_NAV_ROUTES: readonly WwwRoutePath[] = ['/rates', '/status'] as const

export function getWwwCopy(locale: string) {
  return locale === 'en' ? en : zhCN
}

function navLabelFor(locale: string, href: WwwRoutePath): string {
  const { nav } = getWwwCopy(locale)
  const labels: Partial<Record<WwwRoutePath, string>> = {
    '/features': nav.product,
    '/pricing': nav.pricing,
    '/rates': nav.rates,
    '/cases': nav.cases,
    '/templates': nav.templates,
    '/help': nav.help,
    '/status': nav.status,
  }
  return labels[href] ?? href
}

/** 桌面顶栏导航项 */
export function getWwwNavItems(locale: string): WwwNavItem[] {
  return WWW_HEADER_NAV_ROUTES.map((href) => ({ href, label: navLabelFor(locale, href) }))
}

/** 手机抽屉「更多」分组导航项 */
export function getWwwSecondaryNavItems(locale: string): WwwNavItem[] {
  return WWW_SECONDARY_NAV_ROUTES.map((href) => ({ href, label: navLabelFor(locale, href) }))
}

export function WwwHeader({
  locale,
  activePath,
  adminUrl,
  languageSwitcher,
}: {
  locale: string
  activePath?: WwwRoutePath
  adminUrl: string
  languageSwitcher: ReactNode
}) {
  const copy = getWwwCopy(locale)
  const items = getWwwNavItems(locale)
  const moreItems = getWwwSecondaryNavItems(locale)
  const loginHref = `${adminUrl.replace(/\/$/, '')}/login`

  return (
    <header className="bg-sidebar text-sidebar-ink">
      <div className="mx-auto flex min-h-[66px] max-w-6xl items-center justify-between gap-3 px-4 py-3 md:px-8">
        <a
          href="/"
          aria-current={activePath === '/' ? 'page' : undefined}
          className="ui-interactive flex min-h-11 min-w-0 items-center gap-2.5 text-sm font-medium leading-tight text-white sm:text-base"
        >
          <span
            aria-hidden="true"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand text-on-brand shadow-xs"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="size-5">
              <circle cx="11.5" cy="12" r="7.2" stroke="currentColor" strokeWidth="1.7" />
              <ellipse cx="11.5" cy="12" rx="3.2" ry="7.2" stroke="currentColor" strokeWidth="1.4" />
              <path d="M4.6 12h13.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              <path d="M16.2 16.8l1.6 1.6 3.2-3.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          {/* 品牌名暂定（决策 19 未定）：允许在窄屏换行，不再用省略号截断 */}
          <span className="max-w-[11rem] text-balance break-keep sm:max-w-none">{copy.brandName}</span>
        </a>

        <nav aria-label={copy.navLabel} className="hidden items-center gap-1 text-sm text-sidebar-ink lg:flex">
          {items.map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-current={activePath === item.href ? 'page' : undefined}
              className="ui-interactive inline-flex min-h-11 items-center whitespace-nowrap rounded-[var(--radius-control)] border border-transparent px-3 py-1 hover:bg-white/10 hover:text-white aria-[current=page]:border-white/30 aria-[current=page]:bg-white/10 aria-[current=page]:font-medium aria-[current=page]:text-white"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="flex shrink-0 items-center gap-2">
          {languageSwitcher}
          <a
            href={loginHref}
            className="ui-interactive hidden min-h-11 items-center whitespace-nowrap rounded-[var(--radius-control)] border border-white/15 px-3 text-sm font-medium text-white hover:bg-white/10 sm:inline-flex"
          >
            {copy.nav.signIn}
          </a>
          <a
            href="/join"
            aria-current={activePath === '/join' ? 'page' : undefined}
            className="ui-interactive hidden min-h-11 items-center whitespace-nowrap rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong sm:inline-flex"
          >
            {copy.nav.join}
          </a>
          <WwwMobileDrawer
            items={items}
            moreItems={moreItems}
            moreLabel={copy.nav.more}
            activePath={activePath}
            brandName={copy.brandName}
            homeLabel={copy.nav.home}
            loginHref={loginHref}
            signInLabel={copy.nav.signIn}
            joinLabel={copy.nav.join}
            openMenuLabel={copy.nav.menuOpen}
            closeMenuLabel={copy.nav.menuClose}
            drawerLabel={copy.nav.drawerLabel}
          />
        </div>
      </div>
    </header>
  )
}

const FOOTER_LINK = 'ui-interactive inline-flex min-h-6 items-center hover:text-white'

function FooterColumn({ heading, links }: { heading: string; links: ReadonlyArray<{ href: string; label: string }> }) {
  return (
    <div>
      <h2 className="text-sm font-medium text-white">{heading}</h2>
      <ul className="mt-3 space-y-1.5 text-sm">
        {links.map((link) => (
          <li key={link.href}>
            <a href={link.href} className={FOOTER_LINK}>
              {link.label}
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function WwwFooter({ locale }: { locale: string }) {
  const copy = getWwwCopy(locale)
  const f = copy.footer

  return (
    <footer className="bg-sidebar px-4 py-12 text-sidebar-ink md:px-8">
      <div className="mx-auto grid max-w-6xl gap-10 md:grid-cols-[1.5fr_1fr_1fr_1fr]">
        <div>
          <p className="text-base font-medium text-white">{copy.brandName}</p>
          <p className="mt-2 max-w-xs text-sm leading-6">{f.tagline}</p>
          {/* 联系入口：未开通公开邮箱/电话前一律走帮助中心，不虚构联系方式 */}
          <a
            href="/help"
            className="ui-interactive mt-4 inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-white/15 px-4 text-sm font-medium text-white hover:bg-white/10"
          >
            {f.contact}
          </a>
          <p className="mt-4 text-xs">{f.copyright}</p>
        </div>
        <FooterColumn
          heading={f.colProduct}
          links={[
            { href: '/features', label: f.aiSite },
            { href: '/features#pipeline', label: f.inquiryQuote },
            { href: '/features#tracks', label: f.socialAuto },
            { href: '/pricing', label: f.pricing },
            { href: '/rates', label: f.rates },
          ]}
        />
        <FooterColumn
          heading={f.colResources}
          links={[
            { href: '/templates', label: f.templates },
            { href: '/cases', label: f.cases },
            { href: '/help', label: f.help },
            { href: '/status', label: f.status },
          ]}
        />
        <FooterColumn
          heading={f.colLegal}
          links={[
            { href: '/legal/terms', label: f.terms },
            { href: '/legal/privacy', label: f.privacy },
            { href: '/status#subprocessors', label: f.subprocessors },
            { href: '/status#security', label: f.security },
            { href: '/.well-known/security.txt', label: f.securityTxt },
          ]}
        />
      </div>
    </footer>
  )
}

export function WwwShell({
  locale,
  activePath,
  adminUrl,
  skipToContentLabel,
  languageSwitcher,
  children,
  surfaceClassName = 'bg-canvas',
}: {
  locale: string
  activePath?: WwwRoutePath
  adminUrl: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  children: ReactNode
  surfaceClassName?: string
}) {
  return (
    <div className={`flex min-h-dvh flex-col text-ink ${surfaceClassName}`}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:border focus:border-line-strong focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-ink focus:shadow-[var(--shadow-floating)]"
      >
        {skipToContentLabel}
      </a>
      <WwwHeader locale={locale} activePath={activePath} adminUrl={adminUrl} languageSwitcher={languageSwitcher} />
      <main id="main" tabIndex={-1} className="flex-1 focus:outline-none">
        {children}
      </main>
      <WwwFooter locale={locale} />
    </div>
  )
}
