import { redirect as serverRedirect } from 'next/dist/client/components/navigation'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readSavedThemeId, readShopIndustry, readStylePreviewContent } from '@/server/onboarding-generate'
import { readSavedWizardDesign, readSavedWizardTheme } from '@/server/onboarding-wizard'
import { type AdminSession, requireSession } from '@/server/session'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { normalizePreviewViewport, normalizeStyleScheme, offeredStyleProfiles, resolveStyleSchemeProfiles, type StyleSchemeKey } from './style-preview-model'
import { OnboardingStylePreviewWorkbench } from './style-preview-workbench'

export const dynamic = 'force-dynamic'

async function enforceStylePreviewSession(): Promise<AdminSession> {
  try {
    return await requireSession()
  } catch (err) {
    if (err instanceof Error && err.message.includes('No "redirect" export is defined')) {
      return serverRedirect('/login')
    }
    throw err
  }
}

async function ownContent(session: AdminSession, locale: 'zh-CN' | 'en') {
  try {
    return await readStylePreviewContent(await getDb(), session, locale)
  } catch {
    return null
  }
}

async function shopIndustry(session: AdminSession): Promise<string | null> {
  try {
    return await readShopIndustry(await getDb(), session)
  } catch {
    // no database: the browser asks for it with the rest of the page's context
    return null
  }
}

/** 'design': a demo design is saved, and it is none of these styles */
async function savedScheme(session: AdminSession): Promise<StyleSchemeKey | 'design' | null> {
  try {
    if (await readSavedWizardDesign(await getDb(), session)) return 'design'
    const saved = await readSavedThemeId(await getDb(), session)
    const generated = resolveStyleSchemeProfiles(saved?.industry).find((p) => p.builtinThemeId === saved?.themeId)?.scheme
    if (generated) return generated
    const chosen = await readSavedWizardTheme(await getDb(), session)
    return chosen ? normalizeStyleScheme(chosen) : null
  } catch {
    return null
  }
}

export default async function OnboardingStylePreviewPage(props?: { searchParams?: Promise<{ scheme?: string; theme?: string; viewport?: string }> }) {
  const session = await enforceStylePreviewSession()
  const [rawLocale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ scheme?: string; theme?: string; viewport?: string }>({}),
  ])
  const uiLocale: 'zh-CN' | 'en' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  const requested = resolvedSearch?.scheme ?? resolvedSearch?.theme
  const saved = requested ? null : await savedScheme(session)
  const initialScheme = saved === 'design' ? null : (saved ?? normalizeStyleScheme(requested))
  const industryCode = unprovisionedDemo ? null : await shopIndustry(session)
  const oneStyle = industryCode !== null && offeredStyleProfiles(industryCode).length === 1
  const initialViewport = normalizePreviewViewport(resolvedSearch?.viewport)
  const content = unprovisionedDemo ? null : await ownContent(session, uiLocale)

  return (
    <AppShell current="/onboarding" title={copy.pageTitle}>
      <header className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/onboarding/fact-review" data-style-nav="back-fact-review">
                {copy.nav.backToFactReview}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/onboarding" data-style-nav="back-wizard">
                {copy.nav.backToWizard}
              </Link>
            </Button>
            <Button asChild variant="default" className="ui-press-primary min-h-11">
              <Link href="/onboarding/preflight" data-style-nav="continue-preflight">
                {copy.nav.continueToPreflight}
              </Link>
            </Button>
          </div>
        </div>
        <p className="type-body text-ink-muted">{oneStyle ? copy.pageSubtitleOne : copy.pageSubtitle}</p>
      </header>

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={uiLocale} />
        </div>
      ) : (
        <OnboardingStylePreviewWorkbench
          key={uiLocale}
          locale={uiLocale}
          initialScheme={initialScheme}
          industryCode={industryCode}
          initialViewport={initialViewport}
          ownContent={content}
        />
      )}
    </AppShell>
  )
}
