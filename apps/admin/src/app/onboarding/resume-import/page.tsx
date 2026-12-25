import { redirect as serverRedirect } from 'next/dist/client/components/navigation'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readOnboardingMarkets } from '@/server/onboarding-markets'
import { type AdminSession, requireSession } from '@/server/session'
import type { SavedSiteLanguages } from './language-choice-panel'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { OnboardingResumeImportWorkbench } from './resume-import-workbench'

export const dynamic = 'force-dynamic'

async function enforceResumeImportSession(): Promise<AdminSession> {
  try {
    return await requireSession()
  } catch (err) {
    if (err instanceof Error && err.message.includes('No "redirect" export is defined')) {
      return serverRedirect('/login')
    }
    throw err
  }
}

async function savedSiteLanguages(session: AdminSession): Promise<SavedSiteLanguages | null> {
  try {
    const { session: saved } = await readOnboardingMarkets(await getDb(), session)
    if (!saved || saved.targetMarkets.length === 0) return null
    return { sessionId: saved.id, targetMarkets: saved.targetMarkets, siteLocales: saved.siteLocales, defaultLocale: saved.defaultLocale }
  } catch {
    return null
  }
}

export default async function OnboardingResumeImportPage() {
  const session = await enforceResumeImportSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const uiLocale: 'zh-CN' | 'en' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  const savedLanguages = unprovisionedDemo ? null : await savedSiteLanguages(session)

  return (
    <AppShell current="/onboarding" title={copy.pageTitle}>
      <header className="max-w-6xl min-w-0 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/onboarding">{copy.nav.backToWizard}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/onboarding/fact-review">{copy.nav.continueToFactReview}</Link>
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
        <OnboardingResumeImportWorkbench key={uiLocale} locale={uiLocale} savedLanguages={savedLanguages} />
      )}
    </AppShell>
  )
}
