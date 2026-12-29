import { randomUUID } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { certificateServiceConnected } from '@/app/api/site/domains/public-domain'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readKybFiled } from '@/server/kyb-filed'
import { readMerchantKybServerContext } from '@/server/merchant-kyb-context'
import { requireSession } from '@/server/session'
import { kybDraftKey } from './kyb-draft'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildDefaultVerificationContext } from './verification-model'
import { VerificationWorkbench } from './verification-workbench'

export const dynamic = 'force-dynamic'

export default async function SettingsVerificationPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端透传原始 36 位会话或租户 UUID
  const initialContext = buildDefaultVerificationContext({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })

  const serverContext =
    !unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)
      ? await readMerchantKybServerContext(await getDb(), session).catch(() => null)
      : null

  const filed = serverContext
    ? await getDb()
        .then((db) => readKybFiled(db, session))
        .catch(() => undefined)
    : undefined

  // R-063: filing needs one credited top-up; said before anything is typed
  const needsTopup = serverContext
    ? await (await getDb())
        .asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
          tx.query("SELECT 1 FROM topup WHERE tenant_id = $1 AND status = 'CREDITED' LIMIT 1", [session.tenantId]),
        )
        .then((res) => res.rows.length === 0)
        .catch(() => false)
    : false

  return (
    <AppShell current="/settings/verification" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/domains">{copy.goDomainsHeader}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/settings">{copy.backToSettings}</Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <VerificationWorkbench
            key={randomUUID()}
            locale={locale}
            initialContext={initialContext}
            merchantRequest={serverContext?.merchantRequest ?? null}
            serverContext={serverContext}
            {...(filed === undefined ? {} : { filed })}
            needsTopup={needsTopup}
            certificateService={certificateServiceConnected()}
            draftKey={kybDraftKey(initialContext.workspaceRef, initialContext.accountRef)}
          />
        )}
      </div>
    </AppShell>
  )
}
