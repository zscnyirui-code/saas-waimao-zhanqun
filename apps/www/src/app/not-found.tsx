import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy, WwwShell } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'

/**
 * 官网 404 友好空态页（Tokens v2 + 统一导航壳 + 中英双语）。
 */
export default async function NotFound() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const copy = getWwwCopy(locale).states

  return (
    <WwwShell locale={locale} adminUrl={resolveWwwAdminUrl()} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />}>
      <section className="px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto max-w-2xl rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)] md:p-8">
          <p className="text-xs font-medium text-brand-strong">{copy.notFoundEyebrow}</p>
          <h1 className="mt-2 text-[28px] font-bold leading-[36px] text-ink">{copy.notFoundTitle}</h1>
          <p className="mt-3 text-sm leading-6 text-ink-muted">{copy.notFoundBody}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a
              href="/"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.notFoundCtaHome}
            </a>
            <a
              href="/help"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.notFoundCtaHelp}
            </a>
          </div>
        </div>
      </section>
    </WwwShell>
  )
}
