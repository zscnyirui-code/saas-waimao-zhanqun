import { randomUUID } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { buildDefaultAiConsentSnapshot } from './ai-consent-model'
import { AiConsentWorkbench } from './ai-consent-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function SettingsAiConsentPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // There is one consent record and one final v1.3 text: with a database, sign and withdraw it on that page.
  if (hasConfiguredDatabaseUrl() && !unprovisionedDemo) redirect('/settings/model/consent')

  // 默认严格呈现 B-010 法务未定稿诚实状态，且在服务端未返回真实成员进度前不将样例成员显示为真实记录。
  const initialSnapshot = buildDefaultAiConsentSnapshot({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    legalTemplateFinalized: false,
    members: [],
    memberProgressConnected: false,
  })

  return (
    <AppShell current="/settings/ai/consent" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings">{copy.backToSettings}</Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <AiConsentWorkbench key={randomUUID()} locale={locale} initialSnapshot={initialSnapshot} autoFetch />
        )}
      </div>
    </AppShell>
  )
}
