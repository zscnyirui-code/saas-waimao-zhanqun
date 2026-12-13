import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'

export const dynamic = 'force-dynamic'

const QA_KEYS = ['facts', 'seo', 'compliance', 'performance'] as const

export default async function SiteReleasesPage() {
  await requireSession()
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = (locale === 'en' ? en : zhCN).releases
  const title = navT('siteReleases')

  return (
    <AppShell current="/site/releases" title={title}>
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/seo">{copy.openSeo}</Link>
            </Button>
            <Button asChild className="min-h-11">
              <Link href="/editor">{copy.openEditor}</Link>
            </Button>
          </div>
        </header>

        <section
          aria-labelledby="release-qa-heading"
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 id="release-qa-heading" className="type-h2 text-ink">
            {copy.qaTitle}
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {QA_KEYS.map((key) => {
              const item = copy.qaItems[key]
              return (
                <article key={key} className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <h3 className="text-sm font-semibold text-ink">{item.title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-ink-muted">{item.desc}</p>
                </article>
              )
            })}
          </div>
        </section>

        <section
          aria-labelledby="release-history-heading"
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 id="release-history-heading" className="type-h2 text-ink">
            {copy.historyTitle}
          </h2>
          <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
            <table className="w-full min-w-[480px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                  <th scope="col" className="px-4 py-3">
                    {copy.cols.version}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.cols.scope}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.cols.qa}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.cols.time}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={4} className="px-5 py-8 text-center">
                    <p className="text-sm font-medium text-ink">{copy.emptyTitle}</p>
                    <p className="mt-1 text-xs text-ink-muted">{copy.emptyBody}</p>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </AppShell>
  )
}
