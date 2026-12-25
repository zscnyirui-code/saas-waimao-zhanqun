'use client'

// What the accounts, content plan and posts tabs on /marketing show from the workspace's stored rows.
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { MARKETING_POST_STATUSES, type PostStatusKey, pickText, WEEKDAY_HEADERS } from '@/components/desktop/ops-model'
import { DatePicker } from '@/components/ui/date-picker'
import type { ContentPlanSetting } from '@/server/content-plan-setting-pg'
import type { SocialPostBoard } from '@/server/pending-social-posts'
import type { SocialAccountItem } from '@/server/social-accounts-pg'
import type { DraftItem } from '@/server/social-post-drafts-pg'

const PLATFORM_NAMES: Record<string, string> = {
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  LINKEDIN: 'LinkedIn',
  PINTEREST: 'Pinterest',
  YOUTUBE: 'YouTube',
  TIKTOK: 'TikTok',
  X: 'X',
  THREADS: 'Threads',
}

const COPY = {
  'zh-CN': {
    notPosting: '本平台还没有配置发帖服务商：计划和草稿会保存，但不会生成或发布任何帖子。',
    forbidden: '你的角色不能查看内容计划和帖子。请联系工作区所有者。',
    failed: '读取失败，请刷新页面。',
    noPlan: '还没有计划',
    stopped: '计划已停止：每个平台每周 0 条',
    frequency: '每周条数',
    byDefault: '全部按默认频率',
    topics: '不想谈的话题',
    blackouts: '不发帖的日期',
    none: '无',
    weekPickerAria: '选择要查看的那一周',
    weekPickerPlaceholder: '选择日期',
    allChannels: '全部渠道',
    calendarRegionAria: '内容计划七日周历',
    calendarCaption: '所选那一周的草稿计划时间与不发帖日期',
    noPost: '不发帖',
    draftCounts: (d: number, w: number) => `草稿 ${d} · 已撤回 ${w}`,
    latest: '最新草稿',
    noDraft: '还没有草稿。',
    postStatusTabsAria: '帖子状态筛选',
    noPosts: '当前状态下暂无帖子',
    noPostsDesc: '这些状态只统计发往社媒账号的帖子；手写草稿见下方。',
    planned: '计划时间：',
  },
  en: {
    notPosting: 'No publishing provider is configured on this platform: plans and drafts are saved, but no post is generated or published.',
    forbidden: 'Your role cannot view the content plan or posts. Ask a workspace owner.',
    failed: 'Could not load. Reload the page.',
    noPlan: 'No plan yet',
    stopped: 'Plan stopped: 0 posts per week on every platform',
    frequency: 'Posts per week',
    byDefault: 'Default frequency everywhere',
    topics: 'Topics to avoid',
    blackouts: 'Dates without posts',
    none: 'None',
    weekPickerAria: 'Select the week to show',
    weekPickerPlaceholder: 'Select date',
    allChannels: 'All Channels',
    calendarRegionAria: 'Seven-day content plan calendar',
    calendarCaption: 'Planned draft times and dates without posts in the selected week',
    noPost: 'No posts',
    draftCounts: (d: number, w: number) => `Drafts ${d} · Withdrawn ${w}`,
    latest: 'Latest drafts',
    noDraft: 'No draft yet.',
    postStatusTabsAria: 'Post status filter',
    noPosts: 'No posts in this status',
    noPostsDesc: 'These statuses count posts sent to social accounts; drafts you write are listed below.',
    planned: 'Planned: ',
  },
} as const

/** GET the address while `active`; `refused` on 403, `failed` otherwise */
function useStored<T>(url: string, active: boolean) {
  const [state, setState] = useState<{ data?: T; refused?: boolean; failed?: boolean }>({})
  useEffect(() => {
    if (!active) return
    fetch(url, { cache: 'no-store' })
      .then(async (res) => setState(res.ok ? { data: (await res.json()) as T } : res.status === 403 ? { refused: true } : { failed: true }))
      .catch(() => setState({ failed: true }))
  }, [url, active])
  return state
}

/** False only once the server has said this role may not change the stop switch */
export function useMayStopAutomation(active: boolean) {
  return useStored<{ canManage: boolean }>('/api/automation/pause', active).data?.canManage !== false
}

export function useStoredAccounts(active: boolean) {
  return useStored<{ accounts: SocialAccountItem[] }>('/api/merchant/social-accounts', active)
}

const DRAFTS_API = '/api/merchant/social-post-drafts'
type Drafts = { drafts: DraftItem[]; counts: Record<DraftItem['status'], number> }

/** YYYY-MM-DD in this browser's time zone */
const dayOf = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

function weekOf(day: string): string[] {
  const picked = new Date(`${day}T12:00:00`)
  const monday = picked.getDate() - ((picked.getDay() + 6) % 7)
  return WEEKDAY_HEADERS.map((_, i) => {
    const date = new Date(picked)
    date.setDate(monday + i)
    return dayOf(date)
  })
}

type OverviewProps = {
  locale: EnabledAdminLocale
  live: boolean
  /** Called when the server refuses this role the content plan and posts */
  onRefused: () => void
}

export function PlanOverview({ locale, live, onRefused }: OverviewProps) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const plan = useStored<{ setting: ContentPlanSetting | null }>('/api/merchant/content-plan', live)
  const drafts = useStored<Drafts>(DRAFTS_API, live)
  const [picked, setPicked] = useState('')
  const [channel, setChannel] = useState('all')
  useEffect(() => {
    if (plan.refused) onRefused()
  }, [plan.refused, onRefused])

  if (plan.refused) {
    return (
      <p role="alert" className="type-body text-ink-muted">
        {t.forbidden}
      </p>
    )
  }

  const setting = plan.data?.setting
  const frequency = Object.entries(setting?.weeklyFrequency ?? {})
  const stopped = frequency.length === Object.keys(PLATFORM_NAMES).length && frequency.every(([, n]) => n === 0)
  const planned = (drafts.data?.drafts ?? []).filter((d) => d.status === 'DRAFT' && d.plannedAt && (channel === 'all' || d.platform === channel))
  const week = weekOf(picked || dayOf(new Date()))

  return (
    <div className="space-y-4">
      <p className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-2.5 type-body text-warn">{t.notPosting}</p>
      {plan.failed || drafts.failed ? (
        <p role="alert" className="type-body text-danger">
          {t.failed}
        </p>
      ) : null}
      {plan.data ? (
        <section data-plan-summary="" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-5 break-words">
          {!setting ? <p className="type-body-strong text-ink">{t.noPlan}</p> : null}
          {setting && stopped ? <p className="type-body-strong text-ink">{t.stopped}</p> : null}
          {setting ? (
            <dl className="space-y-2 type-body text-ink">
              <div>
                <dt className="type-caption text-ink-muted">{t.frequency}</dt>
                <dd>{frequency.length ? frequency.map(([key, n]) => `${PLATFORM_NAMES[key]} ${n}`).join(' · ') : t.byDefault}</dd>
              </div>
              <div>
                <dt className="type-caption text-ink-muted">{t.topics}</dt>
                <dd>{setting.avoidTopics.join(' · ') || t.none}</dd>
              </div>
              <div>
                <dt className="type-caption text-ink-muted">{t.blackouts}</dt>
                <dd className="tabular-nums">{setting.blackoutDates.join(' · ') || t.none}</dd>
              </div>
            </dl>
          ) : null}
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <DatePicker
          value={picked}
          onChange={setPicked}
          aria-label={t.weekPickerAria}
          placeholder={t.weekPickerPlaceholder}
          weekdays={locale === 'en' ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['一', '二', '三', '四', '五', '六', '日']}
          formatMonthTitle={locale === 'en' ? (y, m) => `${y}-${String(m).padStart(2, '0')}` : (y, m) => `${y} 年 ${m} 月`}
          prevMonthLabel={locale === 'en' ? 'Previous month' : '上个月'}
          nextMonthLabel={locale === 'en' ? 'Next month' : '下个月'}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {['all', ...Object.keys(PLATFORM_NAMES)].map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={channel === key}
              onClick={() => setChannel(key)}
              className={
                channel === key
                  ? 'ui-interactive inline-flex min-h-8 items-center rounded-[var(--radius-pill)] border border-ink bg-ink px-3 py-1 type-caption text-on-brand'
                  : 'ui-interactive inline-flex min-h-8 items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3 py-1 type-caption text-ink hover:bg-surface-hover'
              }
            >
              {PLATFORM_NAMES[key] ?? t.allChannels}
            </button>
          ))}
        </div>
      </div>

      <section aria-label={t.calendarRegionAria} className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface">
        <table className="w-full min-w-[700px] table-fixed border-collapse text-left">
          <caption className="sr-only">{t.calendarCaption}</caption>
          <thead>
            <tr className="border-b border-line bg-surface-muted">
              {WEEKDAY_HEADERS.map((day, i) => (
                <th key={day.en} scope="col" className="border-r border-line px-3 py-2.5 type-caption text-ink-muted last:border-r-0">
                  {pickText(day, locale)} <span className="tabular-nums">{week[i]?.slice(5)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              {week.map((day) => (
                <td key={day} data-day={day} className="border-r border-line px-3 py-3 align-top type-caption break-words text-ink last:border-r-0">
                  {setting?.blackoutDates.includes(day) ? <p className="text-warn">{t.noPost}</p> : null}
                  {planned
                    .filter((d) => dayOf(new Date(d.plannedAt as string)) === day)
                    .map((d) => (
                      <p key={d.id} className="line-clamp-3">
                        {PLATFORM_NAMES[d.platform]}: {d.body}
                      </p>
                    ))}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </section>
    </div>
  )
}

export function PostsOverview({ locale, live, onRefused }: OverviewProps) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const board = useStored<SocialPostBoard>('/api/merchant/social-posts?status=board', live)
  const drafts = useStored<Drafts>(DRAFTS_API, live)
  const [status, setStatus] = useState<PostStatusKey>('pending')
  useEffect(() => {
    if (board.refused) onRefused()
  }, [board.refused, onRefused])

  if (board.refused) {
    return (
      <p role="alert" className="type-body text-ink-muted">
        {t.forbidden}
      </p>
    )
  }

  const posts = (board.data?.posts ?? []).filter((p) => p.bucket === status)
  const latest = (drafts.data?.drafts ?? []).filter((d) => d.status === 'DRAFT').slice(0, 5)

  return (
    <div className="space-y-4">
      {board.failed || drafts.failed ? (
        <p role="alert" className="type-body text-danger">
          {t.failed}
        </p>
      ) : null}
      <div role="tablist" aria-label={t.postStatusTabsAria} className="flex flex-wrap items-center gap-6 border-b border-line">
        {MARKETING_POST_STATUSES.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={status === item.id}
            onClick={() => setStatus(item.id)}
            className={
              status === item.id
                ? 'ui-interactive -mb-px inline-flex min-h-9 items-center gap-1.5 border-b-2 border-brand pb-2.5 type-body-strong text-brand'
                : 'ui-interactive -mb-px inline-flex min-h-9 items-center gap-1.5 border-b-2 border-transparent pb-2.5 type-body text-ink-muted hover:text-ink'
            }
          >
            <span>{pickText(item.label, locale)}</span>
            <span className="tabular-nums type-caption">{board.data?.counts[item.id] ?? '—'}</span>
          </button>
        ))}
      </div>

      <section role="tabpanel" className="rounded-[var(--radius-card)] border border-line bg-surface p-5">
        {posts.length ? (
          <ul className="space-y-3">
            {posts.map((post) => (
              <li key={post.id} className="space-y-1 break-words">
                <p className="type-caption text-ink-muted">
                  {PLATFORM_NAMES[post.platform]} · {new Date(post.publishAt).toLocaleString(locale)}
                </p>
                <p className="type-body text-ink">{post.caption}</p>
                {post.publishedUrl ? (
                  <Link href={post.publishedUrl} className="type-caption break-all text-brand">
                    {post.publishedUrl}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <div className="text-center">
            <p className="type-body-strong text-ink">{t.noPosts}</p>
            <p className="mt-1 type-body text-ink-muted">{t.noPostsDesc}</p>
          </div>
        )}
      </section>

      {drafts.data ? (
        <section data-draft-summary="" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5">
          <p className="type-body-strong text-ink">{t.draftCounts(drafts.data.counts.DRAFT, drafts.data.counts.WITHDRAWN)}</p>
          {latest.length === 0 ? <p className="type-body text-ink-muted">{t.noDraft}</p> : <h2 className="type-h3 text-ink">{t.latest}</h2>}
          <ul className="space-y-3">
            {latest.map((draft) => (
              <li key={draft.id} className="space-y-1 break-words">
                <p className="type-caption text-ink-muted">
                  {PLATFORM_NAMES[draft.platform]}
                  {draft.plannedAt ? ` · ${t.planned}${new Date(draft.plannedAt).toLocaleString(locale)}` : ''}
                </p>
                <p className="type-body whitespace-pre-wrap text-ink">{draft.body}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
