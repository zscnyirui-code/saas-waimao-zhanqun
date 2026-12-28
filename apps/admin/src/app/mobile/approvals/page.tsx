import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import enCopy from '@/components/mobile/messages/approval-auth.en.json'
import zhCopy from '@/components/mobile/messages/approval-auth.zh-CN.json'
import { type ApprovalTabKey, MobileApprovalWorkbench } from '@/components/mobile/mobile-approval-workbench'
import { requireMobileSession } from '@/components/mobile/mobile-auth-guard'
import { memberMay } from '@/server/member-may'

export const dynamic = 'force-dynamic'

function parseTab(raw?: string | string[]): ApprovalTabKey | null {
  const val = Array.isArray(raw) ? raw[0] : raw
  if (val === 'all' || val === 'quotes' || val === 'facts' || val === 'site') return val
  return null
}

/** 商户移动端待办审批流、站点状态快捷动作与登录过期闭环页 */
export default async function MobileApprovalsPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const params = await searchParams
  const tab = parseTab(params.tab)
  const returnPath = tab && tab !== 'all' ? `/mobile/approvals?tab=${tab}` : '/mobile/approvals'
  const session = await requireMobileSession(returnPath)
  const [quotes, sendQuote, facts, site] = await Promise.all([
    memberMay(session, 'quote.create', 'read'),
    memberMay(session, 'quote.send'),
    memberMay(session, 'fact.manage', 'read'),
    memberMay(session, 'page.edit', 'read'),
  ])

  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy

  return (
    <AppShell current="/mobile/approvals" title={copy.pageTitle}>
      <MobileApprovalWorkbench
        askDraftNotices
        locale={locale}
        currentPath={returnPath}
        initialTab={tab ?? 'all'}
        autoLoad
        persistAutomation
        may={{ quotes, sendQuote, facts, site }}
      />
    </AppShell>
  )
}
