import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { signOut } from '@/app/login/actions'
import { Icon } from './icons'
import { LanguageSwitcher } from './language-switcher'
import { DESKTOP_NAV, MOBILE_NAV } from './nav'
import { isLocalProfile } from '@/server/profile'
import { NavIcon } from './nav-icons'

/** 后台的外壳：桌面端深色左侧导航（与 Figma AppSidebar 一致），手机端底部五个入口（与 Figma TabBar 一致）；语言切换在页头。 */
export async function AppShell({ current, title, children }: { current: string; title: string; children: ReactNode }) {
  const t = await getTranslations()
  // 外部系统都走内置或沙盒实现时（本机档位），页头挂“沙盒”标识，免得把假实现当成真的（共用规范：沙盒不写成真实集成）
  const sandbox = isLocalProfile()
  const isCurrent = (href: string): boolean => (href === '/' ? current === '/' : current === href || current.startsWith(`${href}/`))

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15rem_1fr]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:bg-surface focus:px-3 focus:py-2"
      >
        {t('common.skipToContent')}
      </a>

      <aside className="hidden bg-sidebar text-sidebar-ink md:block">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
          <span className="text-sm font-semibold text-white">{t('common.appName')}</span>
        </div>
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
          <div className="flex shrink-0 items-center gap-2 md:gap-3">
            {sandbox ? (
              <span
                title={t('common.sandboxNotice')}
                className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn"
              >
                <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
                {t('common.sandboxBadge')}
              </span>
            ) : null}
            <Link
              href="/editor"
              aria-current={isCurrent('/editor') ? 'page' : undefined}
              className="ui-interactive inline-flex min-h-8 items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink aria-[current=page]:border-brand aria-[current=page]:text-brand"
            >
              {t('editor.entry')}
            </Link>
            <LanguageSwitcher />
            <form action={signOut}>
              <button
                type="submit"
                className="ui-interactive inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <Icon name="logOut" size={14} />
                <span className="sr-only md:not-sr-only">{t('auth.signOut')}</span>
              </button>
            </form>
          </div>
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
