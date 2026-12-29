import { isAppError, OPEN_SITE_LOCALES } from '@platform/core'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { readPhoto } from '@/server/photo-publication'
import { requireSession } from '@/server/session'
import en from '../messages.en.json'
import zhCN from '../messages.zh-CN.json'
import { AltForm, PhotoForm } from './photo-form'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  return { title: ((await getLocale()) === 'en' ? en : zhCN).title }
}

export default async function PhotoPage({ params }: { params: Promise<{ assetId: string }> }) {
  const [session, locale, { assetId }] = await Promise.all([requireSession(), getLocale(), params])
  const copy = locale === 'en' ? en : zhCN
  const id = assetId.replaceAll('-', '')
  const photo = await readPhoto(await getDb(), session, id).catch((error: unknown) => {
    if (isAppError(error) && error.code === 'not_found') notFound()
    if (isAppError(error) && error.code === 'forbidden') return null
    throw error
  })

  return (
    <AppShell current="/assets" title={copy.title}>
      <div className="mx-auto w-full min-w-0 max-w-2xl space-y-4 [overflow-wrap:anywhere]">
        <header className="space-y-2">
          <Link href="/assets/direct-upload" className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
            {copy.back}
          </Link>
          <h1 className="type-h1 text-ink">{copy.title}</h1>
        </header>
        {photo === null ? (
          <p className="text-sm text-ink-muted">{copy.noAccess}</p>
        ) : (
          <>
            <p className="text-sm font-medium text-ink">{photo.fileName}</p>
            {/* biome-ignore lint/performance/noImgElement: 素材内容接口需要会话，不走 next/image */}
            <img src={`/api/merchant/assets/${id}/content`} alt={photo.alt[locale] ?? photo.fileName} className="max-h-72 max-w-full" />
            <div data-publication="" className="space-y-1 rounded-[var(--radius-card)] border border-line bg-surface-muted p-3 text-sm text-ink">
              <p className="font-medium">
                {photo.published
                  ? copy.stateOn.replace('{name}', photo.published.by).replace('{date}', photo.published.atIso.slice(0, 16).replace('T', ' ') + ' UTC')
                  : copy.stateOff}
              </p>
              {photo.published ? (
                <p className="tabular-nums">{copy.sizes.replace('{sizes}', photo.renditions.map((r) => `${r.width}×${r.height} ${r.format}`).join(', '))}</p>
              ) : null}
              <p>
                {photo.scanRefused
                  ? copy.scanRefused
                  : photo.nameRefused
                    ? copy.nameRefused
                    : photo.scanPassed
                      ? !photo.isMainPhoto
                        ? copy.scanPassed
                        : photo.published
                          ? copy.mainShown
                          : copy.mainAwaiting
                      : copy.scanPending}
              </p>
            </div>
            {!photo.eligible ? (
              <p className="text-sm text-ink-muted">{copy.notEligible}</p>
            ) : photo.canWrite ? (
              <PhotoForm
                copy={copy}
                locale={locale}
                assetId={id}
                width={photo.width ?? 1}
                height={photo.height ?? 1}
                focalX={photo.focalX}
                focalY={photo.focalY}
                rightsIssues={photo.rightsIssues}
                published={photo.published !== null}
              />
            ) : (
              <p className="text-sm text-ink-muted">{copy.readOnly}</p>
            )}
            <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
              <h2 className="type-h2 text-ink">{copy.altTitle}</h2>
              <p className="text-sm text-ink-muted">{copy.altHint}</p>
              {OPEN_SITE_LOCALES.map((loc) =>
                photo.canWrite ? (
                  <AltForm key={loc} copy={copy} assetId={id} locale={loc} alt={photo.alt[loc] ?? ''} />
                ) : (
                  <p key={loc} className="text-sm">
                    {copy.altLocales[loc]}：{photo.alt[loc] ?? ''}
                  </p>
                ),
              )}
            </section>
          </>
        )}
      </div>
    </AppShell>
  )
}
