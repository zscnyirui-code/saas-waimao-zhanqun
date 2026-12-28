'use server'

import { isEnabledAdminLocale } from '@platform/i18n'
import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { LOCALE_COOKIE } from '@/i18n/request'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { cookieSecure } from '@/server/profile'
import { currentSession } from '@/server/session'

/** Mails and notifications follow the account's language, so a signed-in member's choice is kept there too. */
async function rememberLocale(locale: string): Promise<void> {
  try {
    const session = await currentSession()
    if (!session || !isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return
    const db = await getDb()
    await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) => tx.query('UPDATE user_account SET preferred_locale = $1 WHERE id = app_user_id()', [locale]))
  } catch (error) {
    console.error('language choice not saved to the account', error instanceof Error ? error.message : error)
  }
}

/** 切换后台语言：记在 Cookie 里，一年有效。只接受已经开放的语言。 */
export async function setLocale(formData: FormData): Promise<void> {
  const locale = formData.get('locale')
  if (!isEnabledAdminLocale(locale)) return
  const store = await cookies()
  store.set(LOCALE_COOKIE, locale, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', httpOnly: true, secure: await cookieSecure() })
  await rememberLocale(locale)
  revalidatePath('/', 'layout')
}
