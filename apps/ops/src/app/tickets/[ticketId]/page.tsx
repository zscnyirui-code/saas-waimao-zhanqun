import { isAppError } from '@platform/core'
import { ticketReference } from '@platform/core/ticket-reference'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { parseTicketStatus } from '@/components/workbench/detail-state'
import { TicketDetailWorkbench } from '@/components/workbench/ticket-detail'
import { TicketLive } from '@/components/workbench/ticket-live'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { OPS_TICKET_WRITE_ROLES, readOpsTicketFromDb } from '@/server/ops-ticket'
import { isValidOpsUuid } from '../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

/** 页面标题用与总览队列一致的工单短号，不露出完整 UUID */
function ticketLabel(id: string): string {
  return isValidOpsUuid(id) ? ticketReference(id) : id
}

export async function generateMetadata({ params }: { params: Promise<{ ticketId: string }> }): Promise<Metadata> {
  const [{ ticketId }, locale] = await Promise.all([params, getLocale()])
  const copy = locale === 'en' ? en : zhCN
  return { title: `${copy.workbench.ticketDetail.pageTitle} · ${ticketLabel(decodeURIComponent(ticketId))}` }
}

/** 已登录且连库时读真实工单；连库但未登录时跳转登录页，绝不回退到示意内容 */
async function loadTicket(ticketId: string, tenantId: string | undefined) {
  if (!hasConfiguredOpsDatabase()) return null
  const session = await currentOpsCookieSession().catch(() => null)
  if (!session) {
    redirect(`/login?next=${encodeURIComponent(`/tickets/${encodeURIComponent(ticketId)}`)}`)
  }
  const staffStatusLabel = `${session.email} · ${session.role}`
  try {
    const ticket = await readOpsTicketFromDb(await getOpsDb(), { staffId: session.staffId, email: session.email, ticketId, tenantIds: session.qaTenantIds })
    if (tenantId && tenantId !== ticket.tenantId) return { staffStatusLabel, canWrite: false, error: 'not_found' as const }
    const role = session.staffRole
    return { staffStatusLabel, canWrite: !session.qaTenantIds && role !== undefined && OPS_TICKET_WRITE_ROLES.includes(role), ticket }
  } catch (error) {
    return { staffStatusLabel, canWrite: false, error: isAppError(error) && error.code === 'not_found' ? ('not_found' as const) : ('load_failed' as const) }
  }
}

/** 平台运营台 O43 商户支持工单详情页 */
export default async function OpsTicketDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ ticketId: string }>
  searchParams?: Promise<{ status?: string | string[]; tenantId?: string | string[] }>
}) {
  const [{ ticketId }, locale, t, query] = await Promise.all([
    params,
    getLocale(),
    getTranslations(),
    searchParams ?? Promise.resolve<{ status?: string | string[]; tenantId?: string | string[] }>({}),
  ])
  const copy = locale === 'en' ? en : zhCN
  const decodedTicketId = decodeURIComponent(ticketId)
  const initialStatus = parseTicketStatus(query.status)
  const rawTenantId = Array.isArray(query.tenantId) ? query.tenantId[0] : query.tenantId
  const live = await loadTicket(decodedTicketId, rawTenantId)

  return (
    <OpsShell
      current="/"
      locale={locale}
      title={`${copy.workbench.ticketDetail.pageTitle} · ${ticketLabel(decodedTicketId)}`}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={live?.staffStatusLabel}
    >
      {live ? (
        <TicketLive locale={locale} canWrite={live.canWrite} ticket={live.ticket} error={live.error} />
      ) : (
        <TicketDetailWorkbench ticketId={decodedTicketId} locale={locale} tenantId={rawTenantId} initialStatus={initialStatus} />
      )}
    </OpsShell>
  )
}
