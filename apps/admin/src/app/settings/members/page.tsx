import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { hasTwoFactor } from '@/server/members-audit-pg'
import { requireSession } from '@/server/session'
import { loadMembersDirectoryApiPayloadFromDb } from '@/server/team-members-pg'
import { buildDefaultMembersSnapshot, type MembersDirectorySnapshot, normalizeMembersDirectoryPayload } from './members-invite-model'
import { MembersWorkbench } from './members-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { SalesVisibilityPanel } from './sales-visibility-panel'

export const dynamic = 'force-dynamic'

export default async function SettingsMembersPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端透传原始 36 位会话/租户 UUID；未配置真库时保持待接入基线，已连库时直接预加载脱敏名录快照。
  const defaultSnapshot = buildDefaultMembersSnapshot({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })
  let initialSnapshot: MembersDirectorySnapshot = defaultSnapshot
  let stepUpRequired = false

  if (!unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      const db = await getDb()
      // unreadable: the server still asks for the code, and the dialog then shows the field
      stepUpRequired = await hasTwoFactor(db, session).catch(() => false)
      const payload = await loadMembersDirectoryApiPayloadFromDb(db, session)
      if (payload) {
        const normalized = normalizeMembersDirectoryPayload(payload)
        if (normalized.ok) {
          initialSnapshot = {
            workspaceRef: defaultSnapshot.workspaceRef,
            accountRef: defaultSnapshot.accountRef,
            backendConnected: true,
            permissionDenied: false,
            actorRole: normalized.actorRole,
            seatLimit: normalized.seatLimit,
            activeSeats: normalized.activeSeats,
            members: normalized.members,
            pendingInvites: normalized.pendingInvites,
            ...(normalized.serverAssignableRoles ? { serverAssignableRoles: normalized.serverAssignableRoles } : {}),
          }
        }
      }
    } catch {
      initialSnapshot = defaultSnapshot
    }
  }

  return (
    <AppShell current="/settings/members" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings">{copy.backToSettings}</Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <>
            <MembersWorkbench locale={locale} initialSnapshot={initialSnapshot} stepUpRequired={stepUpRequired} autoFetch />
            <SalesVisibilityPanel copy={copy.salesVisibility} />
          </>
        )}
      </div>
    </AppShell>
  )
}
