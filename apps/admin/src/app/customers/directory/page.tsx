import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { buildDirectoryScopeKey } from './contacts-directory-model'
import { ContactsDirectoryWorkbench } from './contacts-directory-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function CustomersDirectoryPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ])

  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = buildDirectoryScopeKey(session.tenantId, session.userId, locale)
  const rawJobParam = resolvedSearch.importJobId ?? resolvedSearch.jobId
  const initialCompany = typeof resolvedSearch.company === 'string' ? resolvedSearch.company.trim().slice(0, 200) : ''
  const initialImportJobId = typeof rawJobParam === 'string' && rawJobParam.trim() ? rawJobParam.trim() : null

  return (
    <AppShell current="/customers" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/customers" className="min-h-11">
                {copy.nav.backToCustomers}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/customers/import" className="min-h-11">
                {copy.nav.openImport}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/customers/follow-ups" className="min-h-11">
                {copy.nav.openFollowUps}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <ContactsDirectoryWorkbench
            key={`${scopeKey}:${initialCompany}`}
            locale={locale}
            activeTenantId={session.tenantId}
            initialImportJobId={initialImportJobId}
            initialCompany={initialCompany}
          />
        )}
      </div>
    </AppShell>
  )
}
