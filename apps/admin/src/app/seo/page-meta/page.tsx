import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { listSeoPagesMeta } from '@/app/api/seo/_lib/service'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type AdminSession, requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildDefaultPageMetaWorkspace,
  createInitialSiteSeoSettings,
  type PageSeoRecord,
  redactRawUuid,
  SEO_LOCALES,
  type SeoEditLocale,
} from './page-meta-model'
import { PageMetaWorkbench } from './page-meta-workbench'

export const dynamic = 'force-dynamic'

/** The stored pages of this workspace; 'refused' when the role may not see them or there is no site yet */
async function loadStoredWorkbench(session: AdminSession) {
  let inventory: Awaited<ReturnType<typeof listSeoPagesMeta>>
  const db = await getDb()
  try {
    inventory = await listSeoPagesMeta(db, session)
  } catch (error) {
    if (error instanceof AppError && (error.code === 'forbidden' || error.code === 'not_found')) return 'refused' as const
    throw error
  }
  const { site, pages } = inventory
  const tenant = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ slug: string; legal_name: string; display_name_zh: string | null }>(
      'SELECT slug, legal_name, display_name_zh FROM tenant WHERE id = $1',
      [session.tenantId],
    )
    return rows[0]
  })
  const nameZh = tenant?.display_name_zh || tenant?.legal_name || site.siteNames['zh-CN']
  const stored = SEO_LOCALES.filter((l): l is Exclude<SeoEditLocale, 'es'> => l !== 'es' && site.locales.includes(l))
  const locales = stored.length > 0 ? stored : (['en'] as const)
  const siteSeo = createInitialSiteSeoSettings()
  return {
    locales,
    workspace: {
      ...buildDefaultPageMetaWorkspace({ rawTenantId: session.tenantId, rawUserId: session.userId }),
      siteApiId: 'current',
      siteDisplayRef: redactRawUuid(site.siteId, 'SITE'),
      siteDefaultLocale: site.defaultLocale,
      siteDomain: `${tenant?.slug}.${process.env.PLATFORM_SITE_ROOT_DOMAIN || 'residential-agent.com'}`,
      siteNames: { en: tenant?.legal_name || site.siteNames.en, 'zh-CN': nameZh, 'zh-TW': nameZh, es: tenant?.legal_name || site.siteNames.en },
    },
    pages: pages.map((page): PageSeoRecord => {
      const meta = (l: Exclude<SeoEditLocale, 'es'>) => ({ title: page.locales[l].title, description: page.locales[l].description })
      return {
        id: page.pageId,
        displayRef: redactRawUuid(page.pageId, 'PAGE'),
        slotKey: page.pageName as PageSeoRecord['slotKey'],
        pageType: page.pageType as PageSeoRecord['pageType'],
        isTemplatePage: page.isProductTemplate,
        route: page.route,
        canonicalPath: page.route,
        noindex: page.noindex,
        locales: { en: meta('en'), 'zh-CN': meta('zh-CN'), 'zh-TW': meta('zh-TW'), es: { title: '', description: '' } },
      }
    }),
    siteSeo: {
      locales: {
        ...siteSeo.locales,
        ...Object.fromEntries(locales.map((l) => [l, { titleTemplate: site.titleTemplates[l], defaultDescription: site.defaultDescriptions[l] }])),
      },
    },
  }
}

export default async function SeoPageMetaPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // Sample pages are only shown without a database (component development)
  const live = !unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)
  const stored = live ? await loadStoredWorkbench(session) : null

  return (
    <AppShell current="/seo/page-meta" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="w-full min-w-0 space-y-1.5 sm:w-auto sm:flex-1">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/pages">{copy.goSitePages}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/seo">{copy.backToSeoWorkbench}</Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : stored === 'refused' ? (
          <p role="alert" className="type-body text-ink">
            {copy.unavailable}
          </p>
        ) : stored ? (
          <PageMetaWorkbench
            key={randomUUID()}
            locale={locale}
            initialWorkspace={stored.workspace}
            initialPages={stored.pages}
            initialSiteSeo={stored.siteSeo}
            confirmedFacts={[]}
            siteLocales={stored.locales}
          />
        ) : (
          <PageMetaWorkbench
            key={randomUUID()}
            locale={locale}
            initialWorkspace={buildDefaultPageMetaWorkspace({ rawTenantId: session.tenantId, rawUserId: session.userId })}
          />
        )}
      </div>
    </AppShell>
  )
}
