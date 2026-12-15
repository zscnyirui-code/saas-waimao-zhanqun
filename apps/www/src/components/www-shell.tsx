import type { ReactNode } from 'react'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { WwwMobileDrawer, type WwwNavItem, type WwwRoutePath } from './www-mobile-drawer'

export type { WwwRoutePath }

export const WWW_PRIMARY_NAV_ROUTES: readonly WwwRoutePath[] = ['/features', '/pricing', '/rates', '/cases', '/templates', '/help', '/status'] as const

export function getWwwCopy(locale: string) {
  return locale === 'en' ? en : zhCN
}

export function getWwwNavItems(locale: string): WwwNavItem[] {
  const copy = getWwwCopy(locale)
  return [
    { href: '/features', label: copy.nav.product },
    { href: '/pricing', label: copy.nav.pricing },
    { href: '/rates', label: copy.nav.rates },
    { href: '/cases', label: copy.nav.cases },
    { href: '/templates', label: copy.nav.templates },
    { href: '/help', label: copy.nav.help },
    { href: '/status', label: copy.nav.status },
  ]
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
  const loginHref = `${adminUrl.replace(/\/$/, '')}/login`

  return (
    <header className="bg-[#090d16] text-sidebar-ink">
      <div className="mx-auto flex min-h-[66px] max-w-6xl items-center justify-between gap-3 px-4 py-3 md:px-8">
        <a
          href="/"
          aria-current={activePath === '/' ? 'page' : undefined}
          className="ui-interactive flex min-h-11 min-w-0 items-center gap-2.5 text-sm font-medium text-white sm:text-base"
        >
          <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
          <span className="truncate">{copy.brandName}</span>
        </a>

        <nav aria-label={copy.navLabel} className="hidden items-center gap-1 text-sm text-sidebar-ink lg:flex">
          {items.map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-current={activePath === item.href ? 'page' : undefined}
              className="ui-interactive inline-flex min-h-11 items-center whitespace-nowrap rounded-[var(--radius-control)] border border-transparent px-2.5 py-1 hover:bg-white/10 hover:text-white aria-[current=page]:border-white/30 aria-[current=page]:bg-white/10 aria-[current=page]:font-medium aria-[current=page]:text-white"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="flex shrink-0 items-center gap-2">
          {languageSwitcher}
          <a
            href={loginHref}
            className="ui-interactive hidden min-h-11 items-center rounded-[var(--radius-control)] border border-white/15 px-3 text-xs font-medium text-white hover:bg-white/10 sm:inline-flex"
          >
            {copy.nav.signIn}
          </a>
          <a
            href="/join"
            aria-current={activePath === '/join' ? 'page' : undefined}
            className="ui-interactive hidden min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-3.5 text-xs font-medium text-on-brand hover:bg-brand-strong sm:inline-flex"
          >
            {copy.nav.join}
          </a>
          <WwwMobileDrawer
            items={items}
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

export function WwwFooter({ locale }: { locale: string }) {
  const copy = getWwwCopy(locale)

  return (
    <footer className="bg-[#090d16] px-4 py-12 text-sidebar-ink md:px-8">
      <div className="mx-auto grid max-w-6xl gap-8 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <p className="text-base font-medium text-white">{copy.brandName}</p>
          <p className="mt-2 text-xs text-sidebar-ink">{copy.footer.copyright}</p>
        </div>
        <div>
          <h2 className="text-sm font-medium text-white">{copy.footer.colProduct}</h2>
          <ul className="mt-3 space-y-2 text-xs">
            <li>
              <a href="/features" className="ui-interactive hover:text-white">
                {copy.footer.aiSite}
              </a>
            </li>
            <li>
              <a href="/features#pipeline" className="ui-interactive hover:text-white">
                {copy.footer.inquiryQuote}
              </a>
            </li>
            <li>
              <a href="/features#tracks" className="ui-interactive hover:text-white">
                {copy.footer.socialAuto}
              </a>
            </li>
            <li>
              <a href="/pricing" className="ui-interactive hover:text-white">
                {copy.footer.pricing}
              </a>
            </li>
            <li>
              <a href="/rates" className="ui-interactive hover:text-white">
                {copy.footer.rates}
              </a>
            </li>
          </ul>
        </div>
        <div>
          <h2 className="text-sm font-medium text-white">{copy.footer.colCompany}</h2>
          <ul className="mt-3 space-y-2 text-xs">
            <li>
              <a href="/cases" className="ui-interactive hover:text-white">
                {copy.footer.cases}
              </a>
            </li>
            <li>
              <a href="/templates" className="ui-interactive hover:text-white">
                {copy.footer.templates}
              </a>
            </li>
            <li>
              <a href="/help" className="ui-interactive hover:text-white">
                {copy.footer.help}
              </a>
            </li>
            <li>
              <a href="/status" className="ui-interactive hover:text-white">
                {copy.footer.status}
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
          <h2 className="text-sm font-medium text-white">{copy.footer.colLegal}</h2>
          <ul className="mt-3 space-y-2 text-xs">
            <li>
              <a href="/legal/terms" className="ui-interactive hover:text-white">
                {copy.footer.terms}
              </a>
            </li>
            <li>
              <a href="/legal/privacy" className="ui-interactive hover:text-white">
                {copy.footer.privacy}
              </a>
            </li>
            <li>
              <a href="/status#subprocessors" className="ui-interactive hover:text-white">
                {copy.footer.subprocessors}
              </a>
            </li>
            <li>
              <a href="/status#security" className="ui-interactive hover:text-white">
                {copy.footer.security}
              </a>
            </li>
          </ul>
        </div>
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
