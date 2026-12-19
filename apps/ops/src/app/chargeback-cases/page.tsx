import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { parseExplicitChargebackViewState } from './chargeback-case-model'
import { ChargebackCaseWorkbench } from './chargeback-case-workbench'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireChargebackCasesOpsSession } from './ops-route-session'
import { isPaymentGatewayLiveConfigured } from './payment-sandbox-evidence'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

/** 平台运营台 /chargeback-cases 专页：承载三项法定举证核查、超截止期阻断、重复回调幂等归并、双人收款限制复核与沙箱回执 */
export default async function OpsChargebackCasesPage({
  searchParams,
}: {
  readonly searchParams?: Promise<{ state?: string | string[]; gateway?: string | string[] }>
}) {
  const session = await requireChargebackCasesOpsSession('/chargeback-cases')
  const [locale, t, params] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ?? Promise.resolve<{ state?: string | string[]; gateway?: string | string[] }>({}),
  ])
  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitChargebackViewState(params.state)
  const gatewayRaw = Array.isArray(params.gateway) ? params.gateway[0] : params.gateway
  const sandboxMode = gatewayRaw === 'live' ? false : !isPaymentGatewayLiveConfigured()
  const staffStatusLabel = `${session.email} · ${session.role}`

  return (
    <OpsShell
      current="/chargeback-cases"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <ChargebackCaseWorkbench
        locale={locale}
        viewState={explicitState}
        sandboxMode={sandboxMode}
        currentStaffId={session.staffId}
        currentStaffRole={session.role}
      />
    </OpsShell>
  )
}
