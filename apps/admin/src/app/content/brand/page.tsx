import type { Metadata } from 'next'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import { BrandProfileWorkbench } from './brand-profile-workbench'
import { type LoadedBrandPageContext, loadBrandPageContext } from './brand-server-context'
import en from './messages/brand.en.json'
import zhCN from './messages/brand.zh-CN.json'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN
  return { title: copy.title }
}

export default async function BrandProfileVisibilityPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'facts', '/content')
  if (blocked) return blocked
  const locale = await getLocale()
  const uiLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN

  let context: LoadedBrandPageContext = {}
  if (isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      context = await loadBrandPageContext(await getDb(), session, uiLocale)
    } catch {
      context = {}
    }
  }

  return (
    <AppShell current="/content" title={copy.title}>
      <BrandProfileWorkbench
        locale={uiLocale}
        initialDraft={context.initialDraft}
        initialVisibility={context.initialVisibility}
        publishedSnapshot={context.publishedSnapshot}
        hasStoredBrand={context.hasStoredBrand}
        canWrite={await memberMay(session, 'fact.manage')}
      />
    </AppShell>
  )
}
