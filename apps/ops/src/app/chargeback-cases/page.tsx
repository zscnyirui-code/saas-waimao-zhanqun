import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { listOpsChargebackCasesFromDb } from '@/server/ops-chargeback'
import type { OpsStaffSession } from '@/server/staff-session'
import { DISPUTE_EVIDENCE_WRITE_ROLES } from '../../../../../packages/db-repositories/src/ops-dispute-evidence-repo.ts'
import { parseExplicitChargebackViewState } from './chargeback-case-model'
import { ChargebackCaseWorkbench } from './chargeback-case-workbench'
import { ChargebackLive } from './chargeback-live'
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

async function loadLive(session: OpsStaffSession) {
  try {
    const { staffRole, cases } = await listOpsChargebackCasesFromDb(await getOpsDb(), {
      staffId: session.staffId,
      email: session.email,
      tenantIds: session.qaTenantIds,
    })
    const canWrite = !session.qaTenantIds && (DISPUTE_EVIDENCE_WRITE_ROLES as readonly string[]).includes(staffRole)
    return { canWrite, cases }
  } catch {
    return { canWrite: false, cases: null }
  }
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
  // 连着数据库且未指定预览状态时只显示真实争议；沙箱工作台用于无数据库的本地预览或显式 ?state= 五态验收
  const live = !explicitState && hasConfiguredOpsDatabase() ? await loadLive(session) : null

  return (
    <OpsShell
      current="/chargeback-cases"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {live ? (
        <ChargebackLive locale={locale} cases={live.cases} canWrite={live.canWrite} nowMs={Date.now()} />
      ) : (
        <ChargebackCaseWorkbench
          locale={locale}
          viewState={explicitState}
          sandboxMode={sandboxMode}
          currentStaffId={session.staffId}
          currentStaffRole={session.role}
        />
      )}
    </OpsShell>
  )
}
