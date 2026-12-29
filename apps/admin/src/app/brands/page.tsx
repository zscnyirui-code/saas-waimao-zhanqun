import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import { BRAND_TONES, type BrandError, type BrandRecord, brandSiteHost, listBrands, TONE_PRESETS } from '@/server/brand-store'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const ERRORS: Readonly<Record<BrandError, readonly [en: string, zh: string]>> = {
  forbidden: ['Your role cannot do this.', '当前角色没有这项操作的权限。'],
  not_found: ['Brand not found.', '找不到这个品牌。'],
  invalid_name: ['Brand name needs 2 to 60 characters.', '品牌名称需为 2 到 60 个字符。'],
  invalid_tone: ['Choose a tone.', '请选择语气。'],
  invalid_address: [
    'Use 3 to 40 lowercase letters, digits or single hyphens. Some words are reserved.',
    '地址需为 3 到 40 位小写字母、数字或单个连字符；部分词为保留字。',
  ],
  address_taken: ['This address is already taken.', '这个地址已被占用。'],
  invalid_tagline: ['The tagline can have up to 160 characters, without < or >.', '标语最多 160 个字符，且不能含尖括号。'],
  invalid_colour: ['Choose a valid colour.', '请选择有效的颜色。'],
  logo_deleted: ['This picture was deleted. Choose another logo.', '这张图片已经删除。请换一个标志。'],
  invalid_logo: ['The logo must be a PNG, JPEG or WebP image of at most 1 MB.', '标志需为不超过 1 MB 的 PNG、JPEG 或 WebP 图片。'],
  virus_found: ['The logo was refused: the virus scanner found malware in it. Choose another logo.', '标志已拒收：病毒扫描发现恶意内容。请选择其他标志。'],
  // the figures arrive in `detail`; the page words them
  storage_full: ['Storage is full.', '存储空间不足。'],
  storage_unavailable: ['Site file storage is not configured on this server.', '本服务器尚未配置站点文件存储。'],
  logo_required: ['Add a logo (with a readable image file) before publishing.', '发布前请先添加可读取的标志图片。'],
  address_required: ['Set a site address first.', '请先填写站点地址。'],
  address_locked: ['Take the brand site offline before changing its address.', '请先下线品牌站，再修改站点地址。'],
  main_site_unpublished: ['Publish your main site first: brand sites use its published pages.', '请先发布主站：品牌站使用主站已发布的页面。'],
  legal_required: ['Accept the current platform agreements in the editor before publishing.', '发布前请先在编辑器签署最新的平台协议。'],
  publish_failed: ['Publishing failed. The site was not changed.', '发布失败，站点未发生变化。'],
  withdrawn: [
    'A picture or file was withdrawn while publishing, so nothing was published. Publish again.',
    '发布过程中有图片或文件被撤回，本次未发布。请重新发布。',
  ],
  unchecked_claim: [
    'The brand site was not published. It names a certification with no checked certificate.',
    '品牌站未发布：文字提到了没有核对通过证书的认证。',
  ],
}

const DONE: Readonly<Record<string, readonly [en: string, zh: string]>> = {
  saved: ['Saved.', '已保存。'],
  published: ['Brand site is live.', '品牌站已上线。'],
  unpublished: ['Brand site is offline.', '品牌站已下线。'],
}

const field = 'block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink'
const primary =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong'
const secondary =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover'
const card = 'rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'

function BrandForm({ brand, imageIds, isEn, canSave = true }: { brand: BrandRecord | null; imageIds: readonly string[]; isEn: boolean; canSave?: boolean }) {
  const t = (en: string, zh: string) => (isEn ? en : zh)
  return (
    <form method="POST" action="/api/brands" encType="multipart/form-data" className="mt-4">
      <input type="hidden" name="action" value="save" />
      <input type="hidden" name="brandId" value={brand?.id ?? ''} />
      {/* 不能保存时整组停用：值照常可读 */}
      <fieldset disabled={!canSave} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label className="text-sm text-ink">
          {t('Brand name', '品牌名称')}
          <input name="brandName" required minLength={2} maxLength={60} defaultValue={brand?.brandName} className={`mt-1 ${field}`} />
        </label>
        <label className="text-sm text-ink">
          {t('Site address', '站点地址')}
          <input
            name="siteSlug"
            pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]"
            defaultValue={brand?.siteSlug ?? ''}
            readOnly={Boolean(brand?.publishedAt)}
            autoCapitalize="none"
            spellCheck={false}
            className={`mt-1 ${field}`}
          />
          <span className="mt-1 block break-all text-xs text-ink-muted">{brandSiteHost(t('address', '地址'))}</span>
        </label>
        <label className="text-sm text-ink">
          {t('Tone', '语气')}
          <select name="tone" defaultValue={brand?.tone ?? 'TECHNICAL'} className={`mt-1 ${field}`}>
            {BRAND_TONES.map((tone) => {
              const words = TONE_PRESETS[tone][isEn ? 'en' : 'zh']
              return (
                <option key={tone} value={tone}>
                  {`${words.label} · ${words.button}`}
                </option>
              )
            })}
          </select>
          <span className="mt-1 block text-xs text-ink-muted">
            {t(
              'Sets the inquiry button text and the default tagline on this brand site. Page content stays as on the main site.',
              '决定本品牌站的询盘按钮文字与默认标语；页面正文与主站一致。',
            )}
          </span>
        </label>
        <label className="text-sm text-ink">
          {t('Tagline (optional)', '标语（可选）')}
          <input name="tagline" maxLength={160} defaultValue={brand?.tagline ?? ''} className={`mt-1 ${field}`} />
          <span className="mt-1 block text-xs text-ink-muted">{t('Shown in the footer and search description.', '显示在页脚与搜索摘要中。')}</span>
        </label>
        <fieldset className="text-sm text-ink sm:col-span-2">
          <legend>{t('Logo', '标志')}</legend>
          {imageIds.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-2">
              {imageIds.map((id, index) => (
                <label key={id} className="flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line p-2">
                  <input type="radio" name="logoAssetId" value={id} defaultChecked={brand?.logoAssetId === id} />
                  <img
                    src={`/api/brands/logo/${id}`}
                    alt={`${t('Uploaded image', '已上传图片')} ${index + 1}`}
                    loading="lazy"
                    className="h-10 w-20 object-contain"
                  />
                </label>
              ))}
            </div>
          ) : null}
          <label className="mt-2 block text-xs text-ink-muted">
            {t('Or upload a new one (PNG, JPEG or WebP, up to 1 MB)', '或上传新图（PNG、JPEG、WebP，不超过 1 MB）')}
            <input type="file" name="logoFile" accept="image/png,image/jpeg,image/webp" className={`mt-1 py-2 ${field}`} />
          </label>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3 text-sm text-ink sm:col-span-2">
          <label className="inline-flex min-h-11 items-center gap-2">
            <input type="checkbox" name="useColour" defaultChecked={Boolean(brand?.accentColor)} />
            {t('Use a brand colour', '使用品牌色')}
          </label>
          <input
            type="color"
            name="accentColor"
            aria-label={t('Brand colour', '品牌色')}
            defaultValue={brand?.accentColor ?? '#1d4ed8'}
            className="h-11 w-16"
          />
          {canSave ? (
            <button type="submit" className={`${primary} ml-auto`}>
              {brand ? t('Save', '保存') : t('Add brand', '新增品牌')}
            </button>
          ) : (
            <p className="ml-auto text-xs text-ink-muted">{t('Your role cannot save changes to this brand.', '当前角色不能保存对该品牌的修改。')}</p>
          )}
        </div>
      </fieldset>
    </form>
  )
}

export default async function BrandsPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string; detail?: string }> }) {
  const session = await requireSession()
  const [locale, query] = await Promise.all([getLocale(), searchParams])
  const isEn = locale === 'en'
  const t = (en: string, zh: string) => (isEn ? en : zh)
  const { brands, imageIds } = await listBrands(await getDb(), session)
  // 与 /api/brands 的守卫一致：保存要 page.edit；发布、下线以及改动已上线的品牌站还要 site.publish
  const [mayEdit, mayPublish] = await Promise.all([memberMay(session, 'page.edit'), memberMay(session, 'site.publish')])
  const error = query.error ? ERRORS[query.error as BrandError] : undefined
  const [usedBytes, limitBytes] = query.error === 'storage_full' ? (query.detail ?? '').split('-') : []
  const full = storageFullFrom({ reason: 'storage_full', usedBytes, limitBytes })
  const done = query.done ? DONE[query.done] : undefined

  return (
    <AppShell current="/settings" title={t('Brands', '多品牌')}>
      <div className="space-y-6">
        <header>
          <h1 className="text-2xl font-semibold text-ink">{t('Brands', '多品牌')}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {t(
              'Each brand gets its own site with its own name, logo, tone and address, built from the published pages of your main site. Inquiries arrive in the same inbox.',
              '每个品牌有自己的站点：独立的名称、标志、语气和地址，页面取自主站已发布版本；询盘进入同一个收件箱。',
            )}
          </p>
        </header>
        {error ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
            {full ? storageFullText(locale, full) : error[isEn ? 0 : 1]}
            {full ? <StorageSupportLink message={storageFullText(locale, full)} locale={locale} /> : null}
            {query.error === 'unchecked_claim' && query.detail ? <span className="mt-1 block [overflow-wrap:anywhere]">{query.detail}</span> : null}
          </p>
        ) : null}
        {done ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm text-ink">
            {done[isEn ? 0 : 1]}
          </p>
        ) : null}

        {brands.map((brand) => (
          <section key={brand.id} className={card} aria-label={brand.brandName}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-ink">{brand.brandName}</h2>
                <p className="break-all text-xs text-ink-muted">
                  {brand.publishedAt && brand.siteSlug ? (
                    <a href={`https://${brandSiteHost(brand.siteSlug)}/`} target="_blank" rel="noreferrer" className="underline">
                      {brandSiteHost(brand.siteSlug)}
                    </a>
                  ) : (
                    t('Not published', '未发布')
                  )}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(!mayPublish ? [] : brand.publishedAt ? ['publish', 'unpublish'] : ['publish']).map((action) => (
                  <form key={action} method="POST" action="/api/brands">
                    <input type="hidden" name="action" value={action} />
                    <input type="hidden" name="brandId" value={brand.id} />
                    <button type="submit" className={action === 'publish' ? primary : secondary}>
                      {action === 'unpublish' ? t('Take offline', '下线') : brand.publishedAt ? t('Republish', '重新发布') : t('Publish site', '发布站点')}
                    </button>
                  </form>
                ))}
              </div>
            </div>
            {brand.logoRefused ? (
              <p className="mt-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
                {t(
                  'The logo of this brand was refused by the virus scan, so its site cannot be published or updated. Choose another logo and save.',
                  '该品牌的标志未通过病毒扫描，网站无法发布或更新。请选择其他标志并保存。',
                )}
              </p>
            ) : null}
            <BrandForm brand={brand} imageIds={imageIds} isEn={isEn} canSave={mayEdit && (!brand.publishedAt || mayPublish)} />
          </section>
        ))}

        {mayEdit ? (
          <section className={card}>
            <h2 className="text-base font-semibold text-ink">{t('Add a brand', '新增品牌')}</h2>
            <BrandForm brand={null} imageIds={imageIds} isEn={isEn} />
          </section>
        ) : brands.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('Your role cannot add a brand.', '当前角色不能新增品牌。')}</p>
        ) : null}
      </div>
    </AppShell>
  )
}
