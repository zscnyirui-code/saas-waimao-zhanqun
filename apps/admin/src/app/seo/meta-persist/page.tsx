import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildMetaPersistWorkspaceSummary } from './meta-persist-model'
import { MetaPersistWorkbench } from './meta-persist-workbench'
import { FACTS_WORKBENCH_ROUTE } from './seo-claim-guard'

export const dynamic = 'force-dynamic'

export default async function SeoMetaPersistPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 服务端全量脱敏 36 位原始租户与操作员 UUID，严禁向客户端透传
  const workspaceSummary = buildMetaPersistWorkspaceSummary({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })

  return await AppShell({
    current: '/seo/meta-persist',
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
              <Link href={FACTS_WORKBENCH_ROUTE} className="min-h-11">
                {copy.nav.openFacts}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/site/releases" className="min-h-11">
                {copy.nav.openReleases}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/seo" className="min-h-11">
                {copy.nav.backToSeo}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <MetaPersistWorkbench key={workspaceSummary.scopeKey} locale={locale} workspaceSummary={workspaceSummary} autoFetch />
        )}
      </div>
    ),
  })
}
