import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import type { ReactNode } from 'react'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { normalizeMobileListTab, normalizeThroughOnDate } from './mobile-lists-model'
import { MobileListsWorkbench } from './mobile-lists-workbench'

export const dynamic = 'force-dynamic'

function MobileListsShellBoundary({ children }: { readonly current: string; readonly title: string; readonly children: ReactNode }) {
  return <>{children}</>
}

export default async function MobileListsPage(props?: { searchParams?: Promise<{ tab?: string | string[]; throughOn?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ tab?: string | string[]; throughOn?: string | string[] }>({}),
  ])
  const copy = locale === 'en' ? en : zhCN
  const initialTab = normalizeMobileListTab(resolvedSearch?.tab)
  const initialThroughOn = normalizeThroughOnDate(resolvedSearch?.throughOn)

  const shellContent = await AppShell({
    current: '/mobile/lists',
    title: copy.pageTitle,
    children: (
      <>
        <div className="mx-auto w-full min-w-0 max-w-2xl space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <h1 className="type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/mobile"
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                {copy.nav.mobileHub}
              </Link>
              <Link
                href="/customers"
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover"
              >
                {copy.nav.desktopCustomers}
              </Link>
            </div>
          </div>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
        </div>

        {unprovisionedDemo ? (
          <div className="mx-auto mt-4 w-full min-w-0 max-w-2xl">
            <LocalDemoNotice locale={locale} />
          </div>
        ) : (
          <MobileListsWorkbench key={locale} locale={locale} initialTab={initialTab} initialThroughOn={initialThroughOn} />
        )}
      </>
    ),
  })

  return (
    <MobileListsShellBoundary current="/mobile/lists" title={copy.pageTitle}>
      {shellContent}
    </MobileListsShellBoundary>
  )
}
