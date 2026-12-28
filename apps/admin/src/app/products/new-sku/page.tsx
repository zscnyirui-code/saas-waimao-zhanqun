import type { EnabledAdminLocale } from '@platform/i18n'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildNewSkuWorkspaceContext } from './new-sku-model'
import { NewSkuWorkbench } from './new-sku-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const rawLocale = await getLocale()
  const copy = rawLocale === 'en' ? enMessages : zhMessages
  return { title: copy.pageTitle }
}

export default async function NewSkuBatchGatePage(props?: { searchParams?: Promise<{ tab?: string | string[]; product?: string | string[] }> }) {
  const session = await requireSession()
  const { tab, product } = (await props?.searchParams) ?? {}
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端属性或 DOM 透传原始 36 位会话/租户 UUID
  const initialContext = buildNewSkuWorkspaceContext({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })

  const canEditCopy = unprovisionedDemo
    ? undefined
    : await getDb()
        .then((db) =>
          db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
            tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS ok`),
          ),
        )
        .then((res) => res.rows[0]?.ok === true)
        // unknown: the server still refuses the write
        .catch(() => undefined)

  return (
    <div data-current-nav="/products" className="min-h-dvh bg-canvas text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-wrap items-start justify-between gap-4 px-4 py-5 md:px-6">
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="text-2xl font-bold text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <nav aria-label={copy.pageTitle} className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/content">{copy.goContentHub}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/products">{copy.backToProducts}</Link>
            </Button>
          </nav>
        </div>
      </header>

      <main id="main" className="mx-auto w-full min-w-0 max-w-6xl px-4 py-6 pb-[calc(3rem+env(safe-area-inset-bottom))] md:px-6">
        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <NewSkuWorkbench
            locale={locale}
            initialContext={initialContext}
            {...(canEditCopy === undefined ? {} : { canEditCopy })}
            initialSection={tab === 'batch' || tab === 'copy' ? tab : 'single'}
            initialProductId={typeof product === 'string' ? product : undefined}
          />
        )}
      </main>
    </div>
  )
}
