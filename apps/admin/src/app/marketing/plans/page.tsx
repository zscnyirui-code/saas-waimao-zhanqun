// /marketing/plans 内容计划（Figma D13）：四周滚动日历（周一起，按 UTC 日期分格）、平台筛选、前后翻周、促销占比；
// 下方是计划设定（各平台每周条数、重点产品、不想谈的话题、不发帖的日期、开通时前 10 条要确认）。
// “重新生成下周”要调模型（经 ai-gateway 的工作流），本任务不接，只显示每周计划的生成状态。
import { ChevronLeft, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, Input, Label, Textarea } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { getPlanSettings, listPlanProducts, marketingCapabilities, PLATFORMS, planCalendar, postsToConfirmCount } from '@/server/marketing'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { planSettingsAction } from '../actions'
import { ActForm } from '../forms'
import { one, PLATFORM_LABEL, POST_TONE, query, type SP } from '../shared'
import { MarketingTabs, PageError } from '../tabs'

export const dynamic = 'force-dynamic'
const DAY = 86_400_000
const shift = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)

export default async function PlansPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await requireSession()
  const sp = await searchParams
  const t = await getTranslations('marketing')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const week = one(sp.week)
  const platform = one(sp.platform)
  const res = await load(async (db) => {
    const [caps, cal, settings, products, toConfirm] = await Promise.all([
      marketingCapabilities(db, session),
      planCalendar(db, session, { weekStart: week, platform }),
      getPlanSettings(db, session),
      listPlanProducts(db, session),
      postsToConfirmCount(db, session),
    ])
    return { caps, cal, settings, products, toConfirm }
  })
  if (!res.ok)
    return (
      <AppShell current="/marketing/plans" title={t('plans.title')}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
        <Link href="/marketing/plans" className="mt-2 inline-block text-sm text-brand">
          {t('reset')}
        </Link>
      </AppShell>
    )
  const { caps, cal, settings, products, toConfirm } = res.data
  const href = (patch: Record<string, string | undefined>) => query({ week, platform, ...patch }, '/marketing/plans')
  const dayFmt = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC' })
  const rangeFmt = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const timeFmt = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
  const weeks = [0, 1, 2, 3].map((w) => cal.days.slice(w * 7, w * 7 + 7))
  const lastDay = cal.days[cal.days.length - 1]?.date ?? cal.weekStart
  const today = new Date().toISOString().slice(0, 10)
  const canEdit = caps.canEditPosts
  const focus = new Set(settings.focusProductIds)

  return (
    <AppShell current="/marketing/plans" title={t('plans.title')}>
      <div className="grid gap-5">
        <header className="grid gap-1">
          <h1 className="text-2xl font-semibold">{t('plans.title')}</h1>
          <p className="text-sm text-ink-muted">{t('plans.subtitle')}</p>
        </header>
        <MarketingTabs current="plans" badge={toConfirm} />

        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href={href({ week: shift(cal.weekStart, -7) })} aria-label={t('plans.prevWeek')}>
              <ChevronLeft aria-hidden="true" size={16} />
            </Link>
          </Button>
          <span className="rounded-full border border-line bg-surface px-3 py-1 text-sm">
            {rangeFmt.format(new Date(`${cal.weekStart}T00:00:00Z`))} – {rangeFmt.format(new Date(`${lastDay}T00:00:00Z`))}
          </span>
          <Button asChild size="sm" variant="outline">
            <Link href={href({ week: shift(cal.weekStart, 7) })} aria-label={t('plans.nextWeek')}>
              <ChevronRight aria-hidden="true" size={16} />
            </Link>
          </Button>
          <nav className="flex flex-wrap gap-1.5" aria-label={t('platformFilter')}>
            {[undefined, ...PLATFORMS].map((p) => (
              <Link
                key={p ?? 'all'}
                href={href({ platform: p })}
                aria-current={platform === p ? 'true' : undefined}
                className={cn(
                  'ui-interactive rounded-full border px-3 py-1 text-xs',
                  platform === p ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:text-ink',
                )}
              >
                {p ? PLATFORM_LABEL[p] : t('allPlatforms')}
              </Link>
            ))}
          </nav>
        </div>

        <p className="text-xs text-ink-subtle">
          {t('plans.utcNote')}
          {cal.promotionalShare !== null ? ` · ${t('plans.promoShare', { pct: Math.round(cal.promotionalShare * 100) })}` : ''}
          {cal.plans.map((p) => ` · ${t('plans.planStatus', { week: p.weekStart, status: t(`planStatus.${p.status}`) })}`).join('')}
        </p>

        {weeks.map((days) => (
          <section key={days[0]?.date} aria-label={t('plans.weekOf', { date: days[0]?.date ?? '' })}>
            <ol className="grid gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line md:grid-cols-7">
              {days.map((d) => (
                <li key={d.date} className={cn('grid min-h-28 content-start gap-1.5 bg-surface p-2', d.date === today && 'bg-brand-soft/40')}>
                  <h2 className="text-xs text-ink-muted">
                    <time dateTime={d.date}>{dayFmt.format(new Date(`${d.date}T00:00:00Z`))}</time>
                  </h2>
                  {d.posts.length === 0 ? (
                    <span className="sr-only">{t('plans.noPosts')}</span>
                  ) : (
                    <ul className="grid gap-1.5">
                      {d.posts.map((p) => (
                        <li key={p.id}>
                          <Link
                            href={`/marketing/posts?tab=${p.status === 'GATE_PASSED' ? 'confirm' : p.status === 'SCHEDULED' ? 'scheduled' : p.status === 'PUBLISHED' ? 'published' : p.status === 'BLOCKED' ? 'blocked' : p.status === 'FAILED' ? 'failed' : 'drafts'}&post=${p.id}`}
                            className="ui-interactive grid gap-1 rounded-[var(--radius-control)] bg-surface-muted p-2 text-xs hover:bg-surface-hover"
                          >
                            <span className="text-ink-muted">
                              {PLATFORM_LABEL[p.platform]} · {timeFmt.format(p.publishAt)}
                            </span>
                            <span className="line-clamp-2 text-ink">{p.topic ?? t('untitled')}</span>
                            <Badge tone={POST_TONE[p.status] ?? 'neutral'} className="justify-self-start">
                              {t(`postStatus.${p.status}`)}
                            </Badge>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          </section>
        ))}

        <Card className="grid gap-4 p-5">
          <h2 className="text-base font-semibold">{t('plans.settings')}</h2>
          {canEdit ? (
            <ActForm action={planSettingsAction} label={t('save')} variant="default" size="default" className="grid gap-4">
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium">{t('plans.weekly')}</legend>
                <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(9rem,1fr))]">
                  {PLATFORMS.map((p) => (
                    <label key={p} htmlFor={`freq-${p}`} className="grid gap-1 text-xs text-ink-muted">
                      {PLATFORM_LABEL[p]}
                      <Input
                        id={`freq-${p}`}
                        type="number"
                        name={`freq_${p}`}
                        min={0}
                        max={21}
                        inputMode="numeric"
                        defaultValue={settings.weeklyFrequency[p] ?? ''}
                        placeholder={t('plans.defaultN', { n: settings.defaults[p] })}
                      />
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium">{t('plans.focus')}</legend>
                <input type="hidden" name="focus" value="" />
                {products.length === 0 ? (
                  <p className="text-xs text-ink-muted">{t('plans.noProducts')}</p>
                ) : (
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {products.map((p) => (
                      <label key={p.id} className="flex items-center gap-1.5 text-sm">
                        <input type="checkbox" name="focus" value={p.id} defaultChecked={focus.has(p.id)} className="size-4 accent-[var(--color-brand)]" />
                        {p.name}
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="grid gap-1">
                  <Label htmlFor="avoidTopics">{t('plans.avoid')}</Label>
                  <Textarea id="avoidTopics" name="avoidTopics" rows={3} defaultValue={settings.avoidTopics.join('\n')} />
                  <p className="text-xs text-ink-subtle">{t('plans.listHint')}</p>
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="blackoutDates">{t('plans.blackout')}</Label>
                  <Textarea id="blackoutDates" name="blackoutDates" rows={3} placeholder="2026-12-25" defaultValue={settings.blackoutDates.join('\n')} />
                  <p className="text-xs text-ink-subtle">{t('plans.dateHint')}</p>
                </div>
              </div>
              {caps.canGrant ? (
                <fieldset className="grid gap-1.5">
                  <legend className="mb-1 text-sm font-medium">{t('plans.confirmMode')}</legend>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="initialConfirmCount"
                      value="10"
                      defaultChecked={settings.initialConfirmCount === 10}
                      className="accent-[var(--color-brand)]"
                    />
                    {t('plans.confirm10')}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="initialConfirmCount"
                      value="0"
                      defaultChecked={settings.initialConfirmCount === 0}
                      className="accent-[var(--color-brand)]"
                    />
                    {t('plans.confirm0')}
                  </label>
                </fieldset>
              ) : null}
            </ActForm>
          ) : (
            <dl className="grid gap-2 text-sm">
              <div>
                <dt className="text-ink-muted">{t('plans.weekly')}</dt>
                <dd>{PLATFORMS.map((p) => `${PLATFORM_LABEL[p]} ${settings.weeklyFrequency[p] ?? settings.defaults[p]}`).join(' · ')}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{t('plans.avoid')}</dt>
                <dd>{settings.avoidTopics.join('、') || '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{t('plans.blackout')}</dt>
                <dd>{settings.blackoutDates.join('、') || '—'}</dd>
              </div>
            </dl>
          )}
        </Card>
      </div>
    </AppShell>
  )
}
