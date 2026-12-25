// D3-07: the merchant's reply templates. Owners and admins manage them; sales read them and insert them in the reply studio.
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import en from './manage.en.json'
import zhCN from './manage.zh-CN.json'
import { type StoredTemplate, TemplateManager } from './template-manager'

export const dynamic = 'force-dynamic'

export default async function ReplyTemplatesPage() {
  const session = await requireSession()
  const t = (await getLocale()) === 'en' ? en : zhCN
  let state: { readonly canManage: boolean; readonly items: readonly StoredTemplate[] } | 'forbidden' | 'failed'
  try {
    const db = await getDb()
    state = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const access = await tx.query<{ role: string; may_reply: boolean }>(
        `SELECT m.role, app_member_can(m.tenant_id, 'inquiry.reply', 'write') AS may_reply
           FROM membership m WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE'`,
      )
      const member = access.rows[0]
      if (!member?.may_reply) return 'forbidden' as const
      const { rows } = await tx.query<StoredTemplate>(
        `SELECT id, name, purpose, language, subject, body FROM reply_template
          WHERE tenant_id = app_tenant_id() ORDER BY purpose, name, language LIMIT 200`,
      )
      return { canManage: member.role === 'OWNER' || member.role === 'ADMIN', items: rows }
    })
  } catch {
    state = 'failed'
  }
  return (
    <AppShell current="/inquiries" title={t.title}>
      <div className="mx-auto w-full min-w-0 max-w-2xl space-y-4">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/inquiries/studio">{t.back}</Link>
        </Button>
        <h1 className="type-h1 text-ink">{t.title}</h1>
        <p className="type-body text-ink-muted">{t.subtitle}</p>
        {typeof state === 'string' ? (
          <p role="alert" className="type-body text-danger">
            {t[state]}
          </p>
        ) : (
          <TemplateManager t={t} canManage={state.canManage} items={state.items} />
        )}
      </div>
    </AppShell>
  )
}
