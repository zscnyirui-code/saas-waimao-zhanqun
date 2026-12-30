import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { signOut } from '@/app/login/actions'
import { KybDraftCleanup } from '@/components/kyb-draft-cleanup'
import { Button } from '@/components/ui/button'
import { CommandPalette } from '@/components/ui/command-palette'
import { NotificationDrawer } from '@/components/ui/notification-drawer'
import { QuickShareDialog } from '@/components/ui/quick-share-dialog'
import { EDITOR_WINDOW } from '@/lib/editor-window-name'
import { isLocalProfile } from '@/server/profile'
import { loadRecentScope, loadSwitcherWorkspaces } from '@/server/switcher-workspaces'
import { unreadNotificationCount } from '@/server/unread-count'
import { DesktopNavList } from './desktop-nav'
import { Icon } from './icons'
import { LanguageSwitcher } from './language-switcher'
import { MoreSheet } from './more-sheet'
import { DESKTOP_NAV, isCurrentPath, MOBILE_NAV } from './nav'
import { NavGate } from './nav-access'
import { NavIcon } from './nav-icons'
import { WorkspaceSwitcher } from './workspace-switcher'

/** 后台的外壳：桌面端深色左侧导航（与 Figma AppSidebar 一致），手机端底部五个入口（与 Figma TabBar 一致）；语言切换在页头。 */
export async function AppShell({
  current,
  title,
  children,
  fullWindow = false,
}: {
  current: string
  title: string
  children: ReactNode
  /** a tool that fills a window of its own, such as the page editor: no navigation around it */
  fullWindow?: boolean
}) {
  const t = await getTranslations()
  if (fullWindow)
    return (
      <main id="main" className="min-h-dvh px-4 py-4 md:px-6">
        {children}
      </main>
    )
  const unread = await unreadNotificationCount()
  const workspaces = await loadSwitcherWorkspaces()
  const recentScope = await loadRecentScope()
  // 外部系统都走内置或沙盒实现时（本机档位），页头挂“沙盒”标识，免得把假实现当成真的（共用规范：沙盒不写成真实集成）
  const sandbox = isLocalProfile()
  const isCurrent = (href: string): boolean => isCurrentPath(current, href)
  const contentEntryLabel = /[\u4e00-\u9fff]/.test(t('editor.entry')) ? '内容工作台' : 'Content'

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
          <DesktopNavList items={DESKTOP_NAV} current={current} />
        </nav>
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-col">
        <header className="flex items-center justify-between gap-2 max-lg:flex-wrap border-b border-line bg-surface px-3 py-3 md:gap-3 md:px-8">
          {/* 手机端顶栏显示当前页标题（与 Figma M01 一致）；桌面端标题在正文里 */}
          <div className="min-w-0 truncate text-base font-semibold max-md:basis-full md:hidden">{title}</div>
          <div className="hidden md:block" />
          <div className="flex shrink-0 items-center gap-1.5 max-md:gap-1 max-lg:ml-auto max-lg:max-w-full max-lg:flex-wrap max-lg:justify-end md:gap-2.5">
            {sandbox ? (
              <span
                title={t('common.sandboxNotice')}
                className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn sm:px-2.5"
              >
                <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
                {t('common.sandboxBadge')}
              </span>
            ) : null}
            <CommandPalette items={DESKTOP_NAV} current={current} recentScope={recentScope} />
            <QuickShareDialog current={current} pageTitle={title} />
            <NotificationDrawer initialUnreadCount={unread} />
            <NavGate href="/content">
              <Link
                href="/content"
                data-nav-content-entry="true"
                aria-current={isCurrent('/content') ? 'page' : undefined}
                className="ui-interactive hidden min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink aria-[current=page]:border-brand aria-[current=page]:text-brand sm:inline-flex"
              >
                {contentEntryLabel}
              </Link>
            </NavGate>
            <NavGate href="/editor">
              <Link
                href="/editor"
                target={EDITOR_WINDOW}
                aria-current={isCurrent('/editor') ? 'page' : undefined}
                className="ui-interactive hidden min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink aria-[current=page]:border-brand aria-[current=page]:text-brand sm:inline-flex"
              >
                {t('editor.entry')}
              </Link>
            </NavGate>
            <WorkspaceSwitcher workspaces={workspaces} />
            <LanguageSwitcher />
            <form action={signOut}>
              <KybDraftCleanup />
              <Button type="submit" variant="outline" size="sm" className="ui-press-outline min-h-10 min-w-10 md:min-w-0">
                <Icon name="logOut" size={14} />
                <span className="sr-only md:not-sr-only">{t('auth.signOut')}</span>
              </Button>
            </form>
          </div>
        </header>

        <main id="main" className="flex-1 px-4 py-6 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-8 md:pb-8">
          {children}
        </main>

        <nav aria-label={t('nav.mobile')} className="fixed inset-x-0 bottom-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
          <ul className="grid grid-cols-5 has-[>:nth-child(3):last-child]:grid-cols-3 has-[>:nth-child(4):last-child]:grid-cols-4">
            {MOBILE_NAV.map((item) => (
              <NavGate key={item.key} href={item.href}>
                <li>
                  {item.key === 'more' ? (
                    <MoreSheet items={DESKTOP_NAV} current={current} />
                  ) : (
                    <Link
                      href={item.href}
                      aria-current={isCurrent(item.href) ? 'page' : undefined}
                      className="flex min-h-11 flex-col items-center justify-center gap-1 border-t-2 border-transparent px-1 py-2 text-center text-xs text-ink-muted aria-[current=page]:border-brand aria-[current=page]:font-medium aria-[current=page]:text-brand"
                    >
                      {item.icon ? <NavIcon name={item.icon} className="size-5" /> : null}
                      {t(`nav.${item.key}`)}
                    </Link>
                  )}
                </li>
              </NavGate>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  )
}
