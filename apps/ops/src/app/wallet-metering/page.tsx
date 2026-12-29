import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { BankTopupPanel } from './bank-topup-panel'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireWalletMeteringOpsSession } from './ops-route-session'
import { PriceListPanel } from './price-list-panel'
import { ReceivingAccountPanel } from './receiving-account-panel'
import { RefundRequestPanel } from './refund-request-panel'
import { parseExplicitWalletMeteringViewState } from './wallet-metering-model'
import { WalletMeteringWorkbench } from './wallet-metering-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

interface WalletMeteringPageSearchParams {
  readonly state?: string | string[]
  readonly provider?: string | string[]
  readonly periodMonth?: string | string[]
  readonly keyword?: string | string[]
}

/** 平台运营台 /wallet-metering 专页：承载钱包人工调账、冲正、补偿与免费上限调整，以及每日计量对账与第三方费用回收月表 */
export default async function OpsWalletMeteringPage({ searchParams }: { readonly searchParams?: Promise<WalletMeteringPageSearchParams> }) {
  const session = await requireWalletMeteringOpsSession('/wallet-metering')
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<WalletMeteringPageSearchParams>({})])
  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitWalletMeteringViewState(params.state)
  const providerRaw = Array.isArray(params.provider) ? params.provider[0] : params.provider
  const providerConnected = providerRaw !== 'disconnected'
  const periodRaw = Array.isArray(params.periodMonth) ? params.periodMonth[0] : params.periodMonth
  const keywordRaw = Array.isArray(params.keyword) ? params.keyword[0] : params.keyword
  const initialFilters =
    typeof periodRaw === 'string' || typeof keywordRaw === 'string'
      ? {
          ...(typeof periodRaw === 'string' ? { periodMonth: periodRaw } : {}),
          ...(typeof keywordRaw === 'string' ? { keyword: keywordRaw } : {}),
        }
      : undefined
  const staffStatusLabel = `${session.email} · ${session.role}`
  const effectiveStaffRole = session.staffRole ?? session.role

  return (
    <OpsShell
      current="/wallet-metering"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <div className="min-w-0 space-y-6">
        {explicitState ? null : <BankTopupPanel locale={locale} />}
        {explicitState ? null : <RefundRequestPanel locale={locale} />}
        {explicitState ? null : <PriceListPanel locale={locale} />}
        {explicitState ? null : <ReceivingAccountPanel locale={locale} canManage={effectiveStaffRole === 'PLATFORM_ADMIN'} />}
        <WalletMeteringWorkbench
          locale={locale}
          viewState={explicitState}
          providerConnected={providerConnected}
          initialFilters={initialFilters}
          currentStaffId={session.staffId}
          currentStaffRole={effectiveStaffRole}
          liveData
        />
      </div>
    </OpsShell>
  )
}
