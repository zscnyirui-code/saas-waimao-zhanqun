import { randomUUID } from 'node:crypto'
import { headers } from 'next/headers'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { InquiryCollaboration } from '@/components/inquiry-collaboration/panel'
import en from '@/components/mobile/mobile-inquiries-messages.en.json'
import zhCN from '@/components/mobile/mobile-inquiries-messages.zh-CN.json'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isPrefetch, markInquiryNoticeRead } from '@/server/inquiry-notice-read'
import { memberMay, memberRole } from '@/server/member-may'
import { readQuoteFromInquiryHref } from '@/server/quote-from-inquiry'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

async function requestHeaders(): Promise<Headers | null> {
  try {
    return await headers()
  } catch {
    return null
  }
}

export default async function InquiryDetailPage({ params }: { params: Promise<{ inquiryId: string }> }) {
  const session = await requireSession()
  const [locale, { inquiryId }] = await Promise.all([getLocale(), params])
  const title = (locale === 'en' ? en : zhCN).detail.pageTitle

  // Without the request headers a prefetch cannot be told apart, so nothing is marked
  const requested = await requestHeaders()
  if (requested && isValidUuid(inquiryId) && !isPrefetch(requested)) await markInquiryNoticeRead(await getDb(), session, inquiryId)

  // A missing or forbidden inquiry has no link; the detail below says why
  const quoteHref = isValidUuid(inquiryId) ? await readQuoteFromInquiryHref(await getDb(), session, inquiryId).catch(() => null) : null

  // only an owner or admin assigns to a colleague; an unreadable role changes nothing, the server still refuses
  const role = await memberRole(session)
  const mayAssign = role === null || role === 'OWNER' || role === 'ADMIN'

  return (
    <AppShell current="/inquiries" title={title}>
      {quoteHref ? (
        <div className="mx-auto mb-3 flex max-w-2xl justify-end">
          <Link
            href={quoteHref}
            data-inquiry-create-quote=""
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand"
          >
            {locale === 'en' ? 'Create quote' : '创建报价'}
          </Link>
        </div>
      ) : null}
      <MobileInquiryDetail key={randomUUID()} inquiryId={inquiryId} locale={locale} canReply={await memberMay(session, 'inquiry.reply')}
        mayAssign={mayAssign}
      />
      <InquiryCollaboration key={inquiryId} inquiryId={inquiryId} locale={locale} />
    </AppShell>
  )
}
