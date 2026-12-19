import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { buildAutomationScopeKey } from './automation-grants-model'
import { AutomationGrantsWorkbench } from './automation-grants-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function MarketingGrantsWorkbenchPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端组件透传原始 36 位租户或用户 UUID。
  const scopeInfo = buildAutomationScopeKey(session.tenantId, session.userId, locale)

  return await AppShell({
    current: '/marketing/grants',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/marketing/grants" className="min-h-11">
                {copy.nav.backToGrants}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/automation" className="min-h-11">
                {copy.nav.openAutomationCenter}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/inquiries/escalation" className="min-h-11">
                {copy.nav.openEscalation}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <AutomationGrantsWorkbench
            key={scopeInfo.scopeKey}
            locale={locale}
            workspaceShortRef={scopeInfo.workspaceShortRef}
            accountShortRef={scopeInfo.accountShortRef}
            scopeKey={scopeInfo.scopeKey}
            autoFetch
          />
        )}
      </div>
    ),
  })
}
