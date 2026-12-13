import { getLocale, getTranslations } from 'next-intl/server'
import { JoinFunnel } from '@/components/join-funnel'
import { LanguageSwitcher } from '@/components/language-switcher'
import { WwwShell } from '@/components/www-shell'

const ADMIN_URL = process.env.ADMIN_URL ?? 'http://localhost:3100'

export default async function JoinPage() {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])

  return (
    <WwwShell locale={locale} activePath="/join" adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />}>
      <div className="mx-auto w-full max-w-4xl px-4 py-10 md:px-8 md:py-14">
        <JoinFunnel locale={locale} adminUrl={ADMIN_URL} />
      </div>
    </WwwShell>
  )
}
