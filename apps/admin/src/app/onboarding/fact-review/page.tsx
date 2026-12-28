import { redirect as serverRedirect } from 'next/dist/client/components/navigation'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type AdminSession, requireSession } from '@/server/session'
import { merchantSpecNames, specNames } from '@/server/spec-names'
import { OnboardingFactSwipeWorkbench } from './fact-swipe-workbench'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

async function enforceFactReviewSession(): Promise<AdminSession> {
  try {
    return await requireSession()
  } catch (err) {
    if (err instanceof Error && err.message.includes('No "redirect" export is defined')) {
      return serverRedirect('/login')
    }
    throw err
  }
}

export default async function OnboardingFactReviewPage() {
  const session = await enforceFactReviewSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const uiLocale: 'zh-CN' | 'en' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  // the merchant's own attribute names; without a database the built-in ones
  const names = await getDb()
    .then((db) => merchantSpecNames(db, session, uiLocale))
    .catch(() => specNames(uiLocale))

  return (
    <AppShell current="/onboarding" title={copy.pageTitle}>
      <header className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/onboarding">{copy.nav.backToWizard}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/onboarding/plan-estimate">{copy.nav.continueToEstimate}</Link>
            </Button>
          </div>
        </div>
        <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
      </header>

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={uiLocale} />
        </div>
      ) : (
        <OnboardingFactSwipeWorkbench key={uiLocale} locale={uiLocale} workspaceId={session.tenantId} specNames={names} />
      )}
    </AppShell>
  )
}
