import { ENABLED_ADMIN_LOCALES } from '@platform/i18n'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { setLocale } from '@/app/actions'
import { DESKTOP_NAV, MOBILE_NAV } from './nav'
import { NavIcon } from './nav-icons'

/** 语言切换上的简写：用各语言自己的写法，不随界面语言翻译 */
const LOCALE_SHORT: Record<(typeof ENABLED_ADMIN_LOCALES)[number], string> = { 'zh-CN': '中', en: 'EN' }

/** 后台的外壳：桌面端深色左侧导航（与 Figma AppSidebar 一致），手机端底部五个入口（与 Figma TabBar 一致）；语言切换在页头。 */
export async function AppShell({ current, title, children }: { current: string; title: string; children: ReactNode }) {
  const t = await getTranslations()
  const locale = await getLocale()
  const isCurrent = (href: string): boolean => (href === '/' ? current === '/' : current === href || current.startsWith(`${href}/`))

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:bg-surface focus:px-3 focus:py-2">
        {t('common.skipToContent')}
      </a>

      <aside className="hidden bg-sidebar text-sidebar-ink md:block">
        <div className="px-5 py-4 text-sm font-semibold text-white">{t('common.appName')}</div>
        <nav aria-label={t('nav.primary')} className="px-2 pb-6">
          <ul className="space-y-0.5">
            {DESKTOP_NAV.map((item) => (
              <li key={item.key}>
                <Link
                  href={item.href}
                  aria-current={isCurrent(item.href) && !item.children?.some((c) => isCurrent(c.href)) ? 'page' : undefined}
                  className="ui-interactive flex items-center gap-2.5 rounded-[var(--radius-control)] border border-transparent px-3 py-2 text-sm text-sidebar-ink hover:bg-white/6 hover:text-white aria-[current=page]:bg-brand aria-[current=page]:font-medium aria-[current=page]:text-on-brand"
                >
                  {item.icon ? <NavIcon name={item.icon} className="shrink-0" /> : null}
                  {t(`nav.${item.key}`)}
                </Link>
                {item.children && isCurrent(item.href) ? (
                  <ul className="mt-0.5 space-y-0.5 pl-7">
                    {item.children.map((child) => (
                      <li key={child.key}>
                        <Link
                          href={child.href}
                          aria-current={isCurrent(child.href) ? 'page' : undefined}
                          className="ui-interactive flex items-center rounded-[var(--radius-control)] border border-transparent px-3 py-1.5 text-sm text-sidebar-ink/80 hover:bg-white/6 hover:text-white aria-[current=page]:bg-white/10 aria-[current=page]:font-medium aria-[current=page]:text-white"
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
        <header className="flex items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3 md:px-8">
          {/* 手机端顶栏显示当前页标题（与 Figma M01 一致）；桌面端标题在正文里 */}
          <div className="truncate text-lg font-semibold md:hidden">{title}</div>
          <div className="hidden md:block" />
          {/* 语言切换：两个提交按钮，不需要脚本也能用 */}
          <form action={setLocale} aria-label={t('common.language')} className="flex shrink-0 items-center rounded-[var(--radius-control)] border border-line bg-surface-muted p-0.5">
            {ENABLED_ADMIN_LOCALES.map((l) => (
              <button
                key={l}
                type="submit"
                name="locale"
                value={l}
                lang={l}
                aria-pressed={l === locale}
                title={t(`locale.${l}`)}
                className="ui-interactive rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-[var(--shadow-card)]"
              >
                <span aria-hidden="true">{LOCALE_SHORT[l]}</span>
                <span className="sr-only">{t(`locale.${l}`)}</span>
              </button>
            ))}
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
                  className="flex min-h-11 flex-col items-center justify-center gap-1 border-t-2 border-transparent px-1 py-2 text-center text-xs text-ink-muted aria-[current=page]:border-brand aria-[current=page]:font-medium aria-[current=page]:text-brand"
                >
                  {item.icon ? <NavIcon name={item.icon} className="size-5" /> : null}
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
