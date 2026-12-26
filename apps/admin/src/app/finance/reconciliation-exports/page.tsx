import { isAppError } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { listSettlementExports, readTenantCountry } from '@/server/reconciliation'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildScopeHashKey, buildWorkspaceRef } from './recon-exports-model'
import { ReconExportsWorkbench } from './recon-exports-workbench'

export const dynamic = 'force-dynamic'

export default async function FinanceReconciliationExportsPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端组件或 DOM 透传原始 36 位租户或用户 UUID。
  const workspaceRef = buildWorkspaceRef(session.tenantId)
  const scopeKey = buildScopeHashKey(session.tenantId, session.userId, locale)

  // A role that may not export gets no list; the workbench shows its own refusal.
  const pastExports =
    unprovisionedDemo || !hasConfiguredDatabaseUrl()
      ? []
      : await getDb()
          .then((db) => listSettlementExports(db, session))
          .catch((error: unknown) => {
            if (isAppError(error) && error.code === 'forbidden') return []
            throw error
          })

  // E4-06：电子发票门槛只提示马来西亚商户
  const country = unprovisionedDemo || !hasConfiguredDatabaseUrl() ? null : await readTenantCountry(await getDb(), session)

  return (
    <AppShell current="/finance/reconciliation-exports" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.backToQuotes}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet" className="min-h-11">
                {copy.nav.openWallet}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/finance/disputes" className="min-h-11">
                {copy.nav.openDisputes}
              </Link>
            </Button>
          </div>
        </header>

        <div data-tax-notice role="note" className="space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4">
          <p className="type-body text-ink">{copy.taxNotice.own}</p>
          {country === 'MY' ? <p className="type-body text-ink">{copy.taxNotice.malaysia}</p> : null}
        </div>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <ReconExportsWorkbench key={scopeKey} locale={locale} workspaceRef={workspaceRef} autoFetch initialPastExports={pastExports} />
        )}
      </div>
    </AppShell>
  )
}
