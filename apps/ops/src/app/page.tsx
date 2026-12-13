import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { OpsTriStatePanel } from '@/components/ops-tristate'
import { parseOpsViewState } from '@/components/ops-view-state'

export const dynamic = 'force-dynamic'

export default async function OpsHome({ searchParams }: { searchParams?: Promise<{ state?: string | string[] }> }) {
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const copy = locale === 'en' ? en : zhCN

  return (
    <OpsShell
      current="/"
      locale={locale}
      title={copy.sections.overview.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      <OpsTriStatePanel section="overview" locale={locale} initialState={parseOpsViewState(params.state)} />
    </OpsShell>
  )
}
