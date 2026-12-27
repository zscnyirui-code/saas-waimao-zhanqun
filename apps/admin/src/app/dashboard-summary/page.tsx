import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { buildHomeWorkspaceScope, type HomeSummaryLocale, normalizeTodoQueueKey } from './home-summary-model'
import { loadHomeSummaryQueues } from './home-summary-queues'
import { HomeSummaryWorkbench } from './home-summary-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function DashboardSummaryPage(props?: { searchParams?: Promise<{ queue?: string }> }) {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ queue?: string }>({}),
  ])
  const locale: HomeSummaryLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const initialQueue = normalizeTodoQueueKey(resolvedSearch?.queue)
  const initialQueues = !unprovisionedDemo && process.env.DATABASE_URL?.trim() ? await loadHomeSummaryQueues(session) : null

  // 严禁将原始 36 位租户或成员 UUID 透传至客户端工作台组件。
  const workspaceScope = buildHomeWorkspaceScope({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })

  return await AppShell({
    current: '/dashboard-summary',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/inquiries?status=unreplied" className="min-h-11">
                {copy.nav.openInquiries}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/analytics" className="min-h-11">
                {copy.nav.openAnalytics}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/" className="min-h-11">
                {copy.nav.backToHome}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <HomeSummaryWorkbench
            key={workspaceScope.scopeKey}
            locale={locale}
            workspaceScope={workspaceScope}
            autoFetch
            {...(initialQueue ? { initialQueue } : {})}
            {...(initialQueues ? { initialQueues } : {})}
          />
        )}
      </div>
    ),
  })
}
