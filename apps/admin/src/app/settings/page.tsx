import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { OpsSettingsWorkbench } from '@/components/desktop/ops-settings-workbench'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { loadLiveSettingsHydrationSummary } from '@/server/kyb-submission'
import { requireSession } from '@/server/session'
import { loadSettingsOverview } from '@/server/settings-overview'
import { Changelog } from './changelog'
import en from './en.json'
import { LogoPreflight } from './logo-preflight'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function SettingsPage() {
  const session = await requireSession()
  const [navT, rawLocale, unprovisionedDemo] = await Promise.all([getTranslations('nav'), getLocale(), isUnprovisionedLocalDemoSession(session)])
  const title = navT('settings')
  const locale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const canQueryLiveDb = !unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)
  const [overview, liveHydration] = canQueryLiveDb
    ? await (async () => {
        const db = await getDb()
        return Promise.all([loadSettingsOverview(db, session), loadLiveSettingsHydrationSummary(db, session)])
      })()
    : [undefined, undefined]
  return (
    <AppShell current="/settings" title={title}>
      {/* 服务端重建视图时丢弃旧内容和请求，不把成员信息传给客户端。 */}
      <OpsSettingsWorkbench
        locale={locale}
        title={title}
        changelogSlot={
          unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <Changelog key={randomUUID()} locale={locale} t={locale === 'en' ? en : zhCN} />
        }
        verificationScope={randomUUID()}
        overview={overview}
        liveHydration={liveHydration}
        logoPreflightSlot={<LogoPreflight key={randomUUID()} locale={locale} />}
      />
    </AppShell>
  )
}
