import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { AppShell } from '@/components/app-shell'
import { Icon, type IconName } from '@/components/icons'
import { NumberTicker } from '@/components/magicui/number-ticker'
import type { NavIconKey } from '@/components/nav'
import { NavIcon } from '@/components/nav-icons'
import { getDb } from '@/server/db'
import { countUnrepliedInquiries } from '@/server/inquiries'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/**
 * 数据库连通自检：经认证角色（app_auth）开一个空事务，不依赖在册成员。
 * 本机登录进的是演示租户，库里没有对应成员；按成员会话（asTenant + MEMBER）探测在真实库上必然失败。
 */
async function databaseStatus(): Promise<{ ok: boolean; roles: readonly string[] }> {
  try {
    const db = await getDb()
    await db.asAuth({}, (tx) => tx.query('SELECT 1'))
    return { ok: true, roles: db.roles }
  } catch (e) {
    console.error('[home] database check failed:', e instanceof Error ? e.message : e)
    return { ok: false, roles: [] }
  }
}

/** 首页先显示需要人处理的五类事（共用规范 5.4），顺序与 Figma D01、M01 一致。数字来自各模块，接入前显示“待接入”，不放假数字。 */
const TODOS: readonly {
  key: 'unrepliedInquiries' | 'factsToConfirm' | 'postsToConfirm' | 'qaFailures' | 'expiring'
  href: string
  icon: NavIconKey | IconName
  /** 模块接入后在这里给出真实数量；未接入（undefined）显示“待接入” */
  count?: number
}[] = [
  { key: 'unrepliedInquiries', href: '/inquiries', icon: 'inquiries' },
  { key: 'factsToConfirm', href: '/facts', icon: 'facts' },
  { key: 'postsToConfirm', href: '/marketing/posts', icon: 'marketing' },
  { key: 'qaFailures', href: '/site/releases', icon: 'alertTriangle' },
  { key: 'expiring', href: '/settings', icon: 'clock' },
]

const STATS: readonly { key: 'statInquiries' | 'statConversion' | 'statQuoted' | 'statVisitors'; icon: NavIconKey }[] = [
  { key: 'statInquiries', icon: 'inquiries' },
  { key: 'statConversion', icon: 'analytics' },
  { key: 'statQuoted', icon: 'wallet' },
  { key: 'statVisitors', icon: 'site' },
]

function TodoIcon({ name }: { name: NavIconKey | IconName }) {
  return name === 'alertTriangle' || name === 'clock' ? <Icon name={name} size={16} /> : <NavIcon name={name as NavIconKey} />
}

function Card({ labelledBy, className = '', children }: { labelledBy: string; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={labelledBy} className={`rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] ${className}`}>
      {children}
    </section>
  )
}

/** 已接入模块的真实数量；数据库不可用或当前账号不是成员时返回 undefined（显示“待接入”） */
async function connectedCounts(session: { tenantId: string; userId: string }): Promise<Partial<Record<(typeof TODOS)[number]['key'], number>>> {
  try {
    const db = await getDb()
    return { unrepliedInquiries: await countUnrepliedInquiries(db, session) }
  } catch {
    return {}
  }
}

export default async function HomePage() {
  const session = await requireSession()
  const t = await getTranslations()
  const [status, counts] = await Promise.all([databaseStatus(), connectedCounts(session)])

  return (
    <AppShell current="/" title={t('home.title')}>
      {/* 手机端顶栏已显示“首页”，问候语只给桌面端看；读屏仍能读到一级标题 */}
      <div className="sr-only md:not-sr-only">
        <h1 className="text-2xl font-semibold">{t('home.greeting')}</h1>
        <p className="mt-1 text-sm text-ink-muted">{t('home.subtitle')}</p>
      </div>

      {/* 数据卡片：手机两列，桌面四列 */}
      <ul aria-label={t('nav.analytics')} className="grid grid-cols-2 gap-3 md:mt-6 md:grid-cols-4 md:gap-4">
        {STATS.map((s, i) => (
          // 手机端只放前两张（与 Figma M01 一致），桌面端四张
          <li
            key={s.key}
            className={`rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:block md:p-5 ${i >= 2 ? 'hidden' : ''}`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-ink-muted">{t(`home.${s.key}`)}</span>
              <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand-soft text-brand">
                <NavIcon name={s.icon} />
              </span>
            </div>
            <p className="mt-2 text-2xl font-semibold text-ink-subtle md:text-3xl">
              <span aria-hidden="true">—</span>
              <span className="sr-only">{t('common.notConnected')}</span>
            </p>
            <p className="mt-1 text-xs text-ink-subtle">{t('home.statPending')}</p>
          </li>
        ))}
      </ul>

      <div className="mt-4 grid gap-4 md:mt-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card labelledBy="todo-title">
          <div className="flex items-center justify-between gap-3">
            <h2 id="todo-title" className="text-base font-semibold">
              {t('home.todoTitle')}
            </h2>
          </div>
          <ul className="mt-2 divide-y divide-line">
            {TODOS.map((item) => ({ ...item, count: item.count ?? counts[item.key] })).map((item) => (
              <li key={item.key}>
                <Link
                  href={item.href}
                  className="ui-interactive -mx-2 flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] px-2 py-3 hover:bg-surface-hover"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand-soft text-brand"
                  >
                    <TodoIcon name={item.icon} />
                  </span>
                  <span className="min-w-0 flex-1 text-sm font-medium text-ink">{t(`home.${item.key}`)}</span>
                  <span className="shrink-0 text-xs text-ink-subtle">
                    {item.count === undefined ? t('home.countPending') : <NumberTicker value={item.count} />}
                  </span>
                  <Icon name="chevronRight" className="shrink-0 text-ink-subtle" />
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-ink-muted">{t('home.todoEmptyHint')}</p>
        </Card>

        <div className="grid content-start gap-4">
          <Card labelledBy="automation-title">
            <h2 id="automation-title" className="text-base font-semibold">
              {t('home.automationTitle')}
            </h2>
            <p className="mt-3 text-sm text-ink-muted">{t('home.automationOff')}</p>
          </Card>
          <Card labelledBy="site-title">
            <h2 id="site-title" className="text-base font-semibold">
              {t('home.siteTitle')}
            </h2>
            <p className="mt-3 text-sm text-ink-muted">{t('home.siteNotPublished')}</p>
          </Card>
        </div>
      </div>

      <Card labelledBy="recent-title" className="mt-4 md:mt-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id="recent-title" className="text-base font-semibold">
            {t('home.recentInquiries')}
          </h2>
          <Link
            href="/inquiries"
            className="ui-interactive inline-flex items-center gap-1 rounded-[var(--radius-control)] text-sm text-brand hover:text-brand-strong"
          >
            {t('home.openInbox')}
            <Icon name="arrowRight" size={14} />
          </Link>
        </div>
        <div className="flex flex-col items-center px-4 py-8 text-center">
          <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-full bg-ok-soft text-ok">
            <Icon name="check" size={24} />
          </span>
          <p className="mt-3 text-sm font-medium text-ink">{t('home.recentEmpty')}</p>
        </div>
      </Card>

      {/* 技术自检信息：默认收起，摘要行只显示数据库状态 */}
      <details className="group mt-4 rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--radius-card)] px-5 py-4 [&::-webkit-details-marker]:hidden">
          <span className="text-sm font-medium text-ink-muted">{t('status.systemTitle')}</span>
          <span className="flex items-center gap-2">
            <span
              data-testid="db-status"
              className={status.ok ? 'rounded-full bg-ok-soft px-2 py-0.5 text-xs text-ok' : 'rounded-full bg-danger-soft px-2 py-0.5 text-xs text-danger'}
            >
              {t('status.database')} · {status.ok ? t('status.ok') : t('status.down')}
            </span>
            <Icon name="chevronRight" className="rotate-90 text-ink-subtle group-open:-rotate-90" />
          </span>
        </summary>
        {/* 窄屏上标签与值上下排列；够宽时左右两列 */}
        <dl className="grid border-t border-line px-5 py-4 grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-y-2">
          <dt className="text-ink-muted">{t('status.roles')}</dt>
          <dd data-testid="db-roles" className="mb-2 sm:mb-0">
            {status.roles.length ? status.roles.join(', ') : t('common.none')}
          </dd>
          <dt className="text-ink-muted">{t('status.profile')}</dt>
          <dd className="mb-2 sm:mb-0">{process.env.APP_PROFILE || 'local'}</dd>
        </dl>
      </details>
    </AppShell>
  )
}
