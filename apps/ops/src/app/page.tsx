import { getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'

export const dynamic = 'force-dynamic'

export default async function OpsHome() {
  const t = await getTranslations()
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:bg-surface focus:px-3 focus:py-2"
      >
        {t('common.skipToContent')}
      </a>
      <header className="flex items-center justify-between gap-3 bg-sidebar px-4 py-3 text-sidebar-ink md:px-8">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
          <span className="text-sm font-semibold text-white">{t('ops.title')}</span>
        </div>
        <LanguageSwitcher />
      </header>
      <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 md:px-8">
        <h1 className="text-2xl font-semibold">{t('ops.title')}</h1>
        <p className="mt-1 text-sm text-ink-muted">{t('ops.subtitle')}</p>
        <section aria-labelledby="ops-status" className="mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 id="ops-status" className="text-base font-semibold">
            {t('common.notConnected')}
          </h2>
          <p className="mt-2 text-sm text-ink-muted">{t('ops.notConnected')}</p>
          <p className="mt-2 text-sm text-ink-muted">{t('ops.skeletonNotice')}</p>
        </section>
      </main>
    </div>
  )
}
