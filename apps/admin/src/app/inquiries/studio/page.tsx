import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { buildInquiryStudioScopeKey, type InquiryStudioSnapshotInput, normalizeInquiryActorRole } from './inquiry-studio-model'
import { InquiryStudioRoutedWorkbench } from './inquiry-studio-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function InquiryStudioPage() {
  const session = await requireSession()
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
          buyer_company: string | null
          buyer_country: string | null
          buyer_email: string | null
          buyer_phone: string | null
          channel: string
          status: string
          assignee_id: string | null
          message: string
          received_at: Date
        }>(
          `SELECT id,
                  buyer_name,
                  buyer_company,
                  buyer_country::text AS buyer_country,
                  buyer_email,
                  buyer_phone,
                  channel,
                  status,
                  assignee_id,
                  message,
                  received_at
             FROM inquiry
            WHERE tenant_id = app_tenant_id()
              AND is_test = false
              AND ($1::boolean = false OR assignee_id = app_user_id())
            ORDER BY received_at DESC, id DESC
            LIMIT 50`,
          [ownOnly],
        )

        return {
          actorRole,
          actorMemberId: session.userId,
          channelConfigured: Boolean(process.env.SMTP_HOST || process.env.RESEND_API_KEY),
          initialSelectedInquiryId: inqRes.rows[0]?.id ?? null,
          inquiries: inqRes.rows.map((row) => ({
            id: row.id,
            buyerName: row.buyer_name,
            buyerCompany: row.buyer_company,
            buyerCountry: row.buyer_country?.trim() ?? null,
            buyerEmail: piiRedacted ? null : row.buyer_email,
            buyerPhone: piiRedacted ? null : row.buyer_phone,
            channel: row.channel,
            status: row.status,
            isMine: row.assignee_id === session.userId,
            message: row.message,
            receivedAtIso: row.received_at.toISOString(),
            piiRedacted,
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
