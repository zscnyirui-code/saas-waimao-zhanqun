import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { WwwPricingPage } from '@/components/www-pricing-page'
import { getWwwCopy } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'
import { loadPublicPrices } from '@/server/public-prices'

const ADMIN_URL = resolveWwwAdminUrl()

// Prices are read from the database on every request; a build-time copy would go stale.
export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = getWwwCopy(locale).pages.pricing
  return { title: copy.title, description: copy.subtitle }
}

export default async function PricingRoute() {
  const [locale, t, prices] = await Promise.all([getLocale(), getTranslations(), loadPublicPrices()])
  return (
    <WwwPricingPage
      locale={locale}
      adminUrl={ADMIN_URL}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      prices={prices}
    />
  )
}
