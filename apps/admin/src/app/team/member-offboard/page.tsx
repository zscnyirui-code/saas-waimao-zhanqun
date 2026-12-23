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
import { buildOffboardScopeKey, normalizeMemberStatus, normalizeOffboardRole, type OffboardWorkspaceSnapshotInput } from './member-offboard-model'
import { MemberOffboardWorkbench } from './member-offboard-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function MemberOffboardPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = buildOffboardScopeKey(session.tenantId, session.userId, locale)

  let initialSnapshot: OffboardWorkspaceSnapshotInput | undefined
  if (!unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      const db = await getDb()
      initialSnapshot = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const memberRows = await tx.query<{
          user_id: string
          display_name: string | null
          email: string
          role: string
          status: string
          suspended_at: string | null
        }>(
          `SELECT m.user_id, u.display_name, u.email, m.role, m.status, m.suspended_at::text AS suspended_at
           FROM membership m
           JOIN user_account u ON u.id = m.user_id
           WHERE m.tenant_id = $1
           ORDER BY m.created_at ASC`,
          [session.tenantId],
        )

        const currentRow = memberRows.rows.find((row) => row.user_id === session.userId && row.status === 'ACTIVE')
        const actorRole = normalizeOffboardRole(currentRow?.role ?? 'VIEWER')

        return {
          actorRole,
          actorMemberId: session.userId,
          workspaceId: session.tenantId,
          members: memberRows.rows.map((row) => ({
            id: row.user_id,
            displayName: row.display_name ?? row.email,
            email: row.email,
            role: normalizeOffboardRole(row.role),
            status: normalizeMemberStatus(row.status),
            version: 1,
            workspaceId: session.tenantId,
            isCurrentUser: row.user_id === session.userId,
            offboardedAtIso: row.suspended_at,
          })),
        } satisfies OffboardWorkspaceSnapshotInput
      })
    } catch {
      initialSnapshot = undefined
    }
  }

  return await AppShell({
    current: '/settings',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings" className="min-h-11">
                {copy.nav.backToSettings}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/team/roles-invite" className="min-h-11">
                {copy.nav.openRolesInvite}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings/ownership" className="min-h-11">
                {copy.nav.openOwnership}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <MemberOffboardWorkbench key={scopeKey} locale={locale} initialSnapshot={initialSnapshot} />}
      </div>
    ),
  })
}
