import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { formatMalaysiaAuditDateTime } from '@/app/staff-audit/staff-audit-model'
import { containsRawUuid, toShortEntityRef } from '@/app/tenant-directory/tenant-directory-model'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { parseJitState } from '@/components/workbench/detail-state'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'
import { TenantLimits } from '@/components/workbench/tenant-limits'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { MEMBER_LIMIT_ROLES, readOpsTenantLimits, readOpsTenantStorageUsed } from '@/server/ops-tenant-limits'
import { loadOpsTenantWallets } from '@/server/ops-tenant-wallets'
import { loadOpsLiveTenantDetailData } from '@/server/ops-workbench-loader'

export const dynamic = 'force-dynamic'

function maskTenantDisplayId(rawId: string): string {
  const trimmed = rawId.trim()
  if (!trimmed) return 'TNT-000000'
  return containsRawUuid(trimmed) ? toShortEntityRef(trimmed.toLowerCase(), 'TNT') : trimmed
}

export async function generateMetadata({ params }: { params: Promise<{ tenantId: string }> }): Promise<Metadata> {
  const [{ tenantId }, locale] = await Promise.all([params, getLocale()])
  const copy = locale === 'en' ? en : zhCN
  const safeLabel = maskTenantDisplayId(decodeURIComponent(tenantId))
  return { title: `${copy.workbench.tenantDetail.pageTitle} · ${safeLabel}` }
}

/** 平台运营台 O05/O27 租户 360 详情页：展示五维概览、JIT 30 分钟受控临时只读状态机与合规二次确认操作 */
export default async function OpsTenantDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantId: string }>
  searchParams?: Promise<{ jit?: string | string[] }>
}) {
  const [{ tenantId }, locale, t, query] = await Promise.all([
    params,
    getLocale(),
    getTranslations(),
    searchParams ?? Promise.resolve<{ jit?: string | string[] }>({}),
  ])
  const copy = locale === 'en' ? en : zhCN
  const decodedTenantId = decodeURIComponent(tenantId)
  const initialJitState = parseJitState(query.jit)
  const liveDetail = await loadOpsLiveTenantDetailData(decodedTenantId)
  const staffStatusLabel =
    liveDetail.connected && liveDetail.staff ? `${liveDetail.staff.email ?? liveDetail.staff.displayName} · ${liveDetail.staff.staffRole}` : undefined

  // With a database, a tenant that cannot be loaded must not show the offline preview controls
  const unavailable = !liveDetail.connected && hasConfiguredOpsDatabase()
  const resolvedUuid = liveDetail.connected && liveDetail.detail ? liveDetail.detail.tenant.tenantId.toLowerCase() : undefined
  const wallet =
    liveDetail.connected && liveDetail.staff && resolvedUuid
      ? await (await getOpsDb()).asPlatform({ staffId: liveDetail.staff.staffId, tenantId: resolvedUuid, reason: '运营台读取租户钱包余额' }, async (tx) =>
          (await loadOpsTenantWallets(tx, [resolvedUuid])).get(resolvedUuid),
        )
      : undefined

  const limits =
    liveDetail.connected && liveDetail.staff && resolvedUuid ? await readOpsTenantLimits(await getOpsDb(), liveDetail.staff.staffId, resolvedUuid) : null

  const storageUsed =
    limits && liveDetail.staff && resolvedUuid ? await readOpsTenantStorageUsed(await getOpsDb(), liveDetail.staff.staffId, resolvedUuid) : null

  const safeDisplayId = maskTenantDisplayId(resolvedUuid ?? decodedTenantId)

  return (
    <OpsShell
      current="/tenants"
      locale={locale}
      title={`${copy.workbench.tenantDetail.pageTitle} · ${safeDisplayId}`}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {unavailable ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-sm text-danger">
          {locale === 'en' ? 'This tenant could not be loaded. Check the address or sign in again.' : '无法加载该租户。请核对地址或重新登录。'}{' '}
          <a href={`/tenant-directory?q=${encodeURIComponent(decodedTenantId)}`} className="inline-flex min-h-11 items-center underline">
            {locale === 'en' ? 'Search all tenants for it' : '在全部租户里检索'}
          </a>{' '}
          <a href="/tenants" className="inline-flex min-h-11 items-center underline">
            {copy.workbench.tenantDetail.backToTenants}
          </a>
        </p>
      ) : (
        <>
          <TenantDetailWorkbench tenantId={safeDisplayId} locale={locale} initialJitState={initialJitState} liveDetail={liveDetail} wallet={wallet} />
          {limits && resolvedUuid ? (
            <TenantLimits
              tenantId={resolvedUuid}
              locale={locale}
              limits={limits}
              {...(storageUsed === null ? {} : { storageUsedBytes: storageUsed })}
              changes={(liveDetail.detail?.pendingActions ?? []).flatMap((action) =>
                action.limitChange ? [{ ...action.limitChange, id: action.id, at: formatMalaysiaAuditDateTime(Date.parse(action.requestedAt)) }] : [],
              )}
              canChange={(MEMBER_LIMIT_ROLES as readonly string[]).includes(liveDetail.staff?.staffRole ?? '')}
            />
          ) : null}
        </>
      )}
    </OpsShell>
  )
}
