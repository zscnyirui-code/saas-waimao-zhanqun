'use client'

import { useLocale } from 'next-intl'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export default function EditorFormDesignerLoading() {
  const locale = useLocale()
  const copy = locale === 'en' ? enMessages : zhMessages

  return (
    <section
      data-route-state="loading"
      aria-busy="true"
      aria-label={copy.routeState.loadingTitle}
      className="mx-auto w-full min-w-0 max-w-6xl space-y-6 px-4 py-6 md:px-6"
    >
      <progress aria-label={copy.routeState.loadingLabel} className="sr-only" />
      <p role="status" className="sr-only">
        {copy.routeState.loadingTitle}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-2.5">
          <SkeletonLine className="h-7 w-56 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-4 w-96 max-w-full motion-reduce:animate-none" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SkeletonLine className="h-11 w-36 rounded-[var(--radius-control)] motion-reduce:animate-none" />
          <SkeletonLine className="h-11 w-36 rounded-[var(--radius-control)] motion-reduce:animate-none" />
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24.375rem)]">
        <div className="min-w-0 space-y-4">
          <SkeletonCard lines={4} label={copy.routeState.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={4} label={copy.routeState.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <SkeletonCard lines={6} label={copy.routeState.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
      </div>
    </section>
  )
}
