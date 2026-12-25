// 没有接通、也没有别的专页可去的运营台地址：如实说明，不放任何操作控件。
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { LanguageSwitcher } from './language-switcher'
import extEn from './messages/ops-extended.en.json'
import extZh from './messages/ops-extended.zh-CN.json'
import type { OpsExtendedSectionSlug } from './ops-nav'
import { OpsShell } from './ops-shell'

export async function OpsStatementPage({
  slug,
  statement,
  children,
}: {
  slug: OpsExtendedSectionSlug
  statement: { readonly en: string; readonly zh: string }
  children?: ReactNode
}) {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const copy = locale === 'en' ? extEn : extZh
  return (
    <OpsShell
      current={`/${slug}`}
      locale={locale}
      title={copy.extended[slug].title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <p className="text-sm text-ink">{locale === 'en' ? statement.en : statement.zh}</p>
        {children}
        <Link
          href="/"
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          {copy.backToOverview}
        </Link>
      </section>
    </OpsShell>
  )
}
