'use client'

import { useLocale } from 'next-intl'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export default function AssetUploadLoading() {
  const locale = useLocale()
  const copy = (locale === 'en' ? enMessages : zhMessages).loading

  return (
    <section data-route-state="loading" aria-busy="true" aria-label={copy.title} className="mx-auto w-full min-w-0 max-w-5xl space-y-6 px-4 py-6 md:px-6">
      <progress aria-label={copy.progressLabel} className="sr-only" />
      <p role="status" className="sr-only">
        {copy.title}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-2.5">
          <SkeletonLine className="h-7 w-56 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-4 w-80 max-w-full motion-reduce:animate-none" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SkeletonLine className="h-11 w-28 rounded-[var(--radius-control)] motion-reduce:animate-none" />
          <SkeletonLine className="h-11 w-32 rounded-[var(--radius-control)] motion-reduce:animate-none" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <SkeletonCard lines={5} label={copy.progressLabel} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={4} label={copy.progressLabel} className="min-w-0 motion-reduce:animate-none" />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <SkeletonCard lines={3} label={copy.progressLabel} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={3} label={copy.progressLabel} className="min-w-0 motion-reduce:animate-none" />
      </div>
    </section>
  )
}
