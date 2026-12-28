import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import { merchantSpecNames } from '@/server/spec-names'
import { FactAdjudicateWorkbench } from './fact-adjudicate-workbench'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function FactsAdjudicatePage(props?: { searchParams?: Promise<{ fact?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, unprovisionedDemo, params] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ fact?: string | string[] }>({}),
  ])
  const requestedFactId = typeof params.fact === 'string' ? params.fact : undefined
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/facts" title={copy.pageTitle}>
      <div className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/facts"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink sm:text-sm"
            >
              {copy.nav.factsLedger}
            </Link>
            <Link
              href="/facts/incoterms"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
            >
              {copy.nav.incoterms}
            </Link>
          </div>
        </div>
        <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
      </div>

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={locale} />
        </div>
      ) : (
        <FactAdjudicateWorkbench
          key={`${locale}:${requestedFactId ?? ''}`}
          locale={locale}
          canWrite={await memberMay(session, 'fact.manage')}
          specNames={await merchantSpecNames(await getDb(), session, locale === 'en' ? 'en' : 'zh-CN')}
          {...(requestedFactId ? { requestedFactId } : {})}
        />
      )}
    </AppShell>
  )
}
