import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { listUntakenChineseNames } from '@/server/chinese-name-notice'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import { AdoptChineseNames } from './adopt-chinese-names'

export const dynamic = 'force-dynamic'

export default async function ChineseNamesPage() {
  const session = await requireSession()
  const gate = await roleGate(session, 'products', '/products')
  if (gate) return gate
  const locale = await getLocale()
  const rows = await listUntakenChineseNames(await getDb(), session)
  return (
    <AppShell current="/products" title={locale === 'en' ? 'Chinese product names' : '商品中文名称'}>
      <AdoptChineseNames locale={locale} rows={rows} canWrite={await memberMay(session, 'product.manage')} />
    </AppShell>
  )
}
