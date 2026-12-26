import { randomUUID } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { resolveConfiguredVapidPublicKey } from '@/server/push-device-register'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { NotificationsWorkbench } from './notifications-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsNotificationsPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const vapidPublicKey = resolveConfiguredVapidPublicKey()

  return (
    <AppShell current="/settings/notifications" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/inquiries/escalation">{copy.goToInquiriesEscalation}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings">{copy.backToSettings}</Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <NotificationsWorkbench key={randomUUID()} locale={locale} vapidConfigured={Boolean(vapidPublicKey)} vapidPublicKey={vapidPublicKey ?? undefined} />
        )}
      </div>
    </AppShell>
  )
}
