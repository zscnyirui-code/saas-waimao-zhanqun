import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import type { ReactNode } from 'react'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildRoutingWorkspaceSummary } from './routing-prefs-model'
import { RoutingPrefsWorkbench } from './routing-prefs-workbench'

export const dynamic = 'force-dynamic'

function RoutingPrefsShellFrame({ children }: { readonly current: string; readonly children: ReactNode }) {
  return <>{children}</>
}

export default async function SettingsAiRoutingPrefsPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 严禁向客户端透传原始 36 位会话租户或成员 UUID。
  const workspaceSummary = buildRoutingWorkspaceSummary({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    locale,
  })

  const shell = await AppShell({
    current: '/settings/ai/routing-prefs',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings/model" className="min-h-11">
                {copy.nav.openModelOverview}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings/ai/consent" className="min-h-11">
                {copy.nav.openAiConsent}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings" className="min-h-11">
                {copy.nav.backToSettings}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <RoutingPrefsWorkbench key={workspaceSummary.scopeKey} locale={locale} workspaceSummary={workspaceSummary} autoFetch />
        )}
      </div>
    ),
  })

  return <RoutingPrefsShellFrame current="/settings/ai/routing-prefs">{shell}</RoutingPrefsShellFrame>
}
