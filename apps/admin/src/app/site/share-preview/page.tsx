import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildSharePreviewWorkspaceSummary } from './share-preview-model'
import { SharePreviewWorkbench } from './share-preview-workbench'

export const dynamic = 'force-dynamic'

function SharePreviewHeaderNav({
  backToSite,
  openReleases,
  openWeeklyAnalytics,
}: {
  readonly backToSite: string
  readonly openReleases: string
  readonly openWeeklyAnalytics: string
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button asChild variant="outline" className="ui-press-outline min-h-11">
        <Link href="/site" className="min-h-11">
          {backToSite}
        </Link>
      </Button>
      <Button asChild variant="outline" className="ui-press-outline min-h-11">
        <Link href="/site/releases" className="min-h-11">
          {openReleases}
        </Link>
      </Button>
      <Button asChild variant="outline" className="ui-press-outline min-h-11">
        <Link href="/analytics/weekly" className="min-h-11">
          {openWeeklyAnalytics}
        </Link>
      </Button>
    </div>
  )
}

export default async function SiteSharePreviewPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'website', '/site/share-preview')
  if (blocked) return blocked
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  const [canPreview, canWeekly] = await Promise.all([memberMay(session, 'site.publish'), memberMay(session, 'member.manage')])

  // 严格在服务端完成 36 位内部 UUID 脱敏，绝不向客户端组件属性透传原始 UUID
  const workspaceSummary = buildSharePreviewWorkspaceSummary({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    locale,
  })

  return (
    <AppShell current="/site/share-preview" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <SharePreviewHeaderNav backToSite={copy.nav.backToSite} openReleases={copy.nav.openReleases} openWeeklyAnalytics={copy.nav.openWeeklyAnalytics} />
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <SharePreviewWorkbench
            key={workspaceSummary.scopeKey}
            locale={locale}
            workspaceSummary={workspaceSummary}
            autoFetch
            canPreview={canPreview}
            canWeekly={canWeekly}
          />
        )}
      </div>
    </AppShell>
  )
}
