import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { EDITOR_WINDOW } from '@/lib/editor-window-name'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { loadSiteStyle } from '@/server/site-style'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'
import { SiteStyleForm } from './site-style-form'
import { ThemeCatalog } from './theme-catalog'

export const dynamic = 'force-dynamic'

export default async function SiteThemePage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string; detail?: string }> }) {
  const session = await requireSession()
  const blocked = await roleGate(session, 'website', '/site/theme')
  if (blocked) return blocked
  const [locale, navT, params] = await Promise.all([getLocale(), getTranslations('nav'), searchParams])
  const style = await loadSiteStyle(await getDb(), session)
  const uiLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = (uiLocale === 'en' ? en : zhCN).theme
  const title = navT('siteTheme')

  return (
    <AppShell current="/site/theme" title={title}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/onboarding">{copy.openOnboarding}</Link>
            </Button>
            <Button asChild className="min-h-11">
              <Link href="/editor" target={EDITOR_WINDOW}>
                {copy.openEditor}
              </Link>
            </Button>
          </div>
        </header>

        <SiteStyleForm style={style} locale={uiLocale} saved={params.saved === '1'} error={params.error} detail={params.detail} />

        <ThemeCatalog locale={uiLocale} openEditorLabel={copy.openEditor} />

        <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="type-h3 text-ink">{copy.guaranteesTitle}</h2>
          <ul className="space-y-2 text-sm text-ink-muted">
            <li>• {copy.guarantees.static}</li>
            <li>• {copy.guarantees.facts}</li>
            <li>• {copy.guarantees.tokens}</li>
          </ul>
        </section>
      </div>
    </AppShell>
  )
}
