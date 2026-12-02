'use server'

import { isEnabledAdminLocale } from '@platform/i18n'
import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { LOCALE_COOKIE } from '@/i18n/request'
import { cookieSecure } from '@/server/profile'

/** 切换后台语言：记在 Cookie 里，一年有效。只接受已经开放的语言。 */
export async function setLocale(formData: FormData): Promise<void> {
  const locale = formData.get('locale')
  if (!isEnabledAdminLocale(locale)) return
  const store = await cookies()
  store.set(LOCALE_COOKIE, locale, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', httpOnly: true, secure: await cookieSecure() })
  revalidatePath('/', 'layout')
}
