import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { WwwHelpPage } from '@/components/www-help-page'
import { getWwwCopy } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'
import { readPublicHelpArticles } from '@/server/help-articles'

const ADMIN_URL = resolveWwwAdminUrl()

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = getWwwCopy(locale).pages.help
  return { title: copy.title, description: copy.subtitle }
}

export default async function HelpRoute({ searchParams }: { searchParams?: Promise<{ q?: string | string[] }> }) {
  const [locale, t, search] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const q = [search?.q].flat()[0]?.slice(0, 100) ?? ''
  return (
    <WwwHelpPage
      locale={locale}
      adminUrl={ADMIN_URL}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      articles={await readPublicHelpArticles(locale)}
      query={q}
    />
  )
}
