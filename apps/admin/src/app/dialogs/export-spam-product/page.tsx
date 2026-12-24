import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { buildScopeHashKey } from './export-spam-product-model'
import { ExportSpamProductWorkbench } from './export-spam-product-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function ExportSpamProductDialogsPage({ searchParams }: { searchParams?: Promise<{ scope?: string }> } = {}) {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = session ? buildScopeHashKey(session.tenantId, session.userId, locale) : locale

  return (
    <AppShell current="/dialogs/export-spam-product" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/inquiries" className="min-h-11">
                {copy.nav.openInquiries}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/customers" className="min-h-11">
                {copy.nav.openCustomers}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/products" className="min-h-11">
                {copy.nav.openProducts}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.openQuotes}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <ExportSpamProductWorkbench
            key={scopeKey}
            locale={locale}
            defaultScope={(await searchParams)?.scope === 'INQUIRIES_LEADS' ? 'INQUIRIES_LEADS' : undefined}
          />
        )}
      </div>
    </AppShell>
  )
}
