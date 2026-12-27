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
import { memberMay } from '@/server/member-may'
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
export default async function InquiriesPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams])
  const title = t('nav.inquiries')
  const desktopState = parseDesktopViewState(params.state)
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

    const db = await getDb()
    if (desktopState === 'empty') {
      try {
        initialInbox = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
          const permRes = await tx.query<{ can_view: boolean; can_reply: boolean }>(
            `SELECT app_member_can(app_tenant_id(), 'inquiry.view', 'read') AS can_view,
                    app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS can_reply`,
          )
          const perm = permRes.rows[0]
          if (!perm?.can_view) return null
          const piiRedacted = !perm.can_reply
          const ownClause = `NOT EXISTS (
            SELECT 1 FROM membership vm
            JOIN tenant vt ON vt.id = vm.tenant_id
            WHERE vm.tenant_id = i.tenant_id
              AND vm.user_id = app_user_id()
              AND vm.role = 'SALES'
              AND vt.sales_sees_own_inquiries_only
              AND i.assignee_id IS DISTINCT FROM vm.user_id
          )`
          const countsRes = await tx.query<{
            total: number
            NEW: number
            QUOTED: number
            NEGOTIATING: number
            WON: number
            SPAM: number
          }>(
            `SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE i.status = 'NEW')::int AS "NEW",
                    count(*) FILTER (WHERE i.status = 'QUOTED')::int AS "QUOTED",
                    count(*) FILTER (WHERE i.status = 'NEGOTIATING')::int AS "NEGOTIATING",
                    count(*) FILTER (WHERE i.status = 'WON')::int AS "WON",
                    count(*) FILTER (WHERE i.status = 'SPAM')::int AS "SPAM"
               FROM inquiry i
              WHERE i.tenant_id = app_tenant_id() AND ${ownClause}`,
          )
          const rowsRes = await tx.query<{
            id: string
            buyer_name: string | null
            buyer_company: string | null
            buyer_country: string | null
            buyer_email: string | null
            buyer_phone: string | null
            channel: string
            status: string
            assignee_id: string | null
            is_mine: boolean
            message_preview: string
            created_at: Date | string
          }>(
            `SELECT i.id::text AS id,
                    i.buyer_name,
                    i.buyer_company,
                    i.buyer_country,
                    CASE WHEN $1::boolean THEN NULL ELSE i.buyer_email END AS buyer_email,
                    CASE WHEN $1::boolean THEN NULL ELSE i.buyer_phone END AS buyer_phone,
                    i.channel,
                    i.status,
                    i.assignee_id::text AS assignee_id,
                    (i.assignee_id = app_user_id()) AS is_mine,
                    left(coalesce(i.message, ''), 200) AS message_preview,
                    i.created_at
               FROM inquiry i
              WHERE i.tenant_id = app_tenant_id() AND ${ownClause}
              ORDER BY i.created_at DESC, i.id DESC
              LIMIT 50`,
            [piiRedacted],
          )
          const c = countsRes.rows[0] ?? { total: 0, NEW: 0, QUOTED: 0, NEGOTIATING: 0, WON: 0, SPAM: 0 }
          return {
            total: Number(c.total ?? 0),
            matched: Number(c.total ?? 0),
            statusCounts: {
              NEW: Number(c.NEW ?? 0),
              QUOTED: Number(c.QUOTED ?? 0),
              NEGOTIATING: Number(c.NEGOTIATING ?? 0),
              WON: Number(c.WON ?? 0),
              SPAM: Number(c.SPAM ?? 0),
            },
            items: rowsRes.rows.map((r) => ({
              id: r.id,
              buyerName: r.buyer_name,
              buyerCompany: r.buyer_company,
              buyerCountry: r.buyer_country,
              buyerEmail: piiRedacted ? null : r.buyer_email,
              buyerPhone: piiRedacted ? null : r.buyer_phone,
              channel: r.channel,
              status: r.status,
              assigneeId: r.assignee_id,
              isMine: Boolean(r.is_mine),
              messagePreview: r.message_preview ?? '',
              receivedAtIso: new Date(r.created_at).toISOString(),
              piiRedacted,
            })),
          }
        })
      } catch {
        initialInbox = null
      }
    }
  }
  const canReply = !hasWorkspaceData || (await memberMay(session, 'inquiry.reply'))
  const canExport = !hasWorkspaceData || (await memberMay(session, 'inquiry.export'))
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
          liveEnabled={true}
          initialInbox={initialInbox}
          autoLoad={hasWorkspaceData && desktopState === 'empty'}
        />
      </div>

      <ReplyTemplates key={randomUUID()} />
      <WhatsappClicks key={randomUUID()} locale={locale} />
    </AppShell>
  )
}
