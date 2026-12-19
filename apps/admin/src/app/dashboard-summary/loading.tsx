'use client'

import { useLocale } from 'next-intl'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

const STAT_SKELETON_KEYS = ['s1', 's2', 's3', 's4'] as const
const TODO_SKELETON_KEYS = ['t1', 't2', 't3', 't4', 't5'] as const

export default function DashboardSummaryLoading() {
  const locale = useLocale()
  const copy = locale === 'en' ? enMessages : zhMessages

  return (
    <section
      data-route-state="loading"
      aria-busy="true"
      aria-label={copy.routeState.loadingTitle}
      className="mx-auto w-full min-w-0 max-w-6xl space-y-6 px-4 py-6 md:px-6"
    >
      <progress aria-label={copy.routeState.loadingTitle} className="sr-only" />
      <p role="status" className="sr-only">
        {copy.routeState.loadingTitle}
      </p>

      <div className="space-y-2.5">
        <SkeletonLine className="h-7 w-52 max-w-full motion-reduce:animate-none" />
        <SkeletonLine className="h-4 w-80 max-w-full motion-reduce:animate-none" />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 md:gap-4">
        {STAT_SKELETON_KEYS.map((key) => (
          <SkeletonCard key={key} lines={3} label={copy.routeState.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {TODO_SKELETON_KEYS.map((key) => (
          <SkeletonCard key={key} lines={2} label={copy.routeState.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        ))}
      </div>
    </section>
  )
}
