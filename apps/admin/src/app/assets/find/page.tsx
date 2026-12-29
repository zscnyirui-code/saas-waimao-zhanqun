import { isAppError } from '@platform/core'
import { getMerchantAssetStorageUsage } from '@platform/db-repositories/merchant-asset-storage-usage'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { findAssets } from '@/server/asset-finder'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { formatDecimalBytes } from '../assets-live-model'
import originalsEn from '../originals/messages.en.json'
import originalsZhCN from '../originals/messages.zh-CN.json'
import { contentUrl } from './content-url'
import { DeleteFile } from './delete-file'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { SimilarImages } from './similar-images'
import { TagForm } from './tag-form'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  return { title: ((await getLocale()) === 'en' ? en : zhCN).title }
}

const field = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink sm:text-sm'

export default async function FindAssetsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, locale, params] = await Promise.all([requireSession(), getLocale(), searchParams])
  const copy = locale === 'en' ? en : zhCN
  const one = (key: string) => (typeof params[key] === 'string' ? params[key] : '')
  const search = { q: one('q'), type: one('type'), tag: one('tag'), product: one('product') }
  const filtered = Object.values(search).some(Boolean)
  const db = await getDb()
  // 财务角色没有素材权限：给一句话，不报错页
  const data = await (async () => {
    const all = await findAssets(db, session, {})
    return { all, found: filtered ? await findAssets(db, session, search) : all, usage: await getMerchantAssetStorageUsage(db, session) }
  })().catch((error: unknown) => {
    if (isAppError(error) && error.code === 'forbidden') return null
    throw error
  })

  return (
    <AppShell current="/assets" title={copy.title}>
      <div className="mx-auto w-full min-w-0 max-w-4xl space-y-5">
        <header className="space-y-2">
          <Link href="/assets" className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
            {copy.back}
          </Link>
          <h1 className="type-h1 text-ink">{copy.title}</h1>
        </header>
        {data === null ? (
          <p className="text-sm text-ink-muted">{copy.noAccess}</p>
        ) : (
          <>
            <p data-storage-used="" className="text-sm tabular-nums text-ink">
              {copy.storage
                .replace('{total}', formatDecimalBytes(data.usage.totalBytes))
                .replace('{originals}', formatDecimalBytes(data.usage.assetBytes))
                .replace('{derived}', formatDecimalBytes(data.usage.renditionBytes))}
            </p>
            <search>
              <form method="get" aria-label={copy.searchLegend} className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs font-medium text-ink-muted">
                  {copy.name}
                  <input type="search" name="q" defaultValue={search.q} className={field} />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-muted">
                  {copy.type}
                  <select name="type" defaultValue={search.type} className={field}>
                    <option value="">{copy.all}</option>
                    {Object.entries(copy.types).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-muted">
                  {copy.product}
                  <select name="product" defaultValue={search.product} className={field}>
                    <option value="">{copy.all}</option>
                    {data.all.productOptions.map((product) => (
                      <option key={product.id} value={product.id.replaceAll('-', '')}>
                        {product.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-muted">
                  {copy.tag}
                  <select name="tag" defaultValue={search.tag} className={field}>
                    <option value="">{copy.all}</option>
                    {data.all.tagOptions.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                  <Button type="submit" className="min-h-11">
                    {copy.search}
                  </Button>
                  <Link href="/assets/find" className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
                    {copy.clear}
                  </Link>
                </div>
              </form>
            </search>
            <p data-result-count="" className="text-sm text-ink-muted">
              {copy.count.replace('{count}', String(data.found.assets.length))}
            </p>
            {data.found.assets.length === 0 ? (
              <p className="text-sm text-ink-muted">{copy.empty}</p>
            ) : (
              <ul className="space-y-2">
                {data.found.assets.map((asset) => (
                  <li
                    key={asset.id}
                    data-found={asset.fileName}
                    className="flex flex-wrap gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-3"
                  >
                    {asset.isImage ? (
                      // biome-ignore lint/performance/noImgElement: 素材内容接口需要会话，不走 next/image
                      <img src={contentUrl(asset.id)} alt="" loading="lazy" className="size-20 rounded-[var(--radius-control)] object-contain" />
                    ) : null}
                    <div className="min-w-[12rem] flex-1 space-y-1 [overflow-wrap:anywhere]">
                      <p className="text-sm font-semibold text-ink">{asset.fileName}</p>
                      <p className="text-xs tabular-nums text-ink-muted">
                        {formatDecimalBytes(String(asset.sizeBytes))} ·{' '}
                        {asset.products.length > 0 ? copy.usedBy.replace('{names}', asset.products.join(', ')) : copy.unused}
                      </p>
                      {data.found.canTag ? (
                        <TagForm key={asset.tags.join()} copy={copy} assetId={asset.id} tags={asset.tags} />
                      ) : (
                        <p className="text-xs text-ink-muted">{asset.tags.join(', ') || copy.noTags}</p>
                      )}
                      {data.found.canTag ? <DeleteFile assetId={asset.id} fileName={asset.fileName} locale={locale} /> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <SimilarImages
              locale={locale}
              copy={copy}
              originalsCopy={locale === 'en' ? originalsEn : originalsZhCN}
              images={data.all.assets.filter((asset) => asset.isImage)}
              canDelete={data.all.canDelete}
            />
          </>
        )}
      </div>
    </AppShell>
  )
}
