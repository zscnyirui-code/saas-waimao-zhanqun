import type { ReactNode } from 'react'
import { signOutOpsStaffAction } from '@/app/login/actions'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { OPS_NAV } from './ops-nav'
import { OpsNavStrip } from './ops-nav-strip'

// daily pages without a menu entry, linked from the menu page they belong to; every staff role may open them
const RELATED_PAGES: Readonly<Record<string, ReadonlyArray<readonly [string, keyof typeof en.workbench.overview.staffLinks.links]>>> = {
  '/metering': [['/wallet-metering', 'metering']],
  '/tenants': [['/tickets', 'tickets']],
  '/trust-safety': [
    ['/enforcement', 'enforcement'],
    ['/appeals', 'appeals'],
  ],
}

/**
 * 平台运营台外壳（Figma 2:6 · OpsSidebar 88:2037 + OpsTopbar 88:2045）：
 * - 左侧固定 248px 深紫黑侧栏（#1a0f29），与商户后台深蓝黑（#090d16）明确区分；
 * - 顶栏 65px 含语义 <search> 框、语言切换和员工登录状态提示；
 * - 主区画布 #f8fafc，H1 28/700 并始终声明吉隆坡时区（UTC+8）。
 */
export function OpsShell({
  current,
  locale,
  title,
  skipToContentLabel,
  languageSwitcher,
  staffStatusLabel,
  children,
}: {
  current: string
  locale: string
  title: string
  skipToContentLabel: string
  languageSwitcher: ReactNode
  staffStatusLabel?: string
  children?: ReactNode
}) {
  const copy = locale === 'en' ? en : zhCN
  const related = staffStatusLabel ? RELATED_PAGES[current] : undefined
  const liveSearchPlaceholder = locale === 'en' ? 'Search tenant directory by slug or legal name…' : '检索租户目录（标识或主体名称）…'

  return (
    <div className="min-h-dvh bg-canvas md:grid md:grid-cols-[248px_1fr]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:bg-surface focus:px-3 focus:py-2"
      >
        {skipToContentLabel}
      </a>

      <aside className="w-full shrink-0 bg-[#1a0f29] text-sidebar-ink md:w-[248px]">
        <div className="border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-white">{copy.brandTitle}</p>
              <p className="truncate text-xs text-sidebar-ink">{copy.brandSubtitle}</p>
            </div>
          </div>
        </div>
        <nav aria-label={copy.navLabel} className="p-2">
          <OpsNavStrip current={current} locale={locale}>
            {OPS_NAV.map((item) => {
              const isCurrent = current === item.href
              return (
                <li key={item.slug} className="shrink-0">
                  <a
                    href={item.href}
                    aria-current={isCurrent ? 'page' : undefined}
                    className="ui-interactive flex min-h-11 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-transparent px-3 py-2 text-sm text-sidebar-ink hover:bg-white/[0.06] hover:text-white aria-[current=page]:bg-white/10 aria-[current=page]:font-medium aria-[current=page]:text-white"
                  >
                    <span className="truncate">{copy.sections[item.slug].nav}</span>
                  </a>
                </li>
              )
            })}
          </OpsNavStrip>
        </nav>
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-col">
        <header className="flex h-[65px] items-center justify-between gap-3 border-b border-line bg-surface px-4 md:px-8">
          <search aria-label={copy.searchLabel} className="min-w-0 flex-1 max-w-md">
            {staffStatusLabel ? (
              <form action="/tenant-directory" method="get" className="w-full">
                <input
                  type="search"
                  name="q"
                  aria-label={copy.searchLabel}
                  placeholder={liveSearchPlaceholder}
                  className="ui-interactive w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                />
              </form>
            ) : (
              <input
                type="search"
                name="q"
                disabled
                aria-label={copy.searchLabel}
                placeholder={copy.searchPlaceholder}
                className="w-full cursor-not-allowed rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 py-2 text-sm text-ink-muted opacity-75 placeholder:text-ink-subtle"
              />
            )}
          </search>
          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden rounded-full bg-surface-muted px-2.5 py-1 text-xs text-ink-muted lg:inline-flex">
              {staffStatusLabel ?? copy.staffStatus}
            </span>
            {languageSwitcher}
            <form action={signOutOpsStaffAction}>
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 items-center whitespace-nowrap rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.signOut}
              </button>
            </form>
          </div>
        </header>

        <main id="main" tabIndex={-1} className="mx-auto w-full min-w-0 max-w-6xl flex-1 px-4 py-6 md:px-8 md:py-8">
          <h1 className="text-[28px] font-bold leading-[36px] text-ink">{title}</h1>
          <p className="mt-1 text-xs text-ink-muted">{copy.timezoneNotice}</p>
          {related ? (
            <nav aria-label={copy.workbench.overview.staffLinks.title} className="mt-4 flex flex-wrap gap-x-4">
              {related.map(([href, key]) => (
                <a key={href} href={href} className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline-offset-2 hover:underline">
                  {copy.workbench.overview.staffLinks.links[key]}
                </a>
              ))}
            </nav>
          ) : null}
          <div className="mt-6 min-w-0">{children}</div>
        </main>
      </div>
    </div>
  )
}
