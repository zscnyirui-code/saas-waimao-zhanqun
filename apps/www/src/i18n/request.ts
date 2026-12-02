// 语言记在本应用自己的 Cookie 里，没选过看浏览器偏好。
// Cookie 名与商户后台（locale）、运营台（ops_locale）不同：本机各应用同在 localhost，Cookie 按主机名共用，名字必须分开。
import { MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { cookies, headers } from 'next/headers'
import { getRequestConfig } from 'next-intl/server'

export const LOCALE_COOKIE = 'www_locale'

export default getRequestConfig(async () => {
  const cookieStore = await cookies()
  const headerStore = await headers()
  const locale = negotiateAdminLocale(cookieStore.get(LOCALE_COOKIE)?.value, headerStore.get('accept-language'))
  return { locale, messages: MESSAGES[locale], timeZone: 'UTC' }
})
