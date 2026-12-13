import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy } from '@/components/www-shell'
import { WwwTemplatesPage } from '@/components/www-templates-page'

const ADMIN_URL = process.env.ADMIN_URL ?? 'http://localhost:3100'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = getWwwCopy(locale).pages.templates
  return { title: copy.title, description: copy.subtitle }
}

export default async function TemplatesRoute() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  return <WwwTemplatesPage locale={locale} adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />} />
}
