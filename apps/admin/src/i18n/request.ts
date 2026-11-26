// 后台的语言不放在地址里（后台不需要被搜索引擎收录）：看这个人选过的语言（Cookie），没选过看浏览器偏好。
import { MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { cookies, headers } from 'next/headers'
import { getRequestConfig } from 'next-intl/server'

export const LOCALE_COOKIE = 'locale'

export default getRequestConfig(async () => {
  const cookieStore = await cookies()
  const headerStore = await headers()
  const locale = negotiateAdminLocale(cookieStore.get(LOCALE_COOKIE)?.value, headerStore.get('accept-language'))
  return { locale, messages: MESSAGES[locale], timeZone: 'UTC' }
})
