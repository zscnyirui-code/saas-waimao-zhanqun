import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { readDailyPageviews } from '@/server/analytics-measurements'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readViewedProductNames } from '@/server/product-names'
import { requireSession } from '@/server/session'
import { isVerificationMailConfigured } from '@/server/verification-mail'
import { readWeeklyRecipientCandidates } from '@/server/weekly-recipients'
import { readWeeklySuggestions } from '@/server/weekly-suggestions'
import { readWeeklyTodos } from '@/server/weekly-todos'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { addUtcDays, normalizeWeeklyPeriod } from './weekly-analytics-model'
import { WeeklyAnalyticsWorkbench } from './weekly-analytics-workbench'
import { WeeklySuggestionsSection } from './weekly-suggestions-section'
import { WeeklyTodosSection } from './weekly-todos-section'

export const dynamic = 'force-dynamic'

export default async function WeeklyAnalyticsPage(props?: { searchParams?: Promise<{ period?: string }> }) {
  const session = await requireSession()
  const [locale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ period?: string }>({}),
  ])
  const copy = locale === 'en' ? en : zhCN
  const initialPeriod = normalizeWeeklyPeriod(resolvedSearch?.period)

  const connected = !unprovisionedDemo && Boolean(process.env.DATABASE_URL?.trim())
  const [todos, suggestions, storedPageviews, recipientCandidates] = connected
    ? await Promise.all([
        readWeeklyTodos(session).catch(() => null),
        readWeeklySuggestions(session).catch(() => null),
        readDailyPageviews(session).catch(() => null),
        readWeeklyRecipientCandidates(session).catch(() => null),
      ])
    : [null, null, null, null]

  const productNames = unprovisionedDemo ? {} : await readViewedProductNames(session)

  return (
    <AppShell current="/analytics/weekly" title={copy.pageTitle}>
      <div className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <Link
            href="/analytics"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink sm:text-sm"
          >
            {copy.backToAnalytics}
          </Link>
        </div>
        <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
      </div>

      {todos && <WeeklyTodosSection locale={locale} todos={todos} />}
      {suggestions && <WeeklySuggestionsSection locale={locale} suggestions={suggestions} />}

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={locale} />
        </div>
      ) : (
        <WeeklyAnalyticsWorkbench
          productNames={productNames}
          key={locale}
          locale={locale}
          mailConnected={isVerificationMailConfigured()}
          initialPeriod={initialPeriod}
          {...(storedPageviews
            ? {
                storedPageviews,
                referenceUtcDay: addUtcDays(new Date().toISOString().slice(0, 10), 1),
              }
            : {})}
          {...(recipientCandidates
            ? {
                initialCandidates: recipientCandidates.items,
                initialMemberDirectory: recipientCandidates.directory,
              }
            : {})}
        />
      )}
    </AppShell>
  )
}
