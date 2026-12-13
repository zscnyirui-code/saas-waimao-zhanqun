import { getLocale, getTranslations } from 'next-intl/server'
import { JoinFunnel } from '@/components/join-funnel'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'

const ADMIN_URL = process.env.ADMIN_URL ?? 'http://localhost:3100'

export default async function JoinPage() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const copy = locale === 'en' ? en : zhCN

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:bg-surface focus:px-3 focus:py-2"
      >
        {t('common.skipToContent')}
      </a>
      <header className="bg-[#090d16] text-sidebar-ink">
        <div className="mx-auto flex min-h-[66px] max-w-6xl items-center justify-between gap-4 px-4 py-3 md:px-8">
          <a href="/" className="flex items-center gap-2.5 text-base font-medium text-white">
            <span aria-hidden="true" className="size-8 shrink-0 rounded-[var(--radius-control)] bg-brand" />
            <span>{copy.brandName}</span>
          </a>
          <LanguageSwitcher />
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 md:px-8 md:py-14">
        <JoinFunnel locale={locale} adminUrl={ADMIN_URL} />
      </main>
    </div>
  )
}
