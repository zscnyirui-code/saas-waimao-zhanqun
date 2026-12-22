import { getLocale, getTranslations } from 'next-intl/server'
import { HelpArticleNotFoundView } from '@/components/detail-pages/help-article-detail-view'
import { LanguageSwitcher } from '@/components/language-switcher'

import { resolveWwwAdminUrl } from '@/server/admin-url'

export default async function HelpArticleDetailNotFound() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  return (
    <HelpArticleNotFoundView
      locale={locale}
      adminUrl={resolveWwwAdminUrl()}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    />
  )
}
