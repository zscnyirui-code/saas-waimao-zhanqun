import { FONT_FAMILIES } from '@platform/sitespec'
import Link from 'next/link'
import { LIVE_ASSETS_COPY } from '@/app/assets/assets-live-model'
import { Button } from '@/components/ui/button'
import { storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import type { loadSiteStyle } from '@/server/site-style'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'

const FONT_NAMES: Readonly<Record<(typeof FONT_FAMILIES)[number], string>> = {
  system: 'System',
  inter: 'Inter',
  'noto-sans': 'Noto Sans',
  'noto-serif': 'Noto Serif',
  'source-sans': 'Source Sans',
  'ibm-plex-sans': 'IBM Plex Sans',
  manrope: 'Manrope',
}

const field = 'mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink'
const colorField = 'mt-1 block h-11 w-full cursor-pointer rounded-[var(--radius-control)] border border-line-strong bg-surface p-1'

export function SiteStyleForm({
  style,
  locale,
  saved,
  error,
  detail,
}: {
  style: Awaited<ReturnType<typeof loadSiteStyle>>
  locale: 'en' | 'zh-CN'
  saved: boolean
  error: string | undefined
  detail?: string | undefined
}) {
  const t = (locale === 'en' ? en : zhCN).theme.style
  const errors: Readonly<Record<string, string>> = t.errors
  const [usedBytes, limitBytes] = error === 'storage_full' ? (detail ?? '').split('-') : []
  const full = storageFullFrom({ reason: 'storage_full', usedBytes, limitBytes })

  return (
    <section
      aria-labelledby="site-style-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id="site-style-heading" className="type-h2 text-ink">
          {t.title}
        </h2>
        <p className="type-body text-ink-muted">{style ? `${t.baseTheme}: ${style.themeName[locale] ?? style.themeName.en}. ${t.hint}` : t.noSite}</p>
      </div>
      {saved ? (
        <p role="status" className="text-sm font-medium text-ink">
          {t.saved}{' '}
          <Link className="underline" href="/site/releases">
            {t.publish}
          </Link>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {full ? storageFullText(locale, full) : (errors[error] ?? t.errors.failed)}
          {full ? <StorageSupportLink message={storageFullText(locale, full)} locale={locale} /> : null}
        </p>
      ) : null}

      {style ? (
        // key: after a save the inputs take the stored values again
        <form key={style.updatedAt} method="POST" action="/api/merchant/site/theme" encType="multipart/form-data">
          <input type="hidden" name="baseUpdatedAt" value={style.updatedAt} />
          <fieldset disabled={!style.canEdit} className="grid min-w-0 gap-4 sm:grid-cols-2">
            <label className="text-sm text-ink">
              {t.primary}
              <input type="color" name="primary" defaultValue={style.primary.toLowerCase()} className={colorField} />
            </label>
            <label className="text-sm text-ink">
              {t.accent}
              <input type="color" name="accent" defaultValue={style.accent.toLowerCase()} className={colorField} />
            </label>
            {(
              [
                ['headingFont', t.headingFont, style.headingFont],
                ['bodyFont', t.bodyFont, style.bodyFont],
              ] as const
            ).map(([name, label, value]) => (
              <label key={name} className="text-sm text-ink">
                {label}
                <select name={name} defaultValue={value} className={field}>
                  {FONT_FAMILIES.map((family) => (
                    <option key={family} value={family}>
                      {FONT_NAMES[family]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <div className="min-w-0 space-y-2 text-sm text-ink sm:col-span-2">
              <label className="block">
                {t.logo}
                <input type="file" name="logoFile" accept="image/png,image/jpeg,image/webp" className={`${field} py-2`} />
              </label>
              {style.logoAssetId ? (
                <div className="flex flex-wrap items-center gap-4">
                  {style.logoRefused ? (
                    <p className="text-danger">
                      {t.currentLogo}: {LIVE_ASSETS_COPY[locale].scanRefused}
                    </p>
                  ) : (
                    // biome-ignore lint/performance/noImgElement: private tenant image served by an authenticated route
                    <img src={`/api/brands/logo/${style.logoAssetId}`} alt={t.currentLogo} className="h-12 w-auto max-w-full" />
                  )}
                  <label className="flex min-h-11 items-center gap-2">
                    <input type="checkbox" name="removeLogo" />
                    {t.removeLogo}
                  </label>
                </div>
              ) : null}
            </div>
            {style.canEdit ? (
              <Button type="submit" className="min-h-11 sm:col-span-2 sm:justify-self-start">
                {t.save}
              </Button>
            ) : (
              <p className="text-sm text-ink-muted sm:col-span-2">{t.readOnly}</p>
            )}
          </fieldset>
        </form>
      ) : null}
    </section>
  )
}
