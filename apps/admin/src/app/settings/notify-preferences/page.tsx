import { randomUUID } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { isVerificationMailConfigured } from '@/server/verification-mail'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { MoreEventsPanel } from './more-events-panel'
import { buildNotifyPrefsContext } from './notify-prefs-model'
import { NotifyPrefsWorkbench } from './notify-prefs-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsNotifyPreferencesPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  const pushChannelConnected = Boolean(process.env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim() || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim())
  const initialContext = buildNotifyPrefsContext({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    pushChannelConnected,
  })

  return (
    <AppShell current="/settings/notify-preferences" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings/notifications">{copy.goToTeamEscalation}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings">{copy.backToSettings}</Link>
            </Button>
          </div>
        </header>

        {isVerificationMailConfigured() ? null : (
          <p role="note" data-mail-unconfigured="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink">
            {locale === 'en'
              ? 'No mail service is connected: notification e-mails are not being sent. In-app notifications are not affected.'
              : '尚未接通邮件服务：通知邮件目前不会发出。站内消息不受影响。'}
          </p>
        )}

        {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <NotifyPrefsWorkbench key={randomUUID()} locale={locale} initialContext={initialContext} />}
        {unprovisionedDemo ? null : <MoreEventsPanel key={locale} locale={locale} />}
      </div>
    </AppShell>
  )
}
