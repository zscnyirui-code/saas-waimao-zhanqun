import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { hasTwoFactor } from '@/server/members-audit-pg'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildDefaultSecurityWorkbenchSnapshot } from './roles-devices-model'
import { RolesDevicesWorkbench } from './roles-devices-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsSecurityPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端透传原始 36 位会话/租户 UUID，默认诚实展示 @platform/core 静态权限基线与待接入状态。
  const initialSnapshot = buildDefaultSecurityWorkbenchSnapshot({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })

  let stepUpRequired = false
  if (!unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    stepUpRequired = await getDb()
      .then((db) => hasTwoFactor(db, session))
      .catch(() => true)
  }

  return (
    <AppShell current="/settings/security" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_16rem] space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings/members">{copy.goToMembers}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings/devices">{copy.goToDevices}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings">{copy.backToSettings}</Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <RolesDevicesWorkbench locale={locale} initialSnapshot={initialSnapshot} stepUpRequired={stepUpRequired} autoFetch />
        )}
      </div>
    </AppShell>
  )
}
