import { AppError } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type SelfCheckReport as Report, readLastSelfCheck } from '@/server/self-check'
import { requireSession } from '@/server/session'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { SelfCheckReport } from './self-check-report'
import { SelfDiagnosticsWorkbench } from './self-diagnostics-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const rawLocale = await getLocale()
  const copy = rawLocale === 'en' ? en : zhCN
  return { title: copy.pageTitle }
}

export default async function HelpSelfDiagnosticsPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN
  const scopeKey = `${session.tenantId}:${session.userId}:${locale}`
  // Owner and administrator only; anyone else gets the notice instead of the report
  let lastReport: Report | null = null
  let allowed = true
  if (!unprovisionedDemo) {
    try {
      lastReport = await readLastSelfCheck(await getDb(), session)
    } catch (error) {
      allowed = !(error instanceof AppError && error.code === 'forbidden')
    }
  }

  return await AppShell({
    current: '/help',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/help" className="min-h-11">
                {copy.nav.backToHelp}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/domains" className="min-h-11">
                {copy.nav.openDomains}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/releases" className="min-h-11">
                {copy.nav.openReleases}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <>
            {allowed ? (
              <SelfCheckReport key={`report:${scopeKey}`} copy={copy.selfCheck} initial={lastReport} />
            ) : (
              <p className="rounded-[var(--radius-control)] border border-line bg-surface p-4 text-sm text-ink-muted">{copy.selfCheck.ownerOnly}</p>
            )}
            <SelfDiagnosticsWorkbench key={scopeKey} locale={locale} />
          </>
        )}
      </div>
    ),
  })
}
