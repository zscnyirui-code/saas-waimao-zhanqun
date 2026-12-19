import zhCopy from './messages.zh-CN.json'

export default function ComplianceRegistryLoading() {
  return (
    <section
      data-compliance-registry-state="loading"
      aria-busy="true"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
    >
      <div className="flex items-center gap-3 text-xs text-ink-muted">
        <progress aria-label={zhCopy.states.loadingTitle} className="h-2 w-28 accent-brand" />
        <span>{zhCopy.states.loadingTitle}</span>
      </div>
      <div className="space-y-3">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} aria-hidden="true" className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4">
            <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
            <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
            <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
    </section>
  )
}
