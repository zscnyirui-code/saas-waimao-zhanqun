import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { isErasedBuyer } from '@/server/erased-inquiry'
import { SHOWN_STATUS_SQL } from '@/server/inquiry-actions'
import { requireSession } from '@/server/session'
import { buildInquiryStudioScopeKey, type InquiryStudioSnapshotInput, normalizeInquiryActorRole } from './inquiry-studio-model'
import { InquiryStudioRoutedWorkbench } from './inquiry-studio-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function InquiryStudioPage() {
  const session = await requireSession()
  // the same permission the inquiry API asks for
  const denied = await roleGate(session, 'inquiries', '/inquiries')
  if (denied) return denied
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = buildInquiryStudioScopeKey(session.tenantId, session.userId, locale)

  let initialSnapshot: InquiryStudioSnapshotInput | undefined
  if (!unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      const db = await getDb()
      initialSnapshot = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const memberRes = await tx.query<{ role: string; sales_own_only: boolean }>(
          `SELECT m.role, t.sales_sees_own_inquiries_only AS sales_own_only
             FROM membership m
             JOIN tenant t ON t.id = m.tenant_id
            WHERE m.tenant_id = app_tenant_id()
              AND m.user_id = app_user_id()
              AND m.status = 'ACTIVE'`,
        )
        const roleRow = memberRes.rows[0]
        const rawRole = roleRow?.role ?? 'VIEWER'
        const actorRole = normalizeInquiryActorRole(rawRole)
        const ownOnly = rawRole === 'SALES' && Boolean(roleRow?.sales_own_only)
        const piiRedacted = actorRole === 'viewer'

        const inqRes = await tx.query<{
          id: string
          buyer_name: string | null
          receipt_ref: string | null
          buyer_company: string | null
          buyer_country: string | null
          buyer_email: string | null
          buyer_phone: string | null
          shipping_address: string | null
          preferred_call_time: string | null
          channel: string
          status: string
          assignee_id: string | null
          assignee_name: string | null
          subject: string | null
          message: string
          received_at: Date
        }>(
          `SELECT id,
                  receipt_ref,
                  buyer_name,
                  buyer_company,
                  buyer_country::text AS buyer_country,
                  buyer_email,
                  buyer_phone,
                  shipping_address,
                  preferred_call_time,
                  channel,
                  ${SHOWN_STATUS_SQL} AS status,
                  assignee_id,
                  (SELECT u.display_name FROM user_account u WHERE u.id = inquiry.assignee_id) AS assignee_name,
                  subject,
                  message,
                  received_at
             FROM inquiry
            WHERE tenant_id = app_tenant_id()
              AND is_test = false
              AND app_member_can(app_tenant_id(), 'inquiry.view', 'read')
              AND ($1::boolean = false OR assignee_id = app_user_id())
            ORDER BY received_at DESC, id DESC
            LIMIT 50`,
          [ownOnly],
        )

        // The saved reply must come back after a reload. A failed send used its draft up: no id, so a retry saves a new one.
        const draftRes = await tx.query<{
          inquiry_id: string
          id: string
          status: string
          tone: string | null
          language: string
          subject: string | null
          body: string
          translation: string | null
          translation_locale: string | null
          pending_fields: { key: string; kind: 'PRICE' | 'LEAD_TIME' | 'CERTIFICATION' | 'OTHER'; label: string }[]
          sent_at: Date | null
          failure_reason: string | null
          failed: boolean
          provider: string | null
          outbound_status: string | null
        }>(
          `SELECT DISTINCT ON (d.inquiry_id) d.inquiry_id, d.id, d.status, d.tone, d.language, d.subject, d.body,
                  d.translation, d.translation_locale, d.pending_fields, d.sent_at, o.failure_reason, o.provider, o.status AS outbound_status,
                  coalesce(o.status IN ('FAILED', 'BOUNCED', 'COMPLAINED', 'SUPPRESSED'), false) AS failed
             FROM reply_draft d
             LEFT JOIN outbound_message o ON o.tenant_id = d.tenant_id AND o.reply_draft_id = d.id
            WHERE d.tenant_id = app_tenant_id() AND d.inquiry_id = ANY($1::uuid[]) AND d.status <> 'DISCARDED'
            ORDER BY d.inquiry_id, d.updated_at DESC, (d.status = 'DRAFT') DESC`,
          // Read-only members cannot draft, and reply text can carry the buyer's contact details: none for them.
          [piiRedacted ? [] : inqRes.rows.map((row) => row.id)],
        )
        const drafts = new Map(
          draftRes.rows.map((d) => [
            d.inquiry_id,
            {
              id: d.failed ? '' : d.id,
              status: d.failed ? 'FAILED' : d.status,
              tone: d.tone,
              language: d.language,
              subject: d.subject,
              body: d.body,
              translation: d.translation,
              translationLocale: d.translation_locale,
              pendingFields: d.pending_fields,
              sentAtIso: d.sent_at?.toISOString() ?? null,
              // handed to a provider: that stays true after a reload, whatever the key is now
              ...(d.provider && d.outbound_status !== 'QUEUED' ? { deliveryEnvironment: 'LIVE', channelConfigured: true } : {}),
              failureReason: d.failure_reason,
            },
          ]),
        )

        return {
          actorRole,
          actorMemberId: session.userId,
          channelConfigured: Boolean(process.env.RESEND_API_KEY),
          initialSelectedInquiryId: inqRes.rows[0]?.id ?? null,
          inquiries: inqRes.rows.map((row) => ({
            id: row.id,
            reference: row.receipt_ref,
            buyerName: row.buyer_name,
            buyerCompany: row.buyer_company,
            buyerCountry: row.buyer_country?.trim() ?? null,
            buyerEmail: piiRedacted ? null : row.buyer_email,
            buyerPhone: piiRedacted ? null : row.buyer_phone,
            shippingAddress: piiRedacted ? null : row.shipping_address,
            ...(row.shipping_address ? { hasShippingAddress: true } : {}),
            preferredCallTime: row.preferred_call_time,
            channel: row.channel,
            status: row.status,
            isMine: row.assignee_id === session.userId,
            assigneeDisplay: row.assignee_id && row.assignee_id !== session.userId ? (row.assignee_name ?? copy.list.otherAssigneeBadge) : null,
            subject: piiRedacted ? null : row.subject,
            message: row.message,
            receivedAtIso: row.received_at.toISOString(),
            piiRedacted,
            ...(isErasedBuyer(row) ? { buyerErased: true } : {}),
            draft: drafts.get(row.id) ?? null,
          })),
        } satisfies InquiryStudioSnapshotInput
      })
    } catch {
      initialSnapshot = undefined
    }
  }

  return await AppShell({
    current: '/inquiries',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-7xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/inquiries" className="min-h-11">
                {copy.nav.backToInbox}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/inquiries/escalation" className="min-h-11">
                {copy.nav.openEscalation}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/inquiries/templates" className="min-h-11">
                {copy.nav.openTemplates}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.openQuotes}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <InquiryStudioRoutedWorkbench key={scopeKey} locale={locale} initialSnapshot={initialSnapshot} />
        )}
      </div>
    ),
  })
}
