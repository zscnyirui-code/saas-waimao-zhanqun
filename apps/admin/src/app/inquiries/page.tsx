import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { parseDesktopViewState } from '@/components/desktop/sales-view-state'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import { readAssignedAction } from './assigned-action'
import en from './escalation/en.json'
import zhCN from './escalation/zh-CN.json'
import { readMessageAction } from './message-action'
import { ReplyTemplates } from './reply-templates'

export const dynamic = 'force-dynamic'

/** 询盘页面：移动端保留 M02 三态列表（Figma 2:3），桌面端呈现 D02/D33 三栏收件箱工作台（Figma 2:2 · 6:113 / 46:4288） */
export default async function InquiriesPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.inquiries')
  const escalationLabel = (locale === 'en' ? en : zhCN).title

  return (
    <AppShell current="/inquiries" title={title}>
      <div className="md:hidden">
        <MobileCollectionView kind="inquiries" locale={locale} initialState={parseMobileViewState(params.state)} />
        <div className="mx-auto mt-4 max-w-2xl">
          <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
            <Link href="/inquiries/escalation">{escalationLabel}</Link>
          </Button>
        </div>
      </div>

      <div className="hidden md:block">
        <SalesInquiriesDesktop
          key={randomUUID()}
          readAssignedAction={readAssignedAction}
          readMessageAction={readMessageAction}
          locale={locale}
          initialState={parseDesktopViewState(params.state)}
          escalationHref="/inquiries/escalation"
          escalationLabel={escalationLabel}
          liveEnabled={true}
        />
      </div>

      <ReplyTemplates key={randomUUID()} />
    </AppShell>
  )
}
