import { redirect as serverRedirect } from 'next/dist/client/components/navigation'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readPublishedTextPrice, type TextPrice } from '@/server/onboarding-text-price'
import { readSavedWizardDesign, readSavedWizardTheme } from '@/server/onboarding-wizard'
import { type AdminSession, requireSession } from '@/server/session'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { normalizeSelectedTheme } from './plan-estimate-model'
import { OnboardingPlanEstimateWorkbench } from './plan-estimate-workbench'

export const dynamic = 'force-dynamic'

async function enforcePlanEstimateSession(): Promise<AdminSession> {
  try {
    return await requireSession()
  } catch (err) {
    if (err instanceof Error && err.message.includes('No "redirect" export is defined')) {
      return serverRedirect('/login')
    }
    throw err
  }
}

async function publishedPrice(session: AdminSession): Promise<TextPrice | null> {
  try {
    return await readPublishedTextPrice(await getDb(), session)
  } catch {
    // no database: the card states that no price is available instead of showing an amount
    return null
  }
}

/** 'design': a demo design is saved, and it is none of the three styles */
async function savedTheme(session: AdminSession): Promise<string | null> {
  try {
    if (await readSavedWizardDesign(await getDb(), session)) return 'design'
    return await readSavedWizardTheme(await getDb(), session)
  } catch {
    return null
  }
}

export default async function OnboardingPlanEstimatePage(props?: { searchParams?: Promise<{ theme?: string }> }) {
  const session = await enforcePlanEstimateSession()
  const [rawLocale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ theme?: string }>({}),
  ])
  const uiLocale: 'zh-CN' | 'en' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  const stored = resolvedSearch?.theme ?? (unprovisionedDemo ? null : await savedTheme(session))
  const initialTheme = stored === 'design' ? null : normalizeSelectedTheme(stored)
  const price = unprovisionedDemo ? null : await publishedPrice(session)

  return (
    <AppShell current="/onboarding" title={copy.pageTitle}>
      <header className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/onboarding">{copy.backToWizard}</Link>
          </Button>
        </div>
        <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
      </header>

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={uiLocale} />
        </div>
      ) : (
        <OnboardingPlanEstimateWorkbench key={uiLocale} locale={uiLocale} initialTheme={initialTheme} price={price} />
      )}
    </AppShell>
  )
}
