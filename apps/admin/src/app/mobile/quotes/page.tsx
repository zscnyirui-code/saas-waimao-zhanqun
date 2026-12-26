import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { MobileQuotesView } from './mobile-quotes-view'

export const dynamic = 'force-dynamic'

/** 手机后台 M09「报价单移动审批与快捷样品收款单」（Figma 2:3 · 57:250） */
export default async function MobileQuotesPage({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, params] = await Promise.all([getLocale(), searchParams])
  const copy = locale === 'en' ? en : zhCN
  const hasExplicitStateOverride = params.state !== undefined
  const hasWorkspaceData = hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)
  const canCreate = !hasWorkspaceData || (await memberMay(session, 'quote.create'))
  const canApprove = !hasWorkspaceData || (await memberMay(session, 'quote.send'))

  return (
    <AppShell current="/quotes" title={copy.title}>
      <MobileQuotesView
        locale={locale}
        initialState={parseMobileViewState(params.state)}
        autoLoad={!hasExplicitStateOverride}
        canCreate={canCreate}
        canApprove={canApprove}
      />
    </AppShell>
  )
}
