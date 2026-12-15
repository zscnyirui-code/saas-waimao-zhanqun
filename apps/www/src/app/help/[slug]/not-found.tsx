import { getLocale, getTranslations } from 'next-intl/server'
import { HelpArticleNotFoundView } from '@/components/detail-pages/help-article-detail-view'
import { LanguageSwitcher } from '@/components/language-switcher'

const ADMIN_URL = process.env.ADMIN_URL ?? 'http://localhost:3100'

export default async function HelpArticleDetailNotFound() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  return <HelpArticleNotFoundView locale={locale} adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />} />
}
