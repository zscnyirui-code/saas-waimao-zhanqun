import type { Metadata } from 'next'
import { getLocale } from 'next-intl/server'
import { certificateServiceConnected } from '@/app/api/site/domains/public-domain'
import { AppShell } from '@/components/app-shell'
import { WorkspaceCode } from '@/components/workspace-code'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { listOwnTicketSummaries } from '@/server/support-ticket-thread'
import type { HelpWorkbenchLocale } from './help-changelog-support-model'
import { HelpChangelogSupportWorkbench } from './help-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { TaskGuides } from './task-guides'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enMessages : zhMessages
  return { title: copy.pageTitle }
}

export default async function HelpCenterPage({ searchParams }: { searchParams?: Promise<{ topic?: string | string[] }> } = {}) {
  // only known topics: the address never writes its own text into the form
  const topic = (await searchParams)?.topic
  const session = await requireSession()
  const rawLocale = await getLocale()
  const uiLocale: HelpWorkbenchLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? enMessages : zhMessages
  const linkSubject = topic === 'member-limit' ? copy.memberLimitSubject : topic === 'storage-limit' ? copy.storageLimitSubject : null
  const scopeKey = session ? `${session.tenantId}:${session.userId}:${uiLocale}` : uiLocale
  // 只用于补标题：读不到时列表照常按进度字段显示
  const summaries = await getDb()
    .then((db) => listOwnTicketSummaries(db, session))
    .catch(() => ({}))

  return (
    <AppShell current="/help" title={copy.pageTitle}>
      <div className="space-y-6">
        <WorkspaceCode tenantId={session.tenantId} locale={uiLocale} />
        <TaskGuides locale={uiLocale} copy={copy.taskGuides} />
        <HelpChangelogSupportWorkbench
          key={scopeKey}
          locale={uiLocale}
          summaries={summaries}
          useBuiltinGuidesWhenEmpty={true}
          certificateService={certificateServiceConnected()}
          {...(linkSubject ? { initialTicketSubject: linkSubject } : {})}
        />
      </div>
    </AppShell>
  )
}
