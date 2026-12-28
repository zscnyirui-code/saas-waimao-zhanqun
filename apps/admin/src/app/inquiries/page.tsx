import { randomUUID } from 'node:crypto'
import { isAppError } from '@platform/core'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { type InitialSalesInboxPayload, SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { parseDesktopViewState } from '@/components/desktop/sales-view-state'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { type FollowUpSnapshot, syncFollowUps } from '@/server/inquiry-follow-ups'
import { memberMay, memberRole } from '@/server/member-may'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'
import { requireSession } from '@/server/session'
import { readAssignedAction } from './assigned-action'
import en from './escalation/en.json'
import zhCN from './escalation/zh-CN.json'
import { FollowUpPanel } from './follow-up-panel'
import { readMessageAction } from './message-action'
import { ReplyTemplates } from './reply-templates'
import { WhatsappClicks } from './whatsapp-clicks'

export const dynamic = 'force-dynamic'

/** 询盘页面：移动端由 MobileInquiriesLive（升级自 MobileCollectionView M02 三态壳）接通真实列表与 M03 详情，桌面端呈现 D02/D33 三栏收件箱工作台（Figma 2:2 · 6:113 / 46:4288） */
export default async function InquiriesPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string | string[]; status?: string | string[]; unanswered?: string | string[]; newMessages?: string | string[] }>
}) {
  const session = await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.inquiries')
  const desktopState = parseDesktopViewState(params.state)
  const rawStatus = Array.isArray(params.status) ? params.status[0] : params.status
  // the one narrowing an address may ask for: home links to each
  const unanswered =
    rawStatus?.trim().toLowerCase() === 'new-messages' || params.newMessages === '1'
      ? ('new-messages' as const)
      : rawStatus?.trim().toLowerCase() === 'unreplied' || params.unanswered === '1'
  // undefined: nothing to show (no database, or a role that cannot reply)
  let followUps: FollowUpSnapshot | null | undefined
  let initialInbox: InitialSalesInboxPayload | null = null
  const hasWorkspaceData = hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)
  if (hasWorkspaceData) {
    const denied = await roleGate(session, 'inquiries', '/inquiries')
    if (denied) return denied
    try {
      followUps = await syncFollowUps(await getDb(), session)
    } catch (error) {
      followUps = isAppError(error) && error.code === 'forbidden' ? undefined : null
    }

    // The same loader as the inbox API, so the first render carries every field that "Load inbox" would.
    if (desktopState === 'empty') {
      try {
        initialInbox = unanswered
          ? await listMerchantInboxInquiries(await getDb(), session, undefined, undefined, 1, unanswered)
          : await listMerchantInboxInquiries(await getDb(), session)
      } catch {
        initialInbox = null
      }
    }
  }
  const canReply = !hasWorkspaceData || (await memberMay(session, 'inquiry.reply'))
  const canExport = !hasWorkspaceData || (await memberMay(session, 'inquiry.export'))
  const role = hasWorkspaceData ? await memberRole(session) : null
  const mayAssign = role === null || role === 'OWNER' || role === 'ADMIN'
  const escalationLabel = (locale === 'en' ? en : zhCN).title

  return (
    <AppShell current="/inquiries" title={title}>
      {followUps === undefined ? null : <FollowUpPanel locale={locale} data={followUps} />}
      <div className="md:hidden">
        <MobileInquiriesLive
          locale={locale}
          initialState={parseMobileViewState(params.state)}
          canReply={canReply}
          canExport={canExport}
          loadOnPhone={hasWorkspaceData && params.state === undefined}
          initialUnanswered={unanswered}
        />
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
          initialState={desktopState}
          escalationHref="/inquiries/escalation"
          escalationLabel={escalationLabel}
          canReply={canReply}
          canCreateQuote={!hasWorkspaceData || (await memberMay(session, 'quote.create'))}
          canExport={canExport}
          mayAssign={mayAssign}
          claimFirst={role === 'SALES'}
          liveEnabled={true}
          initialInbox={initialInbox}
          initialUnanswered={unanswered}
          autoLoad={hasWorkspaceData && desktopState === 'empty'}
        />
      </div>

      <ReplyTemplates key={randomUUID()} />
      <WhatsappClicks key={randomUUID()} locale={locale} />
    </AppShell>
  )
}
