import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { parseExplicitAutomationViewState } from './automation-control-model'
import { AutomationControlWorkbench } from './automation-control-workbench'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireAutomationControlOpsSession } from './ops-route-session'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

/** 平台运营台 /automation-control 专页：承载三层紧急暂停、恢复前资格核对、已撤排期防复活与延时恢复事后复查工作台 */
export default async function OpsAutomationControlPage({ searchParams }: { readonly searchParams?: Promise<{ state?: string | string[] }> }) {
  const session = await requireAutomationControlOpsSession('/automation-control')
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ state?: string | string[] }>({})])
  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitAutomationViewState(params.state)
  const staffStatusLabel = `${session.email} · ${session.role}`

  return (
    <OpsShell
      current="/feature-flags"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <AutomationControlWorkbench locale={locale} viewState={explicitState} currentStaffId={session.staffId} currentStaffRole={session.role} live />
    </OpsShell>
  )
}
