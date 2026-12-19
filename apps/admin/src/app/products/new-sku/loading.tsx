import en from './messages.en.json'

export default function NewSkuBatchGateLoading() {
  return (
    <section data-route-state="loading" aria-busy="true" aria-label={en.loading.title} className="mx-auto w-full min-w-0 max-w-6xl space-y-6 px-4 py-6 md:px-6">
      <progress aria-label={en.loading.progressLabel} className="sr-only" />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="h-7 w-64 max-w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
          <div className="h-4 w-96 max-w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="h-11 w-32 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
          <div className="h-11 w-32 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div aria-hidden="true" className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="h-5 w-48 animate-pulse rounded bg-surface-muted motion-reduce:animate-none" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="h-11 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
            <div className="h-11 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
            <div className="h-11 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
            <div className="h-11 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
          </div>
        </div>
        <div aria-hidden="true" className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="h-6 w-40 animate-pulse rounded bg-surface-muted motion-reduce:animate-none" />
          <div className="h-16 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
          <div className="h-24 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
        </div>
      </div>
    </section>
  )
}
