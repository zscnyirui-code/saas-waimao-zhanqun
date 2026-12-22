import { getLocale, getTranslations } from 'next-intl/server'
import { TemplateNotFoundView } from '@/components/detail-pages/template-detail-view'
import { LanguageSwitcher } from '@/components/language-switcher'

import { resolveWwwAdminUrl } from '@/server/admin-url'

export default async function TemplateDetailNotFound() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  return (
    <TemplateNotFoundView
      locale={locale}
      adminUrl={resolveWwwAdminUrl()}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    />
  )
}
