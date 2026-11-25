import { ENABLED_ADMIN_LOCALES } from '@platform/i18n'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { setLocale } from '@/app/actions'
import { DESKTOP_NAV, MOBILE_NAV } from './nav'

/** 后台的外壳：桌面端左侧导航，手机端底部五个入口；语言切换在页头。 */
export async function AppShell({ current, children }: { current: string; children: ReactNode }) {
  const t = await getTranslations()
  const locale = await getLocale()
  const isCurrent = (href: string): boolean => (href === '/' ? current === '/' : current === href || current.startsWith(`${href}/`))

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:bg-surface focus:px-3 focus:py-2">
        {t('common.skipToContent')}
      </a>

      <aside className="hidden border-r border-line bg-surface md:block">
        <div className="px-5 py-4 text-sm font-semibold">{t('common.appName')}</div>
        <nav aria-label={t('nav.primary')} className="px-2 pb-6">
          <ul className="space-y-0.5">
            {DESKTOP_NAV.map((item) => (
              <li key={item.key}>
                <Link
                  href={item.href}
                  aria-current={isCurrent(item.href) && !item.children?.some((c) => isCurrent(c.href)) ? 'page' : undefined}
                  className="flex items-center rounded-[var(--radius-control)] border-s-4 border-transparent px-3 py-2 text-sm text-ink hover:bg-canvas aria-[current=page]:border-brand aria-[current=page]:bg-brand-soft aria-[current=page]:font-medium aria-[current=page]:text-brand-strong"
                >
                  {t(`nav.${item.key}`)}
                </Link>
                {item.children && isCurrent(item.href) ? (
                  <ul className="mt-0.5 space-y-0.5 pl-3">
                    {item.children.map((child) => (
                      <li key={child.key}>
                        <Link
                          href={child.href}
                          aria-current={isCurrent(child.href) ? 'page' : undefined}
                          className="flex items-center rounded-[var(--radius-control)] border-s-2 border-transparent px-3 py-1.5 text-sm text-ink-muted hover:bg-canvas aria-[current=page]:border-brand aria-[current=page]:bg-brand-soft aria-[current=page]:text-brand-strong"
                        >
                          {t(`nav.${child.key}`)}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      <div className="flex min-h-dvh flex-col">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3">
          <div className="text-sm font-semibold md:hidden">{t('common.appName')}</div>
          <div className="hidden md:block" />
          <form action={setLocale} className="flex flex-wrap items-center gap-2">
            <label htmlFor="locale" className="text-sm text-ink-muted">
              {t('common.language')}
            </label>
            <select id="locale" name="locale" defaultValue={locale} className="rounded-[var(--radius-control)] border border-line bg-surface px-2 py-1.5 text-sm">
              {ENABLED_ADMIN_LOCALES.map((l) => (
                <option key={l} value={l}>
                  {t(`locale.${l}`)}
                </option>
              ))}
            </select>
            <button type="submit" className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-sm hover:bg-canvas">
              {t('common.confirm')}
            </button>
          </form>
        </header>

        <main id="main" className="flex-1 px-4 py-6 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-8 md:pb-8">
          {children}
        </main>

        <nav aria-label={t('nav.mobile')} className="fixed inset-x-0 bottom-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
          <ul className="grid grid-cols-5">
            {MOBILE_NAV.map((item) => (
              <li key={item.key}>
                <Link
                  href={item.href}
                  aria-current={isCurrent(item.href) ? 'page' : undefined}
                  className="flex min-h-11 items-center justify-center border-t-2 border-transparent px-1 py-2 text-center text-xs text-ink-muted aria-[current=page]:border-brand-strong aria-[current=page]:font-medium aria-[current=page]:text-brand-strong"
                >
                  {t(`nav.${item.key}`)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  )
}
