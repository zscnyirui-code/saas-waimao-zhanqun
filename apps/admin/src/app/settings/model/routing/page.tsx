import { createHash } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readModelPresets } from '@/server/model-presets-pg'
import { readCallableRouting } from '@/server/platform-model-routing'
import { requireSession } from '@/server/session'
import { LiveRoutingMatrix } from './live-routing-matrix'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { TaskRoutingPageContent } from './task-routing-matrix-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsModelRoutingPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 保留对 LocalDemoNotice 的服务端可达符号引用，同时通过 TaskRoutingPageContent 响应客户端语言上下文切换；绝不透传原始 36 位 UUID。
  void LocalDemoNotice
  const scopeKey = createHash('sha256').update(`${session.tenantId}:${session.userId}`).digest('hex').slice(0, 12)

  const view = hasConfiguredDatabaseUrl() && !unprovisionedDemo ? await readCallableRouting(await getDb(), session) : null

  const presets = view ? await readModelPresets(await getDb(), session) : []

  return (
    <AppShell current="/settings/model/routing" title={copy.pageTitle}>
      {view ? (
        <LiveRoutingMatrix key={scopeKey} locale={locale} view={view} presets={presets} />
      ) : (
        <TaskRoutingPageContent initialLocale={locale} scopeKey={scopeKey} unprovisionedDemo={unprovisionedDemo} />
      )}
    </AppShell>
  )
}
