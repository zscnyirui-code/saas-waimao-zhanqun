import type { Metadata } from 'next'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { requireSession } from '@/server/session'
import type { CompanyWorkbenchLocale } from './company-story-tradeterms-model'
import { CompanyStoryTradeTermsWorkbench } from './company-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enMessages : zhMessages
  return { title: copy.pageTitle }
}

export default async function ContentCompanyStoryTradeTermsPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'facts', '/content')
  if (blocked) return blocked
  const rawLocale = await getLocale()
  const uiLocale: CompanyWorkbenchLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? enMessages : zhMessages
  const scopeKey = session ? `${session.tenantId}:${session.userId}:${uiLocale}` : uiLocale

  return (
    <AppShell current="/content" title={copy.pageTitle}>
      <CompanyStoryTradeTermsWorkbench key={scopeKey} locale={uiLocale} />
    </AppShell>
  )
}
