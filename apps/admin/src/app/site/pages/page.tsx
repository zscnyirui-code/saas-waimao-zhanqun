import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'

export const dynamic = 'force-dynamic'

const PAGE_KEYS = ['home', 'products', 'factory', 'quality', 'about', 'contact'] as const

export default async function SitePagesOverviewPage() {
  const blocked = await roleGate(await requireSession(), 'website', '/site/pages')
  if (blocked) return blocked
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = (locale === 'en' ? en : zhCN).pages
  const title = navT('sitePages')

  return (
    <AppShell current="/site/pages" title={title}>
      <div className="mx-auto w-full max-w-6xl space-y-6">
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

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5">
          <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">{copy.tableCaption}</caption>
              <thead>
                <tr className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <th scope="col" className="px-4 py-3">
                    {copy.cols.page}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.cols.route}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {PAGE_KEYS.map((key) => {
                  const row = copy.rows[key]
                  return (
                    <tr key={key}>
                      <th scope="row" className="px-4 py-3 font-medium text-ink">
                        {row.name}
                      </th>
                      <td className="px-4 py-3 font-mono text-xs text-ink-muted">{row.route}</td>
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
