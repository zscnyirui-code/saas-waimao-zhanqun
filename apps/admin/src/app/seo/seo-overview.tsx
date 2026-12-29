import Link from 'next/link'
import type { listSeoPagesMeta, SiteIndexingStatus } from '@/app/api/seo/_lib/service'
import { Button } from '@/components/ui/button'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export type SeoInventory = Awaited<ReturnType<typeof listSeoPagesMeta>>

const card = 'min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'

const SITE_BLOCK_HREF: Readonly<Record<Exclude<SiteIndexingStatus, 'open'>, string>> = {
  unpublished: '/site/releases',
  subdomain_noindex: '/settings/verification',
  republish_needed: '/site/releases',
  frozen: '/site',
  site_noindex: '/seo/page-meta',
}

/** /seo: what the workspace's own stored pages and redirect rules say; nothing here is measured or estimated. */
export function SeoOverview({
  locale,
  inventory,
  redirectCount,
  denied,
}: {
  locale: string
  inventory: SeoInventory | null
  redirectCount: number
  denied: boolean
}) {
  const copy = (locale === 'en' ? en : zhCN).live

  if (!inventory || inventory.pages.length === 0) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-4">
        <h1 className="type-h1 text-ink">{copy.title}</h1>
        <p role={denied ? 'alert' : 'status'} className="type-body text-ink-muted">
          {denied ? copy.denied : copy.empty}
        </p>
        {denied ? null : (
          <Button asChild className="min-h-11">
            <Link href="/onboarding">{copy.startSite}</Link>
          </Button>
        )}
      </div>
    )
  }

  const indexingStatus: SiteIndexingStatus = inventory.site.indexingStatus ?? 'open'
  const blockedStatus = indexingStatus !== 'open' ? indexingStatus : null
  const blockCopy = blockedStatus ? copy.siteBlocking[blockedStatus] : null

  const pages = inventory.pages.map((page) => {
    const meta = page.locales[inventory.site.defaultLocale as keyof typeof page.locales] ?? page.locales.en
    const title = meta.title.trim()
    const description = meta.description.trim()
    const problems = [
      ...(title ? [] : [copy.problems.noTitle]),
      ...(title.length > 60 ? [copy.problems.longTitle] : []),
      ...(description ? [] : [copy.problems.noDescription]),
      ...(description.length > 160 ? [copy.problems.longDescription] : []),
      ...(meta.noindex ? [copy.problems.hidden] : []),
    ]
    return { id: page.pageId, route: page.route, title, hidden: meta.noindex, problems }
  })
  const broken = pages.filter((page) => page.problems.length > 0)
  const tiles = [
    [copy.tiles.pages, pages.length],
    [copy.tiles.complete, pages.length - broken.length],
    [copy.tiles.hidden, pages.filter((page) => page.hidden).length],
    [copy.tiles.redirects, redirectCount],
  ] as const

  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <h1 className="type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.subtitle}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild className="min-h-11">
            <Link href="/seo/page-meta">{copy.editTitles}</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/seo/redirects">{copy.editRedirects}</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/site/releases">{copy.publish}</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/analytics/search-performance">{copy.searchData}</Link>
          </Button>
        </div>
      </header>

      {blockedStatus && blockCopy ? (
        <section
          role={blockedStatus === 'frozen' ? 'alert' : 'status'}
          data-site-indexing-status={blockedStatus}
          className={
            blockedStatus === 'frozen'
              ? 'flex flex-wrap items-start justify-between gap-4 rounded-[var(--radius-card)] border border-danger/35 bg-danger-soft p-5 text-sm text-ink shadow-[var(--shadow-card)]'
              : 'flex flex-wrap items-start justify-between gap-4 rounded-[var(--radius-card)] border border-warn/35 bg-warn-soft p-5 text-sm text-ink shadow-[var(--shadow-card)]'
          }
        >
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className={blockedStatus === 'frozen' ? 'font-semibold text-danger' : 'font-semibold text-warn'}>{blockCopy.title}</h2>
            <p className="text-ink-muted">{blockCopy.body}</p>
          </div>
          <Button asChild variant="outline" className="min-h-11 shrink-0">
            <Link href={SITE_BLOCK_HREF[blockedStatus]}>{blockCopy.cta}</Link>
          </Button>
        </section>
      ) : null}

      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {tiles.map(([label, value]) => (
          <div key={label} className={card}>
            <dt className="text-sm text-ink-muted">{label}</dt>
            <dd className="type-h2 text-ink">{value}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="seo-problems" className={card}>
        <h2 id="seo-problems" className="type-h3 text-ink">
          {copy.problemsTitle}
        </h2>
        {broken.length === 0 ? (
          <p className="mt-2 text-sm text-ink-muted">{blockCopy ? copy.noProblemsSiteBlocked : copy.noProblems}</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {broken.map((page) => (
              <li key={page.id} data-seo-problem={page.route} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="break-all text-sm font-medium text-ink">{page.route}</p>
                  <p className="break-words text-sm text-ink-muted">{page.problems.join(' · ')}</p>
                </div>
                <Link className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline" href="/seo/page-meta">
                  {copy.fix}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="seo-pages" className={card}>
        <h2 id="seo-pages" className="type-h3 text-ink">
          {copy.pagesTitle}
        </h2>
        <ul className="mt-2 divide-y divide-line">
          {pages.map((page) => (
            <li key={page.id} data-seo-page={page.route} className="min-w-0 py-2">
              <p className="break-words text-sm font-medium text-ink">{page.title || copy.problems.noTitle}</p>
              <p className="break-all text-sm text-ink-muted">
                {page.route} · {page.hidden ? copy.notIndexed : blockCopy ? blockCopy.pageTag : copy.indexed}
              </p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
