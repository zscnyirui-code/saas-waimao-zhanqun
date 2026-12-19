import { getLocale, getTranslations } from 'next-intl/server'
import { TemplateNotFoundView } from '@/components/detail-pages/template-detail-view'
import { LanguageSwitcher } from '@/components/language-switcher'

const ADMIN_URL = process.env.ADMIN_URL ?? 'http://localhost:3100'

export default async function TemplateDetailNotFound() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  return <TemplateNotFoundView locale={locale} adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />} />
}
