import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy } from '@/components/www-shell'
import { WwwStatusPage } from '@/components/www-status-page'

import { resolveWwwAdminUrl } from '@/server/admin-url'

const ADMIN_URL = resolveWwwAdminUrl()

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = getWwwCopy(locale).pages.status
  return { title: copy.title, description: copy.subtitle }
}

export default async function StatusRoute() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  return <WwwStatusPage locale={locale} adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />} />
}
