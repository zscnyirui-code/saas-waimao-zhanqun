import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { mayImportContacts } from '@/server/member-may'
import { requireSession } from '@/server/session'
import { ContactImport } from './contact-import'
import en from './en.json'
import zhCN from './zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function ContactImportPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'contacts', '/customers', await mayImportContacts(session))
  if (blocked) return blocked
  const t = (await getLocale()) === 'en' ? en : zhCN
  return (
    <AppShell current="/customers/import" title={t.title}>
      <div className="mx-auto max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/customers">{t.back}</Link>
        </Button>
        <h1 className="text-xl font-bold text-ink">{t.title}</h1>
        {/* 新的服务端上下文不得继承文件、来源或上次的计数。 */}
        <ContactImport key={randomUUID()} t={t} />
      </div>
    </AppShell>
  )
}
