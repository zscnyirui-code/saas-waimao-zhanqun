import { randomBytes } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { formatWorkspaceRef } from './import-preview-model'
import { ImportPreviewWorkbench } from './import-preview-workbench'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function CustomerImportPreviewPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN
  const workspaceRef = formatWorkspaceRef(session.tenantId)
  const renderInstanceKey = `imp-${randomBytes(6).toString('hex')}`

  return (
    <AppShell current="/customers/import/preview" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
              <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 font-mono type-caption text-ink-muted">
                {copy.workspaceBadge}: {workspaceRef}
              </span>
            </div>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/customers/import" className="min-h-11">
                {copy.nav.backToQuickImport}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/customers" className="min-h-11">
                {copy.nav.backToCustomers}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <ImportPreviewWorkbench key={renderInstanceKey} locale={locale} workspaceRef={workspaceRef} />
        )}
      </div>
    </AppShell>
  )
}
