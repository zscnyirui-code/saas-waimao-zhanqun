import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { WwwRatesPage } from '@/components/www-rates-page'
import { getWwwCopy } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'
import { loadPublicPriceList } from '@/server/public-price-list'

const ADMIN_URL = resolveWwwAdminUrl()

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = getWwwCopy(locale).pages.rates
  return { title: copy.title, description: copy.subtitle }
}

export default async function RatesRoute() {
  const [locale, t, priceList] = await Promise.all([getLocale(), getTranslations(), loadPublicPriceList()])
  return (
    <WwwRatesPage
      locale={locale}
      adminUrl={ADMIN_URL}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      priceList={priceList}
    />
  )
}
