import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import { parseTicketStatus } from '@/components/workbench/detail-state'
import { TicketDetailWorkbench } from '@/components/workbench/ticket-detail'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ ticketId: string }> }): Promise<Metadata> {
  const [{ ticketId }, locale] = await Promise.all([params, getLocale()])
  const copy = locale === 'en' ? en : zhCN
  return { title: `${copy.workbench.ticketDetail.pageTitle} · ${decodeURIComponent(ticketId)}` }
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

  return (
    <OpsShell
      current="/"
      locale={locale}
      title={`${copy.workbench.ticketDetail.pageTitle} · ${decodedTicketId}`}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
    >
      <TicketDetailWorkbench ticketId={decodedTicketId} locale={locale} tenantId={rawTenantId} initialStatus={initialStatus} />
    </OpsShell>
  )
}
