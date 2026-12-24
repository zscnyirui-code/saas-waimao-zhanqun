import type { EnabledAdminLocale } from '@platform/i18n'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readMemberRole } from '@/server/merchant-search'
import { requireSession } from '@/server/session'
import { buildSearchWorkspaceSummary, parseMerchantRole } from './command-palette-model'
import { CommandPaletteWorkbench } from './command-palette-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const rawLocale = await getLocale()
  const copy = rawLocale === 'en' ? enMessages : zhMessages
  return { title: copy.pageTitle }
}

export default async function SearchCommandPalettePage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  const role = !unprovisionedDemo && hasConfiguredDatabaseUrl() ? parseMerchantRole(await readMemberRole(await getDb(), session)) : 'OWNER'
  const workspaceSummary = buildSearchWorkspaceSummary({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    role,
    locale,
  })

  return await AppShell({
    current: '/search/command-palette',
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
              <Link href="/inquiries" className="min-h-11">
                {copy.nav.openInquiries}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/products" className="min-h-11">
                {copy.nav.openProducts}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.openQuotes}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings" className="min-h-11">
                {copy.nav.openSettings}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <CommandPaletteWorkbench key={workspaceSummary.scopeKey} locale={locale} workspaceSummary={workspaceSummary} />
        )}
      </div>
    ),
  })
}
