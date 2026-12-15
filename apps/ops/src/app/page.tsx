import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { OpsRoutePanel } from '@/components/ops-tristate'
import { parseExplicitOpsViewState } from '@/components/ops-view-state'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'
import { loadOpsLiveSectionData } from '@/server/ops-workbench-loader'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN
  return { title: copy.sections.overview.title }
}

export default async function OpsHome({ searchParams }: { searchParams?: Promise<{ state?: string | string[] }> }) {
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const copy = locale === 'en' ? en : zhCN
  const explicitState = parseExplicitOpsViewState(params.state)
  const liveData = explicitState ? undefined : await loadOpsLiveSectionData('overview')
  const staffStatusLabel =
    liveData?.connected && liveData.staff ? `${liveData.staff.email ?? liveData.staff.displayName} · ${liveData.staff.opsRole}` : undefined

  return (
    <OpsShell
      current="/"
      locale={locale}
      title={copy.sections.overview.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {explicitState ? (
        <OpsRoutePanel section="overview" locale={locale} initialState={explicitState} />
      ) : (
        <OpsConsoleWorkbench section="overview" locale={locale} liveData={liveData} />
      )}
    </OpsShell>
  )
}
