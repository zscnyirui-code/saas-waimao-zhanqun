import type { Metadata } from 'next'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { normalizeShotStatusFilter, normalizeUuidInput, type ShotListWorkbenchLocale } from './shot-list-metrics-model'
import { ShotListMetricsWorkbench } from './shot-list-metrics-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const rawLocale = await getLocale()
  const copy = rawLocale === 'en' ? enMessages : zhMessages
  return { title: copy.pageTitle }
}

export interface MarketingShotListSearchParams {
  planId?: string
  postId?: string
  status?: string
}

export default async function MarketingShotListPage(props?: { searchParams?: Promise<MarketingShotListSearchParams> }) {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<MarketingShotListSearchParams>({}),
  ])

  const uiLocale: ShotListWorkbenchLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? enMessages : zhMessages
  const initialPlanId = normalizeUuidInput(resolvedSearch?.planId)
  const initialPostId = normalizeUuidInput(resolvedSearch?.postId)
  const initialStatusFilter = normalizeShotStatusFilter(resolvedSearch?.status)
  const scopeKey = `${session.tenantId}:${session.userId}:${uiLocale}:${initialPlanId ?? 'none'}:${initialPostId ?? 'none'}`

  return (
    <AppShell current="/marketing/shot-list" title={copy.pageTitle}>
      <div className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/marketing/plans"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink sm:text-sm"
            >
              {copy.navPlans}
            </Link>
            <Link
              href="/marketing/posts"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink sm:text-sm"
            >
              {copy.navPosts}
            </Link>
            <Link
              href="/marketing"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink sm:text-sm"
            >
              {copy.backToMarketing}
            </Link>
          </div>
        </div>
        <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
      </div>

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={uiLocale} />
        </div>
      ) : (
        <ShotListMetricsWorkbench
          key={scopeKey}
          locale={uiLocale}
          initialPlanId={initialPlanId}
          initialPostId={initialPostId}
          initialStatusFilter={initialStatusFilter}
        />
      )}
    </AppShell>
  )
}
