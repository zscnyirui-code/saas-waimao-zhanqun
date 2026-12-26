import { randomUUID } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { HelpDrawer } from '@/components/ui/help-drawer'
import { getDb } from '@/server/db'
import { memberRole } from '@/server/member-may'
import { requireSession } from '@/server/session'
import { listOwnTicketSummaries } from '@/server/support-ticket-thread'
import enCopy from './messages/tickets.en.json'
import zhCopy from './messages/tickets.zh-CN.json'
import { TicketsTracker } from './tickets-tracker'

export const dynamic = 'force-dynamic'

export default async function SupportTicketsPage() {
  const session = await requireSession()
  const rawLocale = await getLocale()
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enCopy : zhCopy
  // 只用于补标题：读不到时列表照常按进度字段显示
  const summaries = await getDb()
    .then((db) => listOwnTicketSummaries(db, session))
    .catch(() => ({}))

  return await AppShell({
    current: '/settings/tickets',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <HelpDrawer currentPath="/settings/tickets" locale={locale} />
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings">{copy.backToSettings}</Link>
            </Button>
          </div>
        </header>

        {/* 服务端每次渲染分配新 key，防止会话切换后残留上一位成员的客户端状态 */}
        <TicketsTracker key={randomUUID()} locale={locale} summaries={summaries} canSubmit={(await memberRole(session)) !== 'VIEWER'} />
      </div>
    ),
  })
}
