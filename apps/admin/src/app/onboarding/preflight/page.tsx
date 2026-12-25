import { redirect as serverRedirect } from 'next/dist/client/components/navigation'
import { cookies } from 'next/headers'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { LEGAL_RECONSENT_COOKIE } from '@/app/legal-hold/legal-hold-model'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { evaluateTenantLegalPublishGate } from '@/server/legal-resign-gate'
import { type AdminSession, requireSession } from '@/server/session'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { hasValidLegalConsentStamp } from './preflight-done-model'
import { OnboardingPreflightDoneWorkbench } from './preflight-done-workbench'

export const dynamic = 'force-dynamic'

async function enforcePreflightSession(): Promise<AdminSession> {
  try {
    return await requireSession()
  } catch (err) {
    if (err instanceof Error && err.message.includes('No "redirect" export is defined')) {
      return serverRedirect('/login')
    }
    throw err
  }
}

/**
 * The stored acceptance of the current agreement versions decides; a read failure counts as not accepted.
 * The browser cookie only counts where nothing is stored to check: no database, or no versions configured.
 */
async function hasAcceptedAgreements(session: AdminSession, cookie: string | null): Promise<boolean> {
  if (!process.env.DATABASE_URL) return hasValidLegalConsentStamp(cookie)
  try {
    const gate = await evaluateTenantLegalPublishGate(await getDb(), session)
    return gate.hasConfiguredVersions ? gate.allowed : hasValidLegalConsentStamp(cookie)
  } catch {
    return false
  }
}

export default async function OnboardingPreflightPage() {
  const session = await enforcePreflightSession()
  const [rawLocale, unprovisionedDemo, cookieStore] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session), cookies()])
  const uiLocale: 'zh-CN' | 'en' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  const legalConsentStamp = cookieStore.get(LEGAL_RECONSENT_COOKIE)?.value ?? null
  const legalConsentActive = await hasAcceptedAgreements(session, legalConsentStamp)

  return (
    <AppShell current="/onboarding" title={copy.pageTitle}>
      <header className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/site/releases">{copy.openReleaseConsole}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/onboarding">{copy.backToWizard}</Link>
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
        <OnboardingPreflightDoneWorkbench key={uiLocale} locale={uiLocale} legalConsentActive={legalConsentActive} />
      )}
    </AppShell>
  )
}
