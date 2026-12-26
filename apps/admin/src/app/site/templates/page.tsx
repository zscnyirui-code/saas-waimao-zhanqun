import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { loadTemplateSnapshot } from '@/server/site-template-switch'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildTemplateCenterScopeKey } from './template-center-model'
import { TemplateCenterWorkbench } from './template-center-workbench'

export const dynamic = 'force-dynamic'

async function resolveInitialSiteThemeSnapshot(session: { tenantId: string; userId: string }): Promise<unknown | undefined> {
  try {
    const db = await getDb()
    return await loadTemplateSnapshot(db, session)
  } catch {
    // 数据库未就绪或无主站记录时回退客户端状态
  }
  return undefined
}

export default async function SiteTemplateCenterPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'website', '/site')
  if (blocked) return blocked
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = buildTemplateCenterScopeKey(session.tenantId, session.userId, locale)
  const initialSnapshot = unprovisionedDemo ? undefined : await resolveInitialSiteThemeSnapshot(session)

  return await AppShell({
    current: '/site/templates',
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
              <Link href="/site" className="min-h-11">
                {copy.nav.backToSite}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/site/theme" className="min-h-11">
                {copy.nav.openTheme}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/site/pages" className="min-h-11">
                {copy.nav.openPages}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/site/releases" className="min-h-11">
                {copy.nav.openReleases}
              </Link>
            </Button>
            <Button asChild variant="default" className="ui-press-primary min-h-11">
              <Link href="/editor" className="min-h-11">
                {copy.nav.openEditor}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <TemplateCenterWorkbench key={scopeKey} locale={locale} initialSiteSnapshot={initialSnapshot} autoFetch={initialSnapshot === undefined} />
        )}
      </div>
    ),
  })
}
