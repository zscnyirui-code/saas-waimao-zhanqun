import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { LegalComplianceWorkbench } from '@/components/legal-compliance/legal-compliance-workbench'
import enCopy from '@/components/legal-compliance/messages.en.json'
import zhCopy from '@/components/legal-compliance/messages.zh-CN.json'
import { requireOpsSession } from '@/components/legal-compliance/ops-route-session'
import { OpsShell } from '@/components/ops-shell'
import { parseExplicitOpsViewState } from '@/components/ops-view-state'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

/** 平台运营台 /compliance-map 专页：承载侵权下架与官方来函受限证据流、合规数据地图及子处理方/司法辖区登记册 */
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
      <LegalComplianceWorkbench locale={locale} viewState={explicitState} currentStaffId={session.staffId} currentStaffRole={session.role} />
    </OpsShell>
  )
}
