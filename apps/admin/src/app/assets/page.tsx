// /assets 素材库（Figma D11）：标题区（存储用量、上传说明）、分组筛选签（带数量）、类型与来源下拉、搜索（GET）；
// 网格卡片（按来源着色的缩略图位、文件名、来源徽标、引用说明、权利与替代文本提醒）；?asset=<id> 打开详情抽屉。
// 上传属于资料进件（B1），这里只给入口说明；“AI 图不能当主图”“确认人只能是本人”的硬规则在数据库触发器里。
import { SITE_LOCALES } from '@platform/core'
import { CloudUpload, FileText, Film, ImageIcon, Search } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, Input, Label, Select } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import {
  ASSET_GROUPS,
  ASSET_KINDS,
  ASSET_ORIGINS,
  ASSET_ROLES,
  assetCapabilities,
  assetStats,
  GALLERY_GROUPS,
  getAsset,
  listAssetProducts,
  listAssets,
} from '@/server/assets'
import { UUID_RE } from '@/server/member'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { AssetDrawer, type DrawerAsset } from './forms'
import { filterFrom, formatBytes, hrefWith, ORIGIN_TONE, one, type SP } from './shared'

export const dynamic = 'force-dynamic'

const KIND_ICON = { IMAGE: ImageIcon, VIDEO: Film, DOCUMENT: FileText } as const

export default async function AssetsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('assets')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const filter = filterFrom(sp)
  const assetParam = one(sp.asset)
  const openId = assetParam && UUID_RE.test(assetParam) ? assetParam : null
  const res = await load(async (db) => {
    const caps = await assetCapabilities(db, session)
    const [list, stats, detail, products] = await Promise.all([
      listAssets(db, session, filter),
      assetStats(db, session),
      openId ? getAsset(db, session, openId) : null,
      caps.canWrite && openId ? listAssetProducts(db, session) : [],
    ])
    return { caps, list, stats, detail, products }
  })

  if (!res.ok) {
    return (
      <AppShell current="/assets" title={t('title')}>
        <Card className="p-5 text-sm">
          {res.reason === 'no_member' ? t('noMember') : res.reason === 'invalid_input' ? tAll('errors.invalid_input') : t('dbDown')}
          {res.reason === 'invalid_input' ? (
            <Link href="/assets" className="ml-2 text-brand">
              {t('reset')}
            </Link>
          ) : null}
        </Card>
      </AppShell>
    )
  }
  const d = res.data
  const group = filter.group ?? 'all'
  const fmtDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const langName = new Intl.DisplayNames([locale], { type: 'language' })
  const locales = SITE_LOCALES.map((code) => ({ code, label: langName.of(code) ?? code }))
  const usageText = (n: number) => (n === 0 ? t('unused') : t('usedTimes', { n }))
  const totalPages = Math.max(1, Math.ceil(d.list.total / d.list.pageSize))

  let drawer: DrawerAsset | null = null
  if (d.detail) {
    const x = d.detail
    const dims = x.width && x.height ? `${x.width} × ${x.height}` : null
    drawer = {
      id: x.id,
      fileName: x.fileName,
      kind: x.kind,
      origin: x.origin,
      meta: [
        {
          label: t('metaSize'),
          value: [formatBytes(x.sizeBytes, locale), dims, x.durationSec ? t('seconds', { n: x.durationSec }) : null].filter(Boolean).join(' · '),
        },
        { label: t('metaType'), value: x.mimeType },
        ...(x.aiModel ? [{ label: t('aiModel'), value: [x.aiModel, x.aiProvider].filter(Boolean).join(' · ') }] : []),
        ...(x.sourceFile ? [{ label: t('metaSource'), value: x.sourceFile.fileName }] : []),
        ...(x.derivedFrom ? [{ label: t('metaDerived'), value: x.derivedFrom.fileName }] : []),
        ...(x.qualityScore !== null ? [{ label: t('metaQuality'), value: `${Math.round(x.qualityScore * 100)}` }] : []),
        { label: t('metaCreated'), value: fmtDate.format(x.createdAt) },
        { label: 'SHA-256', value: `${x.sha256.slice(0, 16)}…` },
      ],
      altText: x.altText,
      focal: x.focal,
      tags: x.tags,
      galleryGroup: x.galleryGroup,
      rightsNote: x.rightsNote,
      rightsIssues: x.rightsIssues,
      rightsPending: x.rightsPending,
      rights: x.rights.map((r) => ({
        id: r.id,
        text: [
          t(`rightsKinds.${r.kind}`),
          r.licensor,
          r.licenseRef,
          r.validUntil ? t('until', { date: r.validUntil }) : null,
          t('confirmedBy', { name: r.confirmedBy.name || '—', date: fmtDate.format(r.confirmedAt) }),
        ]
          .filter(Boolean)
          .join(' · '),
      })),
      renditions: x.renditions.map((r) => ({
        id: r.id,
        text: [t(`purpose.${r.purpose}`), r.format, r.width && r.height ? `${r.width}×${r.height}` : null, r.locale, formatBytes(r.sizeBytes, locale)]
          .filter(Boolean)
          .join(' · '),
        subtitle: r.purpose === 'SUBTITLE',
        confirmed: r.confirmedAt !== null,
      })),
      usages: x.usages.map((u, i) =>
        u.type === 'product'
          ? {
              key: `p-${u.productId}-${i}`,
              text: `${u.productName}${u.variantModel ? ` / ${u.variantModel}` : ''} · ${t(`roles.${u.role}`)}`,
              productId: u.productId,
            }
          : u.type === 'brand_logo'
            ? { key: `b-${i}`, text: t('brandLogo'), productId: null }
            : u.type === 'payment_qr'
              ? { key: `q-${i}`, text: t('paymentQr'), productId: null }
              : { key: `c-${u.certificateId}`, text: t('certificateImage', { label: u.label }), productId: null },
      ),
      duplicates: x.duplicates.map((dup) => ({ ...dup, href: hrefWith(filter, { asset: dup.id }) })),
      canWrite: x.caps.canWrite,
      canBeMain: x.caps.canBeMain,
      canDelete: x.caps.canDelete,
    }
  }

  return (
    <AppShell current="/assets" title={t('title')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="sr-only text-2xl font-semibold md:not-sr-only">{t('title')}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t('subtitle', { used: formatBytes(d.stats.storageBytes, locale) })}</p>
        </div>
        {d.caps.canWrite ? (
          <Button asChild>
            <Link href="/facts" aria-describedby="upload-hint">
              <CloudUpload aria-hidden="true" size={16} />
              {t('upload')}
            </Link>
          </Button>
        ) : null}
      </div>
      <p id="upload-hint" className="sr-only">
        {t('uploadHint')}
      </p>

      <ul aria-label={t('statsLabel')} className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <li className="rounded-[var(--radius-card)] border border-line bg-surface p-3">
          <p className="text-xs text-ink-muted">{t('statAi')}</p>
          <p className="text-lg font-semibold">{d.stats.aiCount}</p>
        </li>
        <li className="rounded-[var(--radius-card)] border border-line bg-surface p-3">
          <p className="text-xs text-ink-muted">{t('statUnused')}</p>
          <p className="text-lg font-semibold">{d.stats.unusedCount}</p>
        </li>
        <li className={cn('rounded-[var(--radius-card)] border p-3', d.stats.rightsPending > 0 ? 'border-warn bg-warn-soft' : 'border-line bg-surface')}>
          <p className="text-xs text-ink-muted">{t('statRights')}</p>
          <p className="text-lg font-semibold">{d.stats.rightsPending}</p>
        </li>
        <li className={cn('rounded-[var(--radius-card)] border p-3', d.stats.publicMissingAlt > 0 ? 'border-warn bg-warn-soft' : 'border-line bg-surface')}>
          <p className="text-xs text-ink-muted">{t('statAlt')}</p>
          <p className="text-lg font-semibold">{d.stats.publicMissingAlt}</p>
        </li>
      </ul>

      <nav aria-label={t('groupsLabel')} className="mt-4 flex flex-wrap gap-2">
        {ASSET_GROUPS.map((g) => (
          <Link
            key={g}
            href={hrefWith(filter, { group: g, page: 1, asset: undefined })}
            aria-current={group === g ? 'page' : undefined}
            className={cn(
              'ui-interactive rounded-full border px-3 py-1 text-sm',
              group === g ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface hover:bg-surface-hover',
            )}
          >
            {t(`groups.${g}`)} {d.list.counts[g]}
          </Link>
        ))}
      </nav>

      <form method="get" action="/assets" className="mt-3 grid gap-2 sm:grid-cols-[10rem_10rem_minmax(0,1fr)_auto] sm:items-end">
        {group !== 'all' ? <input type="hidden" name="group" value={group} /> : null}
        <div>
          <Label htmlFor="f-kind">{t('kindLabel')}</Label>
          <Select id="f-kind" name="kind" defaultValue={filter.kind ?? ''}>
            <option value="">{t('any')}</option>
            {ASSET_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`kind.${k}`)}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="f-origin">{t('originLabel')}</Label>
          <Select id="f-origin" name="origin" defaultValue={filter.origin ?? ''}>
            <option value="">{t('any')}</option>
            {ASSET_ORIGINS.map((o) => (
              <option key={o} value={o}>
                {t(`origin.${o}`)}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="f-q">{t('search')}</Label>
          <Input id="f-q" name="q" type="search" maxLength={100} defaultValue={filter.q ?? ''} placeholder={t('searchPlaceholder')} />
        </div>
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" size={16} />
          {t('search')}
        </Button>
      </form>

      {d.list.items.length === 0 ? (
        <Card className="mt-4 p-8 text-center text-sm text-ink-muted">{t('empty')}</Card>
      ) : (
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {d.list.items.map((a) => {
            const Icon = KIND_ICON[a.kind as keyof typeof KIND_ICON] ?? FileText
            const ai = a.origin === 'AI_GENERATED' || a.origin === 'AI_EDITED'
            const missingAlt = a.kind === 'IMAGE' && !a.altLocales.includes('en')
            return (
              <li key={a.id}>
                <article className="relative grid h-full gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-2 focus-within:ring-2 focus-within:ring-brand">
                  <div
                    aria-hidden="true"
                    className={cn(
                      'grid aspect-[4/3] place-items-center rounded-[calc(var(--radius-card)-4px)] text-xs',
                      ai ? 'bg-warn-soft text-warn' : 'bg-brand-soft text-brand',
                    )}
                  >
                    <span className="grid place-items-center gap-1">
                      <Icon size={22} />
                      {a.width && a.height ? `${a.width}×${a.height}` : null}
                    </span>
                  </div>
                  <h2 className="truncate px-1 text-sm font-medium">
                    <Link href={hrefWith(filter, { asset: a.id })} className="after:absolute after:inset-0 focus-visible:outline-none" title={a.fileName}>
                      {a.fileName}
                    </Link>
                  </h2>
                  <p className="flex flex-wrap items-center gap-1 px-1 pb-1 text-xs text-ink-muted">
                    <Badge tone={ORIGIN_TONE[a.origin as keyof typeof ORIGIN_TONE] ?? 'neutral'}>
                      {a.origin === 'UPLOADED' ? t(`kind.${a.kind}`) : t(`origin.${a.origin}`)}
                    </Badge>
                    <span>{usageText(a.usageCount)}</span>
                    {a.rightsPending ? <Badge tone="danger">{t('rightsPendingShort')}</Badge> : null}
                    {missingAlt && a.usageCount > 0 ? <Badge tone="warn">{t('altMissingShort')}</Badge> : null}
                  </p>
                </article>
              </li>
            )
          })}
        </ul>
      )}

      {totalPages > 1 ? (
        <nav aria-label={t('pagination')} className="mt-4 flex items-center justify-between text-sm">
          {d.list.page > 1 ? (
            <Link href={hrefWith(filter, { page: d.list.page - 1 })} className="text-brand">
              {t('prev')}
            </Link>
          ) : (
            <span />
          )}
          <span className="text-ink-muted">{t('pageOf', { page: d.list.page, total: totalPages })}</span>
          {d.list.page < totalPages ? (
            <Link href={hrefWith(filter, { page: d.list.page + 1 })} className="text-brand">
              {t('next')}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}

      {drawer ? (
        <AssetDrawer
          asset={drawer}
          closeHref={hrefWith(filter, { asset: undefined })}
          locales={locales}
          products={d.products}
          galleryGroups={GALLERY_GROUPS}
          roles={ASSET_ROLES}
        />
      ) : null}
    </AppShell>
  )
}
