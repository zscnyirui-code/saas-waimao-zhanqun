import { getLocale, getTranslations } from 'next-intl/server'
import { signOut } from '@/app/login/actions'
import { AppShell } from '@/components/app-shell'
import { MoreGroupedCards } from '@/components/mobile/more-grouped-cards'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { loadMemberIdentity } from '@/server/member-identity'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** 手机后台 M06「更多」分组卡片页（Figma 2:3 · 12:421） */
export default async function MorePage() {
  const session = await requireSession()
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const title = t('nav.more')
  const identity =
    hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId) ? await loadMemberIdentity(await getDb(), session, locale) : null

  return (
    <AppShell current="/more" title={title}>
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{title}</h1>
      <div className="mx-auto max-w-2xl md:mt-6">
        <MoreGroupedCards locale={locale} current="/more" signOutAction={signOut} identity={identity} />
      </div>
    </AppShell>
  )
}
