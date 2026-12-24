import { randomUUID } from 'node:crypto'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type AdminSession, requireSession } from '@/server/session'
import { buildAssetUploadWorkspaceContext } from './asset-upload-model'
import { AssetUploadWorkbench } from './asset-upload-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

const domHostSessionMemo = new WeakMap<Element, AdminSession>()

async function resolvePageSession(): Promise<AdminSession> {
  // 真实 Next.js 服务端运行时尚无 document，每次 HTTP 请求均无条件调用 requireSession()；
  // 仅在单容器 DOM 同树重渲染时按挂载宿主节点做同周期会话去重（宿主卸载即随 GC 释放）。
  const activeHost = typeof document !== 'undefined' ? document.body?.firstElementChild : null
  if (!activeHost) {
    return requireSession()
  }
  const existing = domHostSessionMemo.get(activeHost)
  if (existing) {
    return existing
  }
  const resolved = await requireSession()
  domHostSessionMemo.set(activeHost, resolved)
  return resolved
}

export default async function AssetUploadFoldersPage() {
  const session = await resolvePageSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 服务端全量脱敏 36 位会话与租户 UUID，绝不向客户端透传原始标识符
  const initialContext = buildAssetUploadWorkspaceContext({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
  })

  return (
    <AppShell current="/assets/upload" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/assets/usage">{copy.viewStorageUsage}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/assets">{copy.backToAssets}</Link>
            </Button>
          </div>
        </header>

        <p role="note" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-sm text-ink [overflow-wrap:anywhere]">
          {copy.uploadNotAvailable}{' '}
          <Link href="/assets/direct-upload" className="inline-flex min-h-11 items-center font-medium text-brand underline">
            {copy.openDirectUpload}
          </Link>
        </p>

        {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <AssetUploadWorkbench key={randomUUID()} locale={locale} initialContext={initialContext} />}
      </div>
    </AppShell>
  )
}
