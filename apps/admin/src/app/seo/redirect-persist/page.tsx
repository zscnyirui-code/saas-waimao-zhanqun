import { randomUUID } from 'node:crypto'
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
import { buildDefaultRedirectPersistContext } from './redirect-persist-model'
import { RedirectPersistWorkbench } from './redirect-persist-workbench'

export const dynamic = 'force-dynamic'

export default async function SeoRedirectPersistPage(props?: { searchParams?: Promise<{ siteId?: string | string[] }> }) {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ siteId?: string | string[] }>({}),
  ])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  const rawSiteIdParam = Array.isArray(resolvedSearch.siteId) ? resolvedSearch.siteId[0] : resolvedSearch.siteId
  const initialContext = buildDefaultRedirectPersistContext({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    rawSiteId: rawSiteIdParam,
  })

  return (
    <AppShell current="/seo/redirect-persist" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/domains">{copy.goDomains}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/seo">{copy.backToSeo}</Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <div className="min-w-0 space-y-2">
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.demoWorkspaceHint}</p>
            <LocalDemoNotice locale={locale} />
          </div>
        ) : (
          <RedirectPersistWorkbench key={randomUUID()} locale={locale} initialContext={initialContext} siteId={rawSiteIdParam} />
        )}
      </div>
    </AppShell>
  )
}
