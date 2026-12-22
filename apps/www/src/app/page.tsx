import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { WwwLanding } from '@/components/www-landing'

/** 商户后台的地址：本机默认 3100 端口，部署时由环境变量给出 */
import { resolveWwwAdminUrl } from '@/server/admin-url'

const ADMIN_URL = resolveWwwAdminUrl()

export default async function WwwHome() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  return <WwwLanding locale={locale} adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />} />
}
