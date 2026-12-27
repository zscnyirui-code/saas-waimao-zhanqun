import { negotiateAdminLocale } from '@platform/i18n'
import { cookies, headers } from 'next/headers'

export type MailLocale = 'en' | 'zh-CN'

/** The language of the page the person is on: their chosen language, else what the browser asks for. */
export async function mailLocale(): Promise<MailLocale> {
  try {
    const [cookieStore, headerStore] = await Promise.all([cookies(), headers()])
    return negotiateAdminLocale(cookieStore.get('locale')?.value, headerStore.get('accept-language')) === 'zh-CN' ? 'zh-CN' : 'en'
  } catch {
    // outside a request there is no page language
    return 'en'
  }
}
