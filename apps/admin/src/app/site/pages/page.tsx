import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'

export const dynamic = 'force-dynamic'

const PAGE_KEYS = ['home', 'products', 'factory', 'quality', 'about', 'contact'] as const

export default async function SitePagesOverviewPage() {
  await requireSession()
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = (locale === 'en' ? en : zhCN).pages
  const title = navT('sitePages')

  return (
    <AppShell current="/site/pages" title={title}>
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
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

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
          <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
            <table className="w-full min-w-[540px] border-collapse text-left text-sm">
              <caption className="sr-only">{copy.tableCaption}</caption>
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
                    {copy.cols.action}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {PAGE_KEYS.map((key) => {
                  const row = copy.rows[key]
                  return (
                    <tr key={key} className="hover:bg-surface-hover">
                      <td className="px-4 py-3 font-medium text-ink">{row.name}</td>
                      <td className="px-4 py-3 font-mono text-xs text-ink-muted">{row.route}</td>
                      <td className="px-4 py-3 text-xs text-ink-muted">{row.locales}</td>
                      <td className="px-4 py-3">
                        <span className="inline-flex rounded-full bg-surface-muted px-2.5 py-0.5 text-xs text-ink-muted">{copy.statusDraft}</span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href="/editor"
                          className="ui-interactive inline-flex min-h-10 items-center text-xs font-medium text-brand hover:text-brand-strong"
                        >
                          {copy.editAction}
                        </Link>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </AppShell>
  )
}
