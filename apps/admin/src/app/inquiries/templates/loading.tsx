'use client'

import { useLocale } from 'next-intl'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import en from './workbench-messages.en.json'
import zhCN from './workbench-messages.zh-CN.json'

export default function InquiryReplyTemplatesLoading() {
  const locale = useLocale()
  const copy = (locale === 'en' ? en : zhCN).routeState

  return (
    <section
      data-route-state="loading"
      aria-busy="true"
      aria-label={copy.loadingTitle}
      className="mx-auto w-full min-w-0 max-w-6xl space-y-6 px-4 py-6 md:px-6"
    >
      <progress aria-label={copy.loadingLabel} className="sr-only" />
      <p role="status" className="sr-only">
        {copy.loadingTitle}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-2.5">
          <SkeletonLine className="h-7 w-56 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-4 w-96 max-w-full motion-reduce:animate-none" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SkeletonLine className="h-11 w-36 rounded-[var(--radius-control)] motion-reduce:animate-none" />
          <SkeletonLine className="h-11 w-32 rounded-[var(--radius-control)] motion-reduce:animate-none" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <SkeletonCard lines={2} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={2} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={2} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={2} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
      </div>

      <SkeletonCard lines={3} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <SkeletonCard lines={7} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={5} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
      </div>
    </section>
  )
}
