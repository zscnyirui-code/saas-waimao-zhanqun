import { randomUUID } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { signOut } from '@/app/login/actions'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildDefaultOrgSwitchSnapshot } from './org-switch-model'
import { OrgSwitchWorkbench } from './org-switch-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsSwitchOrgPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端透传原始 36 位会话/租户 UUID，默认诚实呈现当前单工作区摘要与后端待接入态。
  const initialSnapshot = buildDefaultOrgSwitchSnapshot({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })

  return (
    <AppShell current="/settings/switch-org" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_16rem] space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [text-wrap:balance] [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings/security">{copy.goToSecuritySettings}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings">{copy.backToSettings}</Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <OrgSwitchWorkbench key={randomUUID()} locale={locale} initialSnapshot={initialSnapshot} autoFetch signOutAction={signOut} />
        )}
      </div>
    </AppShell>
  )
}
