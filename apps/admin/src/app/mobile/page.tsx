import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import enCopy from '@/components/mobile/messages/approval-auth.en.json'
import zhCopy from '@/components/mobile/messages/approval-auth.zh-CN.json'
import { MobileApprovalWorkbench } from '@/components/mobile/mobile-approval-workbench'
import { requireMobileSession } from '@/components/mobile/mobile-auth-guard'
import { memberMay } from '@/server/member-may'

export const dynamic = 'force-dynamic'

/** 商户移动工作台根入口（/mobile）：直达待审报价、发布事实与站点快捷动作 */
export default async function MobileHubPage() {
  const session = await requireMobileSession('/mobile')
  // the server refuses anyway; this keeps sections and actions a role cannot use off the page
  const [quotes, sendQuote, facts, site] = await Promise.all([
    memberMay(session, 'quote.create', 'read'),
    memberMay(session, 'quote.send'),
    memberMay(session, 'fact.manage', 'read'),
    memberMay(session, 'page.edit', 'read'),
  ])
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy

  return (
    <AppShell current="/mobile" title={copy.pageTitle}>
      <MobileApprovalWorkbench
        locale={locale}
        currentPath="/mobile"
        initialTab="all"
        autoLoad
        persistAutomation
        askDraftNotices
        may={{ quotes, sendQuote, facts, site }}
      />
    </AppShell>
  )
}
