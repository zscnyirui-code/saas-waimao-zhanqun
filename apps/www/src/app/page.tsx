import { getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'

/** 商户后台的地址：本机默认 3100 端口，部署时由环境变量给出 */
const ADMIN_URL = process.env.ADMIN_URL ?? 'http://localhost:3100'

export default async function WwwHome() {
  const t = await getTranslations()
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:bg-surface focus:px-3 focus:py-2"
      >
        {t('common.skipToContent')}
      </a>
      <header className="flex items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3 md:px-8">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
          <span className="text-sm font-semibold">{t('www.title')}</span>
        </div>
        <LanguageSwitcher />
      </header>
      <main id="main" className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-4 py-16 md:px-8">
        <h1 className="text-3xl font-semibold md:text-5xl">{t('auth.heroTitle')}</h1>
        <p className="mt-4 text-base text-ink-muted md:text-lg">{t('www.tagline')}</p>
        <div className="mt-8">
          <a
            href={ADMIN_URL}
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
          >
            {t('www.cta')}
          </a>
        </div>
        <p className="mt-10 rounded-[var(--radius-control)] bg-surface-muted px-4 py-3 text-sm text-ink-muted">{t('www.skeletonNotice')}</p>
      </main>
    </div>
  )
}
