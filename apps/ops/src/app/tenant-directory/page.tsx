import { isAppError } from '@platform/core'
import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { hasConfiguredOpsDatabase } from '@/server/db'
import { loadOpsTenantDirectorySsrSnapshot } from '@/server/ops-tenant-directory-loader'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireTenantDirectoryOpsSession } from './ops-route-session'
import {
  containsRawUuid,
  parseExplicitDirectoryViewState,
  TENANT_ACCOUNT_STATUSES,
  TENANT_TRUST_TIERS,
  type TenantDirectoryFilterParams,
  type TenantDirectoryItem,
  type TenantOverviewKpis,
  toShortEntityRef,
} from './tenant-directory-model'
import { TenantDirectoryWorkbench } from './tenant-directory-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

function firstParam(raw?: string | string[]): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw
}

function buildSafeInitialFilters(params: {
  readonly q?: string | string[]
  readonly status?: string | string[]
  readonly tier?: string | string[]
}): TenantDirectoryFilterParams {
  const rawQ = firstParam(params.q)?.trim() ?? ''
  const safeQ = rawQ && containsRawUuid(rawQ) ? toShortEntityRef(rawQ.toLowerCase(), 'TNT') : rawQ
  const rawStatus = firstParam(params.status)?.trim().toUpperCase() ?? 'ALL'
  const safeStatus = (TENANT_ACCOUNT_STATUSES as readonly string[]).includes(rawStatus) ? rawStatus : 'ALL'
  const rawTier = firstParam(params.tier)?.trim().toUpperCase() ?? 'ALL'
  const safeTier = (TENANT_TRUST_TIERS as readonly string[]).includes(rawTier) ? rawTier : 'ALL'
  return { q: safeQ, status: safeStatus, tier: safeTier }
}

/** 平台运营台 /tenant-directory 专页：承载总览可算指标栏、跨租户零隐私目录检索与带巡检理由审计留痕的租户 360 五维只读工作台 */
export default async function OpsTenantDirectoryPage({
  searchParams,
}: {
  readonly searchParams?: Promise<{
    state?: string | string[]
    q?: string | string[]
    status?: string | string[]
    tier?: string | string[]
  }>
}) {
  const session = await requireTenantDirectoryOpsSession('/tenant-directory')
  const [locale, t, params] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ??
      Promise.resolve<{
        state?: string | string[]
        q?: string | string[]
        status?: string | string[]
        tier?: string | string[]
      }>({}),
  ])

  const copy = locale === 'en' ? enCopy : zhCopy
  let explicitState = parseExplicitDirectoryViewState(params.state)
  const initialFilters = buildSafeInitialFilters(params)

  let initialOverview: TenantOverviewKpis | undefined
  let initialTenants: readonly TenantDirectoryItem[] | undefined
  if (!explicitState && hasConfiguredOpsDatabase()) {
    try {
      const snapshot = await loadOpsTenantDirectorySsrSnapshot({
        session,
        filters: initialFilters,
      })
      initialOverview = snapshot.overview
      initialTenants = snapshot.tenants
    } catch (err) {
      const code = isAppError(err) ? err.code : (err as { code?: unknown } | null)?.code
      explicitState = code === 'forbidden' || code === 'unauthenticated' || code === '42501' ? 'forbidden' : 'error'
    }
  }

  const staffStatusLabel = `${toShortEntityRef(session.staffId, 'STF')} · ${session.role}`

  return (
    <OpsShell
      current="/tenants"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <TenantDirectoryWorkbench
        locale={locale}
        viewState={explicitState}
        currentStaffId={session.staffId}
        currentStaffRole={session.role}
        initialOverview={initialOverview}
        initialTenants={initialTenants}
        initialFilters={initialFilters}
        autoFetchOnMount={!explicitState}
      />
    </OpsShell>
  )
}
