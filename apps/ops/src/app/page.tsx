import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { OpsAccessDeniedPanel } from '@/components/ops-access-denied'
import { parseOpsUnauthorizedState } from '@/components/ops-access-state'
import { OpsShell } from '@/components/ops-shell'
import { OpsRoutePanel } from '@/components/ops-tristate'
import { parseExplicitOpsViewState } from '@/components/ops-view-state'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'
import { applyOpsHomeQueuePaginationIfRequested } from '@/server/ops-queues-pagination'
import { loadOpsLiveSectionData } from '@/server/ops-workbench-loader'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN
  return { title: copy.sections.overview.title }
}

type OpsHomeSearchParams = {
  state?: string | string[]
  access?: string | string[]
  queue?: string | string[]
  page?: string | string[]
  pageSize?: string | string[]
  limit?: string | string[]
  cursor?: string | string[]
}

export default async function OpsHome({ searchParams }: { searchParams?: Promise<OpsHomeSearchParams> }) {
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<OpsHomeSearchParams>({})])
  const copy = locale === 'en' ? en : zhCN
  const unauthorizedState = parseOpsUnauthorizedState(params.access)
  const explicitState = parseExplicitOpsViewState(params.state)
  const baseLiveData = explicitState ? undefined : await loadOpsLiveSectionData('overview')
  const liveData = explicitState ? undefined : await applyOpsHomeQueuePaginationIfRequested(baseLiveData, params)
  const staffStatusLabel =
    liveData?.connected && liveData.staff ? `${liveData.staff.email ?? liveData.staff.displayName} · ${liveData.staff.staffRole}` : undefined

  return (
    <OpsShell
      current="/"
      locale={locale}
      title={copy.sections.overview.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {unauthorizedState ? (
        <OpsAccessDeniedPanel variant={unauthorizedState} locale={locale} currentRole={liveData?.connected ? liveData.staff?.staffRole : null} backHref="/" />
      ) : explicitState ? (
        <OpsRoutePanel section="overview" locale={locale} initialState={explicitState} />
      ) : (
        <OpsConsoleWorkbench section="overview" locale={locale} liveData={liveData} />
      )}
    </OpsShell>
  )
}
