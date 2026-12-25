import { randomUUID } from 'node:crypto'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { InquiryCollaboration } from '@/components/inquiry-collaboration/panel'
import en from '@/components/mobile/mobile-inquiries-messages.en.json'
import zhCN from '@/components/mobile/mobile-inquiries-messages.zh-CN.json'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function InquiryDetailPage({ params }: { params: Promise<{ inquiryId: string }> }) {
  await requireSession()
  const [locale, { inquiryId }] = await Promise.all([getLocale(), params])
  const title = (locale === 'en' ? en : zhCN).detail.pageTitle

  return (
    <AppShell current="/inquiries" title={title}>
      <MobileInquiryDetail key={randomUUID()} inquiryId={inquiryId} locale={locale} />
      <InquiryCollaboration key={inquiryId} inquiryId={inquiryId} locale={locale} />
    </AppShell>
  )
}
