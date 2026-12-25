import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { AppShell } from '@/components/app-shell'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** Every wallet page is closed to editors, agencies included: say so instead of rendering the page */
export default async function WalletLayout({ children }: { children: ReactNode }) {
  const session = await requireSession()
  // The local demo workspace has no database row: its sample pages render as before
  if (!hasConfiguredDatabaseUrl() || !isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return children
  const db = await getDb()
  const editor = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query(`SELECT 1 FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE' AND role = 'EDITOR'`, [
      session.tenantId,
      session.userId,
    ])
    return res.rows.length > 0
  })
  if (!editor) return children
  const title = (await getTranslations('nav'))('wallet')
  return (
    <AppShell current="/wallet" title={title}>
      <h1 className="text-2xl font-semibold text-ink">{title}</h1>
      <p role="alert" data-wallet-no-access className="mt-3 text-sm text-ink-muted">
        {(await getLocale()) === 'en'
          ? 'Your role in this workspace cannot see the wallet. Ask the owner, an admin or finance.'
          : '你在这个工作区的角色不能查看钱包。请联系所有者、管理员或财务。'}
      </p>
    </AppShell>
  )
}
