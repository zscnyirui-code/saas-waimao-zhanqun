import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { JURISDICTION_CODES, type JurisdictionCode, parseExplicitComplianceViewState, toShortEntityRef } from './compliance-registry-model'
import { ComplianceRegistryWorkbench } from './compliance-registry-workbench'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireComplianceRegistryOpsSession } from './ops-route-session'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

function firstParam(raw?: string | string[]): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw
}

function parseJurisdictionParam(raw?: string | string[]): 'ALL' | JurisdictionCode {
  const candidate = firstParam(raw)?.trim().toUpperCase()
  if (candidate && (JURISDICTION_CODES as readonly string[]).includes(candidate)) {
    return candidate as JurisdictionCode
  }
  return 'ALL'
}

/** 平台运营台 /compliance-registry 专页：承载五维合规数据地图、子处理方三十天公告门禁、税务开票财务核定与条款同意登记册 */
export default async function OpsComplianceRegistryPage({
  searchParams,
}: {
  readonly searchParams?: Promise<{
    state?: string | string[]
    jurisdiction?: string | string[]
    q?: string | string[]
  }>
}) {
  const session = await requireComplianceRegistryOpsSession('/compliance-registry')
  const [locale, t, params] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ??
      Promise.resolve<{
        state?: string | string[]
        jurisdiction?: string | string[]
        q?: string | string[]
      }>({}),
  ])

  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitComplianceViewState(params.state)
  const staffStatusLabel = `${toShortEntityRef(session.staffId, 'STF')} · ${session.role}`

  return (
    <OpsShell
      current="/compliance"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <ComplianceRegistryWorkbench
        locale={locale}
        viewState={explicitState}
        currentStaffId={session.staffId}
        currentStaffRole={session.role}
        initialFilters={{
          jurisdiction: parseJurisdictionParam(params.jurisdiction),
          keyword: firstParam(params.q) ?? '',
        }}
      />
    </OpsShell>
  )
}
