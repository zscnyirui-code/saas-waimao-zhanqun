import { readStorageUse } from '@platform/db-repositories/storage-quota'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { CATALOG_COPY, parseCatalogViewState } from '@/components/desktop/catalog-data'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import { formatStorage } from '@/lib/storage-full'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberMay } from '@/server/member-may'
import { listLibraryAssets } from '@/server/merchant-assets'
import { requireSession } from '@/server/session'
import { AssetsDesktopLive } from './assets-desktop-live'
import { LIVE_ASSETS_COPY } from './assets-live-model'
import { DEFAULT_DIRECT_UPLOAD_MAX_BYTES } from './direct-upload/asset-direct-upload-model'
import uploadEn from './direct-upload/messages.en.json'
import uploadZhCN from './direct-upload/messages.zh-CN.json'
import findEn from './find/messages.en.json'
import findZhCN from './find/messages.zh-CN.json'
import originalsEn from './originals/messages.en.json'
import originalsZhCN from './originals/messages.zh-CN.json'
import en from './usage/en.json'
import zhCN from './usage/zh-CN.json'

export const dynamic = 'force-dynamic'

/** 素材库页面：手机端保留 M12（Figma 2:3 · 2292:10293），桌面端挂载素材工作台并默认开启实时存储用量直连 */
export default async function AssetsPage({ searchParams }: { searchParams: Promise<{ state?: string | string[]; live?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, t, params, unprovisionedDemo] = await Promise.all([getLocale(), getTranslations(), searchParams, isUnprovisionedLocalDemoSession(session)])
  const title = t('nav.assets')
  const usageTitle = (locale === 'en' ? en : zhCN).title
  const liveParam = Array.isArray(params.live) ? params.live[0] : params.live
  const liveStorage = liveParam === '0' ? false : liveParam === '1' || (!unprovisionedDemo && isValidUuid(session.tenantId) && isValidUuid(session.userId))

  // 手机端：有已存素材就列出来，读不到时仍是原来的说明页
  const stored = liveStorage
    ? await getDb()
        .then(async (db) => listLibraryAssets(db, session))
        .catch(() => [])
    : []

  const canUpload = await memberMay(session, 'product.manage')
  // A5-15: what counts against the limit, next to the library's own totals
  const quota = liveStorage
    ? await getDb()
        .then((db) => db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, readStorageUse))
        .catch(() => null)
    : null

  return (
    <AppShell current="/assets" title={title}>
      <Link href="/assets/find" className="mr-4 mb-3 inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
        {(locale === 'en' ? findEn : findZhCN).title}
      </Link>
      {canUpload && stored.length > 0 ? (
        <Link
          href="/assets/direct-upload"
          data-approve-photos=""
          className="mr-4 mb-3 hidden min-h-11 items-center text-sm font-medium text-brand underline md:inline-flex"
        >
          {(locale === 'en' ? uploadEn : uploadZhCN).slotGuard.photos.approveLink}
        </Link>
      ) : null}
      <Link href="/assets/originals" className="mb-3 inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
        {(locale === 'en' ? originalsEn : originalsZhCN).title}
      </Link>
      {quota ? (
        <p data-storage-quota="" className="mb-3 text-sm tabular-nums text-ink-muted [overflow-wrap:anywhere]">
          {locale === 'en'
            ? `Storage: ${formatStorage(quota.usedBytes)} of ${formatStorage(quota.limitBytes)} used (includes original files).`
            : `存储额度：已用 ${formatStorage(quota.usedBytes)}，上限 ${formatStorage(quota.limitBytes)}（含原件）。`}
        </p>
      ) : null}
      <div className="md:hidden">
        {canUpload && stored.length > 0 ? (
          <Button asChild className="mb-3 min-h-11 w-full">
            <Link href="/assets/direct-upload">{CATALOG_COPY[locale === 'en' ? 'en' : 'zh-CN'].assets.uploadAsset}</Link>
          </Button>
        ) : null}
        {stored.length > 0 ? (
          <ul data-mobile-stored-assets="" className="grid grid-cols-2 gap-2.5">
            {stored.map((asset) => (
              <li key={asset.id} className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-2">
                <a href={`/api/merchant/assets/${asset.id}/content`} className="block text-xs text-ink [overflow-wrap:anywhere]">
                  {asset.thumbnailUrl ? (
                    // biome-ignore lint/performance/noImgElement: 素材内容接口需要会话，不走 next/image
                    <img src={asset.thumbnailUrl} alt="" loading="lazy" className="aspect-square w-full object-cover" />
                  ) : null}
                  {asset.fileName}
                </a>
                {asset.scanRefused ? <p className="mt-1 text-xs text-danger">{LIVE_ASSETS_COPY[locale === 'en' ? 'en' : 'zh-CN'].scanRefused}</p> : null}
              </li>
            ))}
          </ul>
        ) : (
          <MobileCollectionView kind="assets" locale={locale} initialState={parseMobileViewState(params.state)} canAct={canUpload} />
        )}
        <div className="mx-auto mt-4 max-w-2xl">
          <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
            <Link href="/assets/usage">{usageTitle}</Link>
          </Button>
        </div>
      </div>
      <div className="hidden md:block">
        <AssetsDesktopLive
          locale={locale}
          usageTitle={usageTitle}
          initialState={parseCatalogViewState(params.state)}
          liveStorage={liveStorage}
          canUpload={canUpload}
          maxFileSizeBytes={DEFAULT_DIRECT_UPLOAD_MAX_BYTES}
          stored={stored}
        />
      </div>
    </AppShell>
  )
}
