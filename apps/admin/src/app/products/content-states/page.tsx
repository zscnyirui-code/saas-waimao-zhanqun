import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { loadContentSkus } from './load-skus'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildProductContentWorkspaceContext } from './product-content-model'
import { ProductContentWorkbench } from './product-content-workbench'

export const dynamic = 'force-dynamic'

export default async function ProductContentStatesPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 严格脱敏 36 位租户与成员 UUID，绝不向客户端 DOM 透传原始会话标识
  const initialContext = buildProductContentWorkspaceContext({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })

  const live =
    !unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)
      ? await loadContentSkus(await getDb(), session)
      : null

  const pageBody = (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/facts">{copy.goFactLedger}</Link>
          </Button>
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/products">{copy.backToProducts}</Link>
          </Button>
        </div>
      </header>

      {unprovisionedDemo ? (
        <LocalDemoNotice locale={locale} />
      ) : !live ? (
        <ProductContentWorkbench locale={locale} initialContext={initialContext} />
      ) : live.skus.length === 0 ? (
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-5">
          <p className="type-body text-ink">{copy.empty.body}</p>
          <Button asChild className="mt-3 min-h-11">
            <Link href="/products/new-sku">{copy.empty.action}</Link>
          </Button>
        </div>
      ) : (
        <ProductContentWorkbench
          locale={locale}
          initialContext={initialContext}
          initialSkus={live.skus}
          histories={live.histories}
          initialReadOnly={!live.canWrite}
          referenceDateIso={new Date().toISOString().slice(0, 10)}
          live
        />
      )}
    </div>
  )

  return await AppShell({ current: '/products', title: copy.pageTitle, children: pageBody })
}
