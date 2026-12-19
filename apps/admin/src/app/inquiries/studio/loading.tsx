import { getLocale } from 'next-intl/server'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export default async function InquiryStudioLoading() {
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  return (
    <section
      data-route-state="loading"
      data-route-section="inquiries-studio"
      aria-busy="true"
      aria-label={copy.states.loadingTitle}
      className="mx-auto w-full min-w-0 max-w-7xl space-y-6"
    >
      <progress aria-label={copy.states.loadingTitle} className="sr-only" />
      <p role="status" className="sr-only">
        {copy.states.loadingTitle}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-2.5">
          <SkeletonLine className="h-7 w-72 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-4 w-96 max-w-full motion-reduce:animate-none" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SkeletonLine className="h-11 w-32 rounded-[var(--radius-control)] motion-reduce:animate-none" />
          <SkeletonLine className="h-11 w-36 rounded-[var(--radius-control)] motion-reduce:animate-none" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(16rem,20rem)_minmax(0,1.35fr)_minmax(17rem,22rem)]">
        <SkeletonCard lines={6} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={8} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        <SkeletonCard lines={6} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
      </div>
    </section>
  )
}
