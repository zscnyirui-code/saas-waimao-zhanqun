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
    <AppShell current="/">
      <h1 className="text-xl font-semibold">{t('home.title')}</h1>

      <section aria-labelledby="todo-title" className="mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-5">
        <h2 id="todo-title" className="text-base font-medium">
          {t('home.todoTitle')}
        </h2>
        {/* 待办的数字来自各模块；模块接入之前不显示假数字，只显示空状态 */}
        <p className="mt-3 text-sm text-ink-muted">{t('home.todoEmpty')}</p>
      </section>

      <section aria-labelledby="status-title" className="mt-6 rounded-[var(--radius-card)] border border-line bg-surface p-5">
        <h2 id="status-title" className="text-base font-medium">
          {t('status.systemTitle')}
        </h2>
        {/* 窄屏上标签与值上下排列；够宽时左右两列 */}
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-y-2">
          <dt className="text-ink-muted">{t('status.database')}</dt>
          <dd className="mb-2 sm:mb-0">
            <span data-testid="db-status" className={status.ok ? 'rounded bg-ok-soft px-2 py-0.5 text-ok' : 'rounded bg-danger-soft px-2 py-0.5 text-danger'}>
              {status.ok ? t('status.ok') : t('status.down')}
            </span>
          </dd>
          <dt className="text-ink-muted">{t('status.roles')}</dt>
          <dd data-testid="db-roles" className="mb-2 sm:mb-0">{status.roles.length ? status.roles.join(', ') : t('common.none')}</dd>
          <dt className="text-ink-muted">{t('status.profile')}</dt>
          <dd className="mb-2 sm:mb-0">{process.env.APP_PROFILE ?? 'local'}</dd>
        </dl>
      </section>
    </AppShell>
  )
}
