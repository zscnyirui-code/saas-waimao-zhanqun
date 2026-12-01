import { getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

async function databaseStatus(): Promise<{ ok: boolean; roles: readonly string[] }> {
  try {
    const db = await getDb()
    await db.asTenant({ tenantId: '00000000-0000-4000-8000-000000000000' }, (tx) => tx.query('SELECT 1'))
    return { ok: true, roles: db.roles }
  } catch (e) {
    console.error('[home] database check failed:', e instanceof Error ? e.message : e)
    return { ok: false, roles: [] }
  }
}

export default async function HomePage() {
  const t = await getTranslations()
  const status = await databaseStatus()
  return (
    <AppShell current="/" title={t('home.title')}>
      {/* 手机端标题已在顶栏显示，这里只给读屏和桌面端 */}
      <h1 className="sr-only md:not-sr-only md:text-xl md:font-semibold">{t('home.title')}</h1>

      <section aria-labelledby="todo-title" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:mt-6">
        <h2 id="todo-title" className="text-base font-semibold">
          {t('home.todoTitle')}
        </h2>
        {/* 待办的数字来自各模块；模块接入之前不显示假数字，只显示空状态（与 Figma EmptyState 一致） */}
        <div className="flex flex-col items-center px-4 py-8 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-ok-soft text-ok">
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <path d="m9 12 2 2 4-4" />
            </svg>
          </span>
          <p className="mt-3 text-sm font-medium text-ink">{t('home.todoEmpty')}</p>
          <p className="mt-1 max-w-xs text-sm text-ink-muted">{t('home.todoEmptyHint')}</p>
        </div>
      </section>

      {/* 技术自检信息：默认收起，摘要行只显示数据库状态 */}
      <details className="group mt-4 rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--radius-card)] px-5 py-4 [&::-webkit-details-marker]:hidden">
          <span className="text-sm font-medium text-ink-muted">{t('status.systemTitle')}</span>
          <span className="flex items-center gap-2">
            <span data-testid="db-status" className={status.ok ? 'rounded-full bg-ok-soft px-2 py-0.5 text-xs text-ok' : 'rounded-full bg-danger-soft px-2 py-0.5 text-xs text-danger'}>
              {t('status.database')} · {status.ok ? t('status.ok') : t('status.down')}
            </span>
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-ink-subtle transition-transform group-open:rotate-180">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
        </summary>
        {/* 窄屏上标签与值上下排列；够宽时左右两列 */}
        <dl className="grid border-t border-line px-5 py-4 grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-y-2">
          <dt className="text-ink-muted">{t('status.roles')}</dt>
          <dd data-testid="db-roles" className="mb-2 sm:mb-0">{status.roles.length ? status.roles.join(', ') : t('common.none')}</dd>
          <dt className="text-ink-muted">{t('status.profile')}</dt>
          <dd className="mb-2 sm:mb-0">{process.env.APP_PROFILE ?? 'local'}</dd>
        </dl>
      </details>
    </AppShell>
  )
}
