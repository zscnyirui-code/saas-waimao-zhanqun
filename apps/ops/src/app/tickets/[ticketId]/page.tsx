import { isAppError } from '@platform/core'
import type { Metadata } from 'next'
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

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ ticketId: string }> }): Promise<Metadata> {
  const [{ ticketId }, locale] = await Promise.all([params, getLocale()])
  const copy = locale === 'en' ? en : zhCN
  return { title: `${copy.workbench.ticketDetail.pageTitle} · ${decodeURIComponent(ticketId)}` }
}

/** 已登录且连库时读真实工单；读不到就如实报错，不回退到示意内容 */
async function loadTicket(ticketId: string, tenantId: string | undefined) {
  if (!hasConfiguredOpsDatabase()) return null
  const session = await currentOpsCookieSession().catch(() => null)
  if (!session) return null
  try {
    const ticket = await readOpsTicketFromDb(await getOpsDb(), { staffId: session.staffId, email: session.email, ticketId, tenantIds: session.qaTenantIds })
    if (tenantId && tenantId !== ticket.tenantId) return { canWrite: false, error: 'not_found' as const }
    const role = session.staffRole
    return { canWrite: !session.qaTenantIds && role !== undefined && OPS_TICKET_WRITE_ROLES.includes(role), ticket }
  } catch (error) {
    return { canWrite: false, error: isAppError(error) && error.code === 'not_found' ? ('not_found' as const) : ('load_failed' as const) }
  }
}

/** 平台运营台 O43 商户支持工单详情页：覆盖待领取 / 处理中 / 已答复 / 邮件通知失败保底降级态与二次确认弹窗 */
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
      title={`${copy.workbench.ticketDetail.pageTitle} · ${decodedTicketId}`}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      {live ? (
        <TicketLive locale={locale} {...live} />
      ) : (
        <TicketDetailWorkbench ticketId={decodedTicketId} locale={locale} tenantId={rawTenantId} initialStatus={initialStatus} />
      )}
    </OpsShell>
  )
}
