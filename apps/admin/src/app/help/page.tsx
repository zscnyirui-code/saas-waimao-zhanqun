import type { Metadata } from 'next'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import type { HelpWorkbenchLocale } from './help-changelog-support-model'
import { HelpChangelogSupportWorkbench } from './help-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enMessages : zhMessages
  return { title: copy.pageTitle }
}

export default async function HelpCenterPage() {
  const session = await requireSession()
  const rawLocale = await getLocale()
  const uiLocale: HelpWorkbenchLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? enMessages : zhMessages
  const scopeKey = session ? `${session.tenantId}:${session.userId}:${uiLocale}` : uiLocale

  return (
    <AppShell current="/help" title={copy.pageTitle}>
      <HelpChangelogSupportWorkbench key={scopeKey} locale={uiLocale} />
    </AppShell>
  )
}
