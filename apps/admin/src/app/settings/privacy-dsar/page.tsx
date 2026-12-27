import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberRole } from '@/server/member-may'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildDsarAccountSummary, type DsarActorRole, LEGAL_HOLD_ROUTE } from './privacy-dsar-model'
import { PrivacyDsarWorkbench } from './privacy-dsar-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsPrivacyDsarPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端组件透传原始 36 位租户或用户 UUID。
  const accountSummary = buildDsarAccountSummary({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    locale,
    actorRole: ((await memberRole(session))?.toLowerCase() ?? undefined) as DsarActorRole | undefined,
  })

  return await AppShell({
    current: '/settings/privacy-dsar',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings/two-factor" className="min-h-11">
                {copy.nav.openTwoFactor}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href={LEGAL_HOLD_ROUTE} className="min-h-11">
                {copy.nav.openLegalHold}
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
          <PrivacyDsarWorkbench key={accountSummary.scopeKey} locale={locale} accountSummary={accountSummary} autoFetch />
        )}
      </div>
    ),
  })
}
