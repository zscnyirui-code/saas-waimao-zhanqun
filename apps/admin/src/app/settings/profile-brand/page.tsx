import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { WorkspaceCode } from '@/components/workspace-code'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { loadCompanyProfileForms } from '@/server/company-profile-settings'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildProfileBrandWorkspaceSummary } from './profile-brand-model'
import { ProfileBrandWorkbench } from './profile-brand-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsProfileBrandPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  const stored =
    !unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)
      ? await loadCompanyProfileForms(await getDb(), session)
      : null

  // 绝不向客户端组件透传原始 36 位租户或成员 UUID。
  const workspaceSummary = buildProfileBrandWorkspaceSummary({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    locale,
  })

  const [canEditCompany, canEditBrand] = await Promise.all([memberMay(session, 'fact.manage'), memberMay(session, 'product.manage')])

  return await AppShell({
    current: '/settings/profile-brand',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
            <WorkspaceCode tenantId={session.tenantId} locale={locale === 'en' ? 'en' : 'zh-CN'} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings/notifications" className="min-h-11">
                {copy.nav.openNotifications}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings/two-factor" className="min-h-11">
                {copy.nav.openSecurity}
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
          <ProfileBrandWorkbench
            key={workspaceSummary.scopeKey}
            locale={locale}
            workspaceSummary={workspaceSummary}
            initialBrandDraft={stored?.archive}
            autoFetch
            canEditCompany={canEditCompany}
            canEditBrand={canEditBrand}
          />
        )}
      </div>
    ),
  })
}
