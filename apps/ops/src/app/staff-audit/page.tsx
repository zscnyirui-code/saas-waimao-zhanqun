import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { hasConfiguredOpsDatabase } from '@/server/db'
import { queryStaffAuditLogs } from '@/server/staff-actions'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireStaffAuditOpsSession } from './ops-route-session'
import { createEmptyAuditFilterState, parseExplicitStaffAuditViewState, type StaffAuditCursorPage, toShortEntityRef } from './staff-audit-model'
import { StaffAuditWorkbench } from './staff-audit-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

function firstParam(raw?: string | string[]): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw
}

/** 平台运营台 /staff-audit 专页：承载运营写操作门禁审计多维检索、游标分页、马来西亚时区展示与带留痕的脱敏 CSV 导出工作台 */
export default async function OpsStaffAuditPage({
  searchParams,
}: {
  readonly searchParams?: Promise<{
    state?: string | string[]
    operatorQuery?: string | string[]
    tenantId?: string | string[]
    actionType?: string | string[]
    startTime?: string | string[]
    endTime?: string | string[]
    requestId?: string | string[]
    cursor?: string | string[]
  }>
}) {
  const session = await requireStaffAuditOpsSession('/staff-audit')
  const [locale, t, params] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ??
      Promise.resolve<{
        state?: string | string[]
        operatorQuery?: string | string[]
        tenantId?: string | string[]
        actionType?: string | string[]
        startTime?: string | string[]
        endTime?: string | string[]
        requestId?: string | string[]
        cursor?: string | string[]
      }>({}),
  ])

  const copy = locale === 'en' ? enCopy : zhCopy
  let explicitState = parseExplicitStaffAuditViewState(params.state)
  const initialFilters = createEmptyAuditFilterState({
    operatorQuery: firstParam(params.operatorQuery),
    tenantId: session.qaTenantIds
      ? session.qaTenantIds.includes(firstParam(params.tenantId)?.toLowerCase() ?? '')
        ? firstParam(params.tenantId)
        : session.qaTenantIds[0]
      : firstParam(params.tenantId),
    actionType: firstParam(params.actionType),
    startTime: firstParam(params.startTime),
    endTime: firstParam(params.endTime),
    requestId: firstParam(params.requestId),
  })

  let initialPage: StaffAuditCursorPage | undefined
  if (!explicitState && hasConfiguredOpsDatabase()) {
    try {
      initialPage = await queryStaffAuditLogs(undefined, {
        staffId: session.staffId,
        ...initialFilters,
        cursor: firstParam(params.cursor) ?? null,
        limit: 20,
      })
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      explicitState = code === 'forbidden' ? 'forbidden' : 'error'
    }
  }

  const staffStatusLabel = `${toShortEntityRef(session.staffId, 'STF')} · ${session.role}`

  return (
    <OpsShell
      current="/audit"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <StaffAuditWorkbench
        locale={locale}
        viewState={explicitState}
        currentStaffId={session.staffId}
        currentStaffRole={session.role}
        initialPage={initialPage}
        initialFilters={initialFilters}
        autoFetchOnMount={!explicitState}
      />
    </OpsShell>
  )
}
