import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { loadSitePagesOverview, type SitePagesOverviewData } from '@/server/site-pages-overview'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'

export const dynamic = 'force-dynamic'

const PAGE_KEYS = ['home', 'products', 'factory', 'quality', 'about', 'contact'] as const
export type StandardSitePageKey = (typeof PAGE_KEYS)[number]

export default async function SitePagesOverviewPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'website', '/site/pages')
  if (blocked) return blocked

  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const uiLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = (uiLocale === 'en' ? en : zhCN).pages
  const title = navT('sitePages')

  let overview: SitePagesOverviewData = { hasSite: false, sitePublished: false, pages: [] }
  try {
    overview = await loadSitePagesOverview(await getDb(), session, uiLocale)
  } catch {
    overview = { hasSite: false, sitePublished: false, pages: [] }
  }

  return (
    <AppShell current="/site/pages" title={title}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 grow basis-72 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/pages/live">{copy.openLive}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/facts">{copy.openFacts}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/seo">{copy.openSeo}</Link>
            </Button>
            <Button asChild className="min-h-11">
              <Link href="/editor">{copy.openEditor}</Link>
            </Button>
          </div>
        </header>

        {overview.pages.length === 0 ? (
          <section
            role="status"
            data-site-pages-empty=""
            className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <div className="space-y-1.5">
              <h2 className="type-h3 text-ink">{copy.emptyTitle}</h2>
              <p className="type-body text-ink-muted">{copy.emptyBody}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button asChild className="min-h-11">
                <Link href="/editor">{copy.openEditor}</Link>
              </Button>
              <Button asChild variant="outline" className="min-h-11">
                <Link href="/onboarding">{copy.startOnboarding}</Link>
              </Button>
            </div>
          </section>
        ) : (
          <section
            aria-labelledby="site-pages-table-caption"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
          >
            <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
              <table className="w-full border-collapse text-left text-sm">
                <caption id="site-pages-table-caption" className="sr-only">
                  {copy.tableCaption}
                </caption>
                <thead>
                  <tr className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                    <th scope="col" className="px-4 py-3">
                      {copy.cols.page}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.cols.route}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.cols.locales}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {copy.cols.status}
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      {copy.cols.actions}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {overview.pages.map((page) => (
                    <tr key={page.id}>
                      <th scope="row" className="px-4 py-3 font-medium text-ink">
                        {page.title}
                      </th>
                      <td className="px-4 py-3 font-mono text-xs text-ink-muted">{page.route}</td>
                      <td className="px-4 py-3 text-xs text-ink-muted">
                        {page.locales.length > 0 ? page.locales.map((code) => code.toUpperCase()).join(' · ') : copy.noLocales}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span
                          className={
                            page.publishState === 'published'
                              ? 'inline-flex items-center rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 font-medium text-ok'
                              : page.publishState === 'modified'
                                ? 'inline-flex items-center rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 font-medium text-warn'
                                : 'inline-flex items-center rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-medium text-ink-muted'
                          }
                        >
                          {copy.status[page.publishState]}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-right">
                        <Link
                          href={`/editor?page=${encodeURIComponent(page.id)}`}
                          className="ui-interactive inline-flex min-h-11 items-center justify-end px-2 text-sm font-medium text-brand underline"
                        >
                          {copy.editPage}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </AppShell>
  )
}
