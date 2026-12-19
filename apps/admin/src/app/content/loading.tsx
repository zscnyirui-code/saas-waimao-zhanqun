import en from './messages/content.en.json'

export default function ContentLoading() {
  return (
    <section aria-busy="true" aria-label={en.loadingLabel} className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 md:px-8">
      <progress aria-label={en.loadingLabel} className="sr-only" />
      <div className="space-y-2">
        <div className="h-7 w-48 rounded-[var(--radius-control)] bg-surface-muted animate-pulse motion-reduce:animate-none" />
        <div className="h-4 w-80 max-w-full rounded-[var(--radius-control)] bg-surface-muted animate-pulse motion-reduce:animate-none" />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} aria-hidden="true" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="h-5 w-1/2 rounded bg-surface-muted animate-pulse motion-reduce:animate-none" />
            <div className="h-4 w-1/3 rounded bg-surface-muted animate-pulse motion-reduce:animate-none" />
            <div className="h-4 w-full rounded bg-surface-muted animate-pulse motion-reduce:animate-none" />
            <div className="h-11 w-36 rounded-[var(--radius-control)] bg-surface-muted animate-pulse motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </section>
  )
}
