'use client'

import Link from 'next/link'
// C6-10: the real schedule. The server stores it; the runner publishes it (see server/scheduled-publish*.ts).
import type { ReactNode } from 'react'
import { type FormEvent, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { formatScheduledDisplay } from './release-schedule'
import type { ScheduledPublishItem, ScheduledPublishView } from './scheduled-publish-view'

const COPY = {
  'zh-CN': {
    heading: '定时发布',
    desc: '服务器每分钟检查一次，通常在所选时间后 2 分钟内开始发布。发布的是到点时的草稿内容，不是现在的内容。',
    rules:
      '到点时会做与“发布”按钮相同的质检。质检未通过、协议待确认、站点冻结或停止开关打开时不会发布，并通知所有者。服务器停机错过时间会在恢复后补发一次；超过 24 小时则记为已错过。',
    zone: (tz: string) => `时间按工作区时区 ${tz} 计算。`,
    unavailable: '定时发布执行程序近期没有运行，暂时不能新增或改期。已有排期仍可取消。请直接发布，或联系平台处理。',
    lastRun: (at: string) => `上次运行：${at}`,
    neverRun: '执行程序从未运行。',
    ownerOnly: '只有所有者和管理员可以排期。',
    date: '发布日期',
    time: '发布时间',
    lead: '发布时间至少比现在晚 5 分钟，最多 30 天以内。',
    note: '备注（选填）',
    submit: '确认排期',
    move: '改期',
    saveMove: '保存新时间',
    cancel: '取消排期',
    refresh: '刷新状态',
    empty: '还没有排期。',
    listLabel: '排期列表',
    by: '排期人',
    version: (n: number) => `已发布为 v${n}`,
    status: { PENDING: '待发布', RUNNING: '发布中', PUBLISHED: '已发布', CANCELLED: '已取消', BLOCKED: '未发布', FAILED: '执行失败', MISSED: '已错过' },
    reasons: {
      legal: '需要先确认最新协议',
      quality: '质检未通过',
      forbidden: '排期人已没有发布权限',
      precondition: '网站尚不具备发布条件',
      frozen: '站点已被平台冻结',
      paused: '停止开关已暂停发布',
      workspace_unavailable: '工作区当前不可用',
      missed: '超过预定时间 24 小时仍未执行',
      interrupted: '执行中断，请查看发布历史',
      unknown: '执行失败，请查看发布历史',
    } as Record<string, string>,
    findings: {
      unconfirmed_fact: '页面引用了未确认或已过期的事实，详见下方发布历史里的质检报告',
      withdrawn_while_publishing: '发布过程中有图片或文件被撤回，本次未发布',
    } as Record<string, string>,
    saved: '排期已保存。',
    cancelled: '排期已取消。',
    errors: {
      empty_date: '请选择发布日期。',
      empty_time: '请选择发布时间。',
      invalid_datetime: '日期或时间无效。',
      invalid_timezone: '工作区时区无效，请到设置中修正。',
      past_or_too_soon: '时间必须晚于现在至少 5 分钟。',
      too_far: '最多只能排到 30 天以内。',
      runner_unavailable: '定时发布执行程序近期没有运行，未保存。',
      too_many: '待发布的排期最多 5 个。',
      not_pending: '这条排期已经执行或取消，请刷新。',
      failed: '操作没有成功，请刷新后重试。',
    } as Record<string, string>,
  },
  en: {
    heading: 'Scheduled publish',
    desc: 'The server checks once a minute; publishing normally starts within 2 minutes of the chosen time. What goes out is the draft as it is at that time, not as it is now.',
    rules:
      'The same quality checks as the Publish button run then. If they fail, agreements need accepting, the site is frozen or the stop switch is on, nothing is published and the owner is told. If the server was down it publishes once when it is back; more than 24 hours late it is marked missed.',
    zone: (tz: string) => `Times are in the workspace time zone, ${tz}.`,
    unavailable:
      'The scheduled publish runner has not run recently, so nothing can be scheduled or moved. Existing schedules can still be cancelled. Publish directly, or contact the platform.',
    lastRun: (at: string) => `Last run: ${at}`,
    neverRun: 'The runner has never run.',
    ownerOnly: 'Only an owner or admin can schedule a publish.',
    date: 'Publish date',
    time: 'Publish time',
    lead: 'The time has to be at least 5 minutes from now and no more than 30 days ahead.',
    note: 'Note (optional)',
    submit: 'Schedule publish',
    move: 'Change time',
    saveMove: 'Save new time',
    cancel: 'Cancel schedule',
    refresh: 'Refresh status',
    empty: 'Nothing is scheduled.',
    listLabel: 'Scheduled publishes',
    by: 'Scheduled by',
    version: (n: number) => `Published as v${n}`,
    status: {
      PENDING: 'Waiting',
      RUNNING: 'Publishing',
      PUBLISHED: 'Published',
      CANCELLED: 'Cancelled',
      BLOCKED: 'Not published',
      FAILED: 'Failed',
      MISSED: 'Missed',
    },
    reasons: {
      legal: 'The current agreements have to be accepted first',
      quality: 'The quality checks did not pass',
      forbidden: 'The person who scheduled it may no longer publish',
      precondition: 'The site is not ready to publish',
      frozen: 'The site is frozen by the platform',
      paused: 'The stop switch had paused publishing',
      workspace_unavailable: 'The workspace was not active',
      missed: 'Not run within 24 hours of the chosen time',
      interrupted: 'The run was interrupted; check the release history',
      unknown: 'The run failed; check the release history',
    } as Record<string, string>,
    findings: {
      unconfirmed_fact: 'A page cites a fact that is not confirmed or has expired; see the quality report in the release history below',
      withdrawn_while_publishing: 'A picture or file was withdrawn while publishing, so nothing was published',
    } as Record<string, string>,
    saved: 'Schedule saved.',
    cancelled: 'Schedule cancelled.',
    errors: {
      empty_date: 'Select a publish date.',
      empty_time: 'Select a publish time.',
      invalid_datetime: 'That date or time is not valid.',
      invalid_timezone: 'The workspace time zone is not valid; fix it in settings.',
      past_or_too_soon: 'The time has to be at least 5 minutes from now.',
      too_far: 'The time cannot be more than 30 days ahead.',
      runner_unavailable: 'The runner has not run recently; nothing was saved.',
      too_many: 'At most 5 publishes can be waiting.',
      not_pending: 'That schedule already ran or was cancelled. Refresh the list.',
      failed: 'That did not work. Refresh and try again.',
    } as Record<string, string>,
  },
} as const

const INPUT =
  'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand'

/** yyyy-mm-dd and hh:mm of an instant in the workspace's zone, for pre-filling the move form. */
function wallClock(iso: string, timeZone: string): { date: string; time: string } {
  const text = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso))
  const [date = '', time = ''] = text.split(' ')
  return { date, time }
}

export function ScheduledPublishPanel({
  lang,
  initialView,
  draftNotices,
}: {
  readonly lang: 'zh-CN' | 'en'
  readonly initialView: ScheduledPublishView
  /** what that publish will say, read by the page around this panel */
  readonly draftNotices?: ReactNode
}) {
  const s = COPY[lang]
  const [view, setView] = useState(initialView)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const headingId = useId()
  const canBook = view.canManage && view.runnerAlive
  // set after mounting (the server's clock and zone rendering would differ): ten minutes ahead, on a five-minute step
  const [first, setFirst] = useState<{ date: string; time: string }>()
  useEffect(() => {
    const step = 5 * 60 * 1000
    setFirst(wallClock(new Date(Math.ceil((Date.now() + 2 * step) / step) * step).toISOString(), view.timeZone))
  }, [view.timeZone])

  async function refresh(): Promise<void> {
    const res = await fetch('/api/releases/schedule', { cache: 'no-store' }).catch(() => null)
    if (res?.ok) setView((await res.json()) as ScheduledPublishView)
    else setError(s.errors.failed ?? null)
  }

  async function send(body: Record<string, unknown>, done: string): Promise<boolean> {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch('/api/releases/schedule', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const result = (await res.json().catch(() => null)) as { ok?: boolean; code?: string; view?: ScheduledPublishView } | null
      if (res.ok && result?.ok && result.view) {
        setView(result.view)
        setNotice(done)
        return true
      }
      setError(s.errors[result?.code ?? 'failed'] ?? s.errors.failed ?? null)
      if (result?.code === 'runner_unavailable' || result?.code === 'not_pending') await refresh()
    } catch {
      setError(s.errors.failed ?? null)
    } finally {
      setBusy(false)
    }
    return false
  }

  function submit(event: FormEvent<HTMLFormElement>, body: (data: FormData) => Record<string, unknown>): void {
    event.preventDefault()
    const form = event.currentTarget
    void send(body(new FormData(form)), s.saved).then((ok) => {
      if (ok) form.reset()
    })
  }

  const timeFields = (initial?: { date: string; time: string }) => (
    <>
      <label className="block min-w-0 space-y-1.5 text-sm font-medium text-ink">
        <span className="block">{s.date}</span>
        <input type="date" name="date" required defaultValue={initial?.date} className={INPUT} />
      </label>
      <label className="block min-w-0 space-y-1.5 text-sm font-medium text-ink">
        <span className="block">{s.time}</span>
        <input type="time" name="time" required defaultValue={initial?.time} className={INPUT} />
      </label>
    </>
  )

  const translationText = (detail: string) => {
    const [languages = '', pages = ''] = detail.slice('translation_missing:'.length).split('|')
    const names = new Intl.DisplayNames([lang], { type: 'language' })
    const list = languages
      .split(',')
      .filter((code) => /^[a-z]{2}(-[A-Z]{2})?$/.test(code))
      .map((code) => names.of(code) ?? code)
      .join(lang === 'en' ? ', ' : '、')
    return (
      <>
        {lang === 'en' ? `There is no ${list} translation yet for ${pages}. ` : `这些页面还没有${list}译文：${pages}。`}
        <Link href="/site/languages" className="inline-flex min-h-11 items-center font-semibold underline">
          {lang === 'en' ? 'Translate them under Site → Languages' : '到“网站 → 网站语言”补译文'}
        </Link>
      </>
    )
  }
  const detailText = (reason: string, detail: string) =>
    detail.startsWith('translation_missing:')
      ? translationText(detail)
      : reason === 'quality'
        ? detail
            .split(',')
            .map((code) => s.findings[code] ?? code)
            .join('; ')
        : detail

  const item = (entry: ScheduledPublishItem) => (
    <li key={entry.id} data-scheduled-item={entry.status} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm">
      <p className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-ink tabular-nums">{formatScheduledDisplay(entry.scheduledAt, view.timeZone, lang)}</span>
        <span className="rounded-[var(--radius-pill)] border border-line px-2.5 py-0.5 type-caption text-ink">{s.status[entry.status]}</span>
      </p>
      <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
        {s.by} {entry.scheduledBy}
        {entry.note ? ` · ${entry.note}` : ''}
      </p>
      {entry.versionNumber ? <p className="text-xs text-ink">{s.version(entry.versionNumber)}</p> : null}
      {entry.reasonCode ? (
        <p className="text-xs text-danger [overflow-wrap:anywhere]">
          {s.reasons[entry.reasonCode] ?? s.reasons.unknown}
          {entry.reasonDetail ? <>: {detailText(entry.reasonCode, entry.reasonDetail)}</> : null}
        </p>
      ) : null}
      {entry.status === 'PENDING' && view.canManage ? (
        <div className="flex flex-wrap items-start gap-2">
          {view.runnerAlive ? (
            <details className="min-w-0 flex-1 basis-60">
              <summary className="ui-interactive flex min-h-11 cursor-pointer items-center text-sm font-medium text-brand">{s.move}</summary>
              <form
                className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-2"
                onSubmit={(event) => submit(event, (data) => ({ action: 'move', id: entry.id, date: data.get('date'), time: data.get('time') }))}
              >
                {timeFields(wallClock(entry.scheduledAt, view.timeZone))}
                <Button type="submit" variant="outline" disabled={busy} className="min-h-11 sm:col-span-2 sm:justify-self-start">
                  {s.saveMove}
                </Button>
              </form>
            </details>
          ) : null}
          <Button
            type="button"
            variant="outline"
            data-scheduled-action="cancel"
            disabled={busy}
            className="min-h-11"
            onClick={() => void send({ action: 'cancel', id: entry.id }, s.cancelled)}
          >
            {s.cancel}
          </Button>
        </div>
      ) : null}
    </li>
  )

  return (
    <section
      aria-labelledby={headingId}
      data-scheduled-publish-panel=""
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id={headingId} className="type-h2 text-ink">
          {s.heading}
        </h2>
        <p className="text-xs leading-relaxed text-ink-muted">{s.desc}</p>
        <p className="text-xs leading-relaxed text-ink-muted">{s.rules}</p>
        <p className="text-xs leading-relaxed text-ink">{s.zone(view.timeZone)}</p>
      </div>

      {view.runnerAlive ? null : (
        <p data-runner-unavailable="" className="rounded-[var(--radius-control)] border border-line bg-warn-soft px-3.5 py-2.5 text-sm text-warn">
          {s.unavailable} {view.runnerLastRunAt ? s.lastRun(formatScheduledDisplay(view.runnerLastRunAt, view.timeZone, lang)) : s.neverRun}
        </p>
      )}
      {view.canManage ? null : <p className="text-sm text-ink-muted">{s.ownerOnly}</p>}
      {error ? (
        <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <p role="status" className={notice ? 'text-sm text-ink' : 'sr-only'}>
        {notice}
      </p>

      {canBook ? draftNotices : null}
      {canBook ? (
        <form
          data-scheduled-create=""
          className="grid grid-cols-1 gap-3 md:grid-cols-2"
          onSubmit={(event) =>
            submit(event, (data) => ({ action: 'create', date: data.get('date'), time: data.get('time'), locale: lang, note: String(data.get('note') ?? '') }))
          }
        >
          <div key={first ? 'set' : 'unset'} className="contents">
            {timeFields(first)}
          </div>
          <p className="type-caption text-ink-muted md:col-span-2">{s.lead}</p>
          <label className="block min-w-0 space-y-1.5 text-sm font-medium text-ink md:col-span-2">
            <span className="block">{s.note}</span>
            <input type="text" name="note" maxLength={200} className={INPUT} />
          </label>
          <Button type="submit" disabled={busy} className="min-h-11 md:col-span-2 md:justify-self-start">
            {s.submit}
          </Button>
        </form>
      ) : null}

      <div className="space-y-2">
        <Button type="button" variant="outline" className="min-h-11" onClick={() => void refresh()}>
          {s.refresh}
        </Button>
        {view.items.length === 0 ? (
          <p className="text-sm text-ink-muted">{s.empty}</p>
        ) : (
          <ul aria-label={s.listLabel} className="space-y-2">
            {view.items.map(item)}
          </ul>
        )}
      </div>
    </section>
  )
}
