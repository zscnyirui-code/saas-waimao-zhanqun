/**
 * /join/invite-wire 路由加载骨架（Tokens v2 + MWG accessibility）：
 * 不嵌套重复的 <main> 地标，采用原生 <progress> 播报加载状态，零硬编码色值。
 */
export default function InviteWireLoading() {
  return (
    <div className="flex min-h-dvh w-full max-w-full flex-col overflow-x-clip bg-canvas text-ink" aria-busy="true">
      <div className="h-[66px] bg-sidebar" aria-hidden="true" />
      <section className="mx-auto w-full max-w-2xl flex-1 px-4 py-12 md:px-8">
        <progress className="sr-only" aria-label="Loading invite verification" />
        <div className="space-y-4" aria-hidden="true">
          <div className="h-4 w-36 rounded-[var(--radius-control)] bg-surface-muted" />
          <div className="h-9 w-3/4 rounded-[var(--radius-control)] bg-surface-muted" />
          <div className="h-4 w-full rounded-[var(--radius-control)] bg-surface-muted" />
        </div>
        <div className="mt-6 h-64 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]" aria-hidden="true" />
      </section>
    </div>
  )
}
