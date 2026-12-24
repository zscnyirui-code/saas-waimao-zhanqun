import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readConsentForOverview } from '@/server/model-consent-overview'
import { readCallableRouting } from '@/server/platform-model-routing'
import { requireSession } from '@/server/session'
import { LiveModelOverview } from './live-overview'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { ModelRoutingWorkbench } from './model-routing-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsModelPage() {
  const session = await requireSession()
  const rawLocale = await getLocale()
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = session ? `${session.tenantId}:${session.userId}:${locale}` : locale
  const live =
    hasConfiguredDatabaseUrl() && !(await isUnprovisionedLocalDemoSession(session))
      ? { view: await readCallableRouting(await getDb(), session), consent: await readConsentForOverview(session, locale) }
      : null

  const title = live ? copy.live.title : copy.pageTitle

  return (
    <AppShell current="/settings/model" title={title}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{title}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{live ? copy.live.subtitle : copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings" data-action-link="true">
                {copy.backToSettings}
              </Link>
            </Button>
          </div>
        </header>

        {live ? <LiveModelOverview locale={locale} view={live.view} consent={live.consent} /> : <ModelRoutingWorkbench key={scopeKey} locale={locale} />}
      </div>
    </AppShell>
  )
}
