import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { LegalComplianceWorkbench } from '@/components/legal-compliance/legal-compliance-workbench'
import { LiveComplianceMap } from '@/components/legal-compliance/live-compliance-map'
import enCopy from '@/components/legal-compliance/messages.en.json'
import zhCopy from '@/components/legal-compliance/messages.zh-CN.json'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import { OpsShell } from '@/components/ops-shell'
import { parseExplicitOpsViewState } from '@/components/ops-view-state'
import { loadComplianceMap } from '@/server/compliance-map'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

/** 平台运营台 /compliance-map 专页：知识产权投诉、数据地图、子处理方与法务文档版本的真库只读总览 */
export default async function OpsComplianceMapPage({ searchParams }: { searchParams?: Promise<{ state?: string | string[] }> }) {
  const session = await requireOpsSession('/compliance-map')
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitOpsViewState(params.state)
  const staffStatusLabel = `${session.email} · ${session.role}`

  return (
    <OpsShell
      current="/compliance-map"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {explicitState ? (
        <LegalComplianceWorkbench locale={locale} viewState={explicitState} />
      ) : (
        <LiveComplianceMap locale={locale} data={await loadComplianceMap()} />
      )}
    </OpsShell>
  )
}
