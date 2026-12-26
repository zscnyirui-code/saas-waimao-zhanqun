import { isAppError } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readMerchantQuoteEditorSnapshot } from '@/server/quote-editor-server'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildScopeHashKey, type QuoteEditorSnapshotInput } from './quote-editor-model'
import { QuoteEditorWorkbench } from './quote-editor-workbench'

export const dynamic = 'force-dynamic'

export default async function QuoteEditorDetailPage({ params }: { params: Promise<{ quoteId: string }> }) {
  const session = await requireSession()
  const [{ quoteId }, rawLocale, unprovisionedDemo] = await Promise.all([params, getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = buildScopeHashKey(session.tenantId, session.userId, quoteId, locale)

  let initialSnapshot: QuoteEditorSnapshotInput | undefined
  if (!unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId) && isValidUuid(quoteId)) {
    let missing = false
    try {
      initialSnapshot = await readMerchantQuoteEditorSnapshot(await getDb(), session, quoteId)
    } catch (error) {
      // 其他失败交给工作台自己经 API 读取并如实报错
      missing = isAppError(error) && error.code === 'not_found'
    }
    if (missing) notFound()
  }

  return await AppShell({
    current: '/quotes',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere] [text-wrap:balance]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere] [text-wrap:pretty]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes" className="min-h-11">
                {copy.nav.backToQuotes}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/quotes/reconciliation" className="min-h-11">
                {copy.nav.openReconciliation}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings/payments" className="min-h-11">
                {copy.nav.openPaymentSettings}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <QuoteEditorWorkbench key={scopeKey} quoteId={quoteId} locale={locale} initialSnapshot={initialSnapshot} />
        )}
      </div>
    ),
  })
}
