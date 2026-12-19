/**
 * 官网路由切换加载态骨架（Tokens v2 + mwg: accessibility §1 & §8 / color）：
 * 不使用重复的 `<main>` 地标（避免流式 SSR 与真实页面 `<main id="main">` 冲突），
 * 使用原生 `<progress>` 表达加载进度，顶栏占位采用 Tokens v2 `bg-sidebar`（`var(--color-sidebar)`）。
 */
export default function Loading() {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink" aria-busy="true">
      <div className="h-[66px] bg-sidebar" aria-hidden="true" />
      <section className="mx-auto w-full max-w-6xl flex-1 px-4 py-12 md:px-8">
        <progress className="sr-only" aria-label="Loading page content" />
        <div className="space-y-4">
          <div className="h-4 w-32 rounded-[var(--radius-control)] bg-surface-muted" aria-hidden="true" />
          <div className="h-9 w-2/3 max-w-lg rounded-[var(--radius-control)] bg-surface-muted" aria-hidden="true" />
          <div className="h-4 w-full max-w-2xl rounded-[var(--radius-control)] bg-surface-muted" aria-hidden="true" />
        </div>
        <div className="mt-8 grid gap-4 md:grid-cols-3" aria-hidden="true">
          <div className="h-40 rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]" />
          <div className="h-40 rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]" />
          <div className="h-40 rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]" />
        </div>
      </section>
    </div>
  )
}
