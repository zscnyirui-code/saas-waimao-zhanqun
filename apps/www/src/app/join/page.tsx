import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { JoinFunnel } from '@/components/join-funnel'
import { parseJoinReferralParam, parseMarketingJoinHandoff, pickAttributionParams } from '@/components/join-handoff'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy, WwwShell } from '@/components/www-shell'

import { resolveWwwAdminUrl } from '@/server/admin-url'

const ADMIN_URL = resolveWwwAdminUrl()

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = getWwwCopy(locale).join
  return { title: copy.title, description: copy.subtitle }
}

export default async function JoinPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const [locale, t, query] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ])
  const attributionParams = pickAttributionParams(query)
  const marketingHandoff = parseMarketingJoinHandoff(query)
  const initialReferralCode = parseJoinReferralParam(query) ?? (typeof query.invite === 'string' ? query.invite : undefined)

  return (
    <WwwShell locale={locale} activePath="/join" adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />}>
      <div className="mx-auto w-full max-w-4xl px-4 py-10 md:px-8 md:py-14">
        <JoinFunnel
          locale={locale}
          adminUrl={ADMIN_URL}
          attributionParams={attributionParams}
          marketingHandoff={marketingHandoff}
          initialReferralCode={initialReferralCode}
          enableLiveSignup
        />
      </div>
    </WwwShell>
  )
}
