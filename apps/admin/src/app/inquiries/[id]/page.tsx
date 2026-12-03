// /inquiries/[id] 询盘详情（Figma M03；桌面直达时也用它）。不存在或看不到一律 404，不区分原因。
import { ChevronLeft } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Card } from '@/components/ui/field'
import { getInquiry, listAssignableMembers } from '@/server/inquiries'
import { UUID_RE } from '@/server/member'
import { requireSession } from '@/server/session'
import { ActionsPanel } from '../actions-panel'
import { load } from '@/server/page-load'
import { BuyerCard, InquiryBody, Timeline } from '../view'

export const dynamic = 'force-dynamic'

export default async function InquiryDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) notFound()
  const session = await requireSession()
  const t = await getTranslations('inquiries')
  const uiLocale = await getLocale()
  const res = await load(async (db) => {
    const [detail, members] = await Promise.all([getInquiry(db, session, id, uiLocale), listAssignableMembers(db, session)])
    return { detail, members }
  })
  if (res.ok && !res.data.detail) notFound()
  const title = res.ok && res.data.detail ? (res.data.detail.buyerName ?? t('unknownBuyer')) : t('title')

  return (
    <AppShell current="/inquiries" title={title}>
      <Link
        href="/inquiries"
        className="ui-interactive inline-flex min-h-9 items-center gap-1 rounded-[var(--radius-control)] text-sm text-ink-muted hover:text-ink"
      >
        <ChevronLeft aria-hidden="true" size={16} />
        {t('back')}
      </Link>
      {!res.ok || !res.data.detail ? (
        <Card className="mt-3 p-5 text-sm">{!res.ok && res.reason === 'no_member' ? t('noMember') : t('dbDown')}</Card>
      ) : (
        <div className="mt-2 grid gap-4 lg:grid-cols-[minmax(0,1fr)_19rem]">
          <div className="grid content-start gap-4">
            <Card aria-labelledby="detail-title" className="p-4 md:p-5">
              <h1 id="detail-title" className="mb-3 text-lg font-semibold md:text-xl">
                {[res.data.detail.buyerName ?? t('unknownBuyer'), res.data.detail.buyerCompany].filter(Boolean).join(' · ')}
              </h1>
              <InquiryBody inquiry={res.data.detail} uiLocale={uiLocale} />
              <div className="mt-5 border-t border-line pt-5">
                {res.data.detail.allowedNextStatuses.length === 0 ? (
                  <p className="text-sm text-ink-muted">{t('readOnly')}</p>
                ) : (
                  <ActionsPanel
                    id={res.data.detail.id}
                    status={res.data.detail.status}
                    allowed={res.data.detail.allowedNextStatuses}
                    assigneeId={res.data.detail.assigneeId}
                    members={res.data.members}
                    tags={res.data.detail.tags}
                  />
                )}
              </div>
            </Card>
          </div>
          <div className="grid content-start gap-4">
            <BuyerCard inquiry={res.data.detail} assigneeName={res.data.members.find((m) => m.userId === res.data.detail?.assigneeId)?.displayName ?? null} />
            <Timeline inquiry={res.data.detail} names={new Map(res.data.members.map((m) => [m.userId, m.displayName]))} />
          </div>
        </div>
      )}
    </AppShell>
  )
}
