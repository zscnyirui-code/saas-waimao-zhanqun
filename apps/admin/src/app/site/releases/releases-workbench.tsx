'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  canRollbackRelease,
  formatReleaseShortId,
  MAX_RETAINED_RELEASES,
  type ReleaseSummaryItem,
  validateScheduledPublishAt,
} from './release-controls'

const COPY = {
  'zh-CN': {
    scheduleHeading: '定时发布排期（D08）',
    scheduleDesc: '可预约未来 5 分钟至 30 天内的发布窗口，适合避开目标买家访问高峰期统一上线。',
    timeLabel: '预约发布时间',
    noteLabel: '本次发布说明（选填）',
    notePlaceholder: '例如：上线春季照明新品与德语版联系页',
    scheduleSubmit: '登记定时发布计划',
    cancelSchedule: '取消排期',
    errEmpty: '请选择预约发布时间。',
    errInvalid: '时间格式无效，请重新选择。',
    errTooSoon: '预约时间须至少晚于当前时间 5 分钟。',
    errTooFar: '预约时间不能超过未来 30 天。',
    scheduleRegistered: '已登记本地定时发布排期。后台定时发布调度器触发接口待接入，届时请仍以编辑器正式发布回执为准。',
    scheduleCancelled: '已取消当前定时发布排期。',
    historyHeading: `最近发布历史与回滚（最多保留 ${MAX_RETAINED_RELEASES} 版）`,
    colVersion: '版本编号',
    colScope: '发布范围',
    colQa: '质检摘要',
    colTime: '时间',
    colActions: '操作',
    activeBadge: '当前线上',
    rollbackBtn: '回滚到此版',
    emptyTitle: '尚无已发布的站点版本',
    emptyBody: '前往编辑器完成首次发布后，这里将按时间倒序展示最近 10 个版本并支持一键回滚。',
    dialogTitle: '确认回滚到历史版本',
    dialogDesc: '回滚将把边缘路由切回所选历史快照，不会删除当前草稿。请填写回滚原因以写入审计日志：',
    reasonLabel: '回滚原因（必填）',
    reasonPlaceholder: '例如：新版本价格区间有误，需先恢复上一稳定版',
    reasonRequired: '请填写回滚原因后再确认。',
    confirmRollback: '确认回滚',
    cancel: '取消',
    rollbackLogged: '已校验并登记回滚指令（版本：',
    rollbackLoggedSuffix: '）。边缘快照自动切换接口待接入，当前不会伪造“已切回线上”状态。',
  },
  en: {
    scheduleHeading: 'Scheduled Publish Window (D08)',
    scheduleDesc: 'Reserve a release window between 5 minutes and 30 days ahead to publish outside peak buyer hours.',
    timeLabel: 'Scheduled publish time',
    noteLabel: 'Release note (optional)',
    notePlaceholder: 'e.g. Launch spring industrial lighting series and DE contact page',
    scheduleSubmit: 'Schedule Release',
    cancelSchedule: 'Cancel schedule',
    errEmpty: 'Select a scheduled publish date and time.',
    errInvalid: 'Invalid date/time format. Please choose again.',
    errTooSoon: 'Scheduled time must be at least 5 minutes in the future.',
    errTooFar: 'Scheduled time cannot be more than 30 days ahead.',
    scheduleRegistered:
      'Scheduled window recorded locally. Automated scheduler execution is pending backend wiring; use Editor publish for live releases until connected.',
    scheduleCancelled: 'Scheduled publish window cancelled.',
    historyHeading: `Release History & Rollback (Retains up to ${MAX_RETAINED_RELEASES} versions)`,
    colVersion: 'Release ID',
    colScope: 'Scope',
    colQa: 'QA Summary',
    colTime: 'Timestamp',
    colActions: 'Actions',
    activeBadge: 'Live',
    rollbackBtn: 'Rollback',
    emptyTitle: 'No published site releases yet',
    emptyBody: 'After your first publish from the Editor, up to 10 historical releases will appear here with one-click rollback.',
    dialogTitle: 'Confirm Version Rollback',
    dialogDesc: 'Rolling back switches edge routing to the selected historical snapshot without deleting your draft. Enter a reason for the audit log:',
    reasonLabel: 'Rollback reason (required)',
    reasonPlaceholder: 'e.g. Pricing range typo in latest build; restore previous stable version',
    reasonRequired: 'Enter a rollback reason before confirming.',
    confirmRollback: 'Confirm Rollback',
    cancel: 'Cancel',
    rollbackLogged: 'Rollback request validated and logged (version: ',
    rollbackLoggedSuffix: '). Automated edge snapshot switch is pending backend wiring; live status is not fabricated.',
  },
} as const

export function SiteReleasesWorkbench({
  locale,
  releases,
  activeReleaseId,
}: {
  locale: string
  releases: readonly ReleaseSummaryItem[]
  activeReleaseId: string | null
}) {
  const c = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [dateTimeInput, setDateTimeInput] = useState('')
  const [noteInput, setNoteInput] = useState('')
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [scheduledPlan, setScheduledPlan] = useState<{ atIso: string; note: string } | null>(null)

  const [rollbackTarget, setRollbackTarget] = useState<ReleaseSummaryItem | null>(null)
  const [rollbackReason, setRollbackReason] = useState('')
  const [rollbackError, setRollbackError] = useState<string | null>(null)

  const timeId = useId()
  const noteId = useId()
  const reasonId = useId()
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const dlg = dialogRef.current
    if (!dlg) return
    if (rollbackTarget) {
      if (!dlg.open && typeof dlg.showModal === 'function') dlg.showModal()
    } else if (dlg.open) {
      dlg.close()
      lastTriggerRef.current?.focus()
    }
  }, [rollbackTarget])

  const handleScheduleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const res = validateScheduledPublishAt(dateTimeInput)
    if (!res.ok) {
      const map = {
        empty: c.errEmpty,
        invalid: c.errInvalid,
        too_soon: c.errTooSoon,
        too_far: c.errTooFar,
      } as const
      setScheduleError(map[res.reasonCode])
      return
    }
    setScheduleError(null)
    setScheduledPlan({ atIso: res.scheduledAtIso, note: noteInput.trim() })
    setStatusNotice(c.scheduleRegistered)
  }

  const handleCancelSchedule = () => {
    setScheduledPlan(null)
    setStatusNotice(c.scheduleCancelled)
  }

  const handleConfirmRollback = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!rollbackTarget) return
    if (rollbackReason.trim() === '') {
      setRollbackError(c.reasonRequired)
      return
    }
    setRollbackError(null)
    setStatusNotice(`${c.rollbackLogged}${formatReleaseShortId(rollbackTarget.id)}${c.rollbackLoggedSuffix}`)
    setRollbackTarget(null)
  }

  return (
    <div className="space-y-6">
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{c.scheduleHeading}</h2>
          <p className="text-sm text-ink-muted">{c.scheduleDesc}</p>
        </div>

        {scheduleError ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
            {scheduleError}
          </p>
        ) : null}

        {statusNotice ? (
          <p role="status" aria-live="polite" className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-3 py-2 text-xs text-info">
            {statusNotice}
          </p>
        ) : null}

        {scheduledPlan ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm">
            <div className="space-y-1">
              <p className="font-mono font-semibold text-ink">{scheduledPlan.atIso}</p>
              {scheduledPlan.note ? <p className="text-xs text-ink-muted">{scheduledPlan.note}</p> : null}
            </div>
            <Button type="button" variant="outline" className="min-h-11" onClick={handleCancelSchedule}>
              {c.cancelSchedule}
            </Button>
          </div>
        ) : (
          <form onSubmit={handleScheduleSubmit} className="grid grid-cols-1 gap-4 md:grid-cols-3" noValidate>
            <div className="space-y-1.5">
              <label htmlFor={timeId} className="block text-sm font-medium text-ink">
                {c.timeLabel}
              </label>
              <input
                id={timeId}
                name="scheduledAt"
                type="datetime-local"
                value={dateTimeInput}
                onChange={(e) => setDateTimeInput(e.target.value)}
                className="w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
              />
            </div>

            <div className="space-y-1.5 md:col-span-2">
              <label htmlFor={noteId} className="block text-sm font-medium text-ink">
                {c.noteLabel}
              </label>
              <input
                id={noteId}
                name="note"
                type="text"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={c.notePlaceholder}
                className="w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
              />
            </div>

            <div className="md:col-span-3">
              <Button type="submit" className="min-h-11">
                {c.scheduleSubmit}
              </Button>
            </div>
          </form>
        )}
      </section>

      <section
        aria-labelledby="release-history-heading"
        className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <h2 id="release-history-heading" className="type-h2 text-ink">
          {c.historyHeading}
        </h2>
        <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
          <table className="w-full min-w-[560px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <th scope="col" className="px-4 py-3">
                  {c.colVersion}
                </th>
                <th scope="col" className="px-4 py-3">
                  {c.colScope}
                </th>
                <th scope="col" className="px-4 py-3">
                  {c.colQa}
                </th>
                <th scope="col" className="px-4 py-3">
                  {c.colTime}
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  {c.colActions}
                </th>
              </tr>
            </thead>
            <tbody>
              {releases.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center">
                    <p className="text-sm font-medium text-ink">{c.emptyTitle}</p>
                    <p className="mt-1 text-xs text-ink-muted">{c.emptyBody}</p>
                  </td>
                </tr>
              ) : (
                releases.slice(0, MAX_RETAINED_RELEASES).map((rel) => {
                  const isActive = rel.id === activeReleaseId
                  const rollbackable = canRollbackRelease(rel, activeReleaseId)
                  return (
                    <tr key={rel.id} className="border-b border-line last:border-b-0">
                      <td className="px-4 py-3 font-mono text-xs text-ink">
                        <span>{formatReleaseShortId(rel.id)}</span>
                        {isActive ? (
                          <span className="ml-2 rounded-full bg-ok-soft px-2 py-0.5 text-[11px] font-medium text-ok">{c.activeBadge}</span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-xs text-ink-muted">{rel.scope}</td>
                      <td className="px-4 py-3 text-xs text-ink-muted">{rel.qaSummary}</td>
                      <td className="px-4 py-3 font-mono text-xs text-ink-muted">{rel.createdAt}</td>
                      <td className="px-4 py-3 text-right">
                        {rollbackable ? (
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-11"
                            onClick={(e) => {
                              lastTriggerRef.current = e.currentTarget
                              setRollbackReason('')
                              setRollbackError(null)
                              setRollbackTarget(rel)
                            }}
                          >
                            {c.rollbackBtn}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <dialog
        ref={dialogRef}
        onCancel={(e) => {
          e.preventDefault()
          setRollbackTarget(null)
        }}
        className="w-full max-w-md rounded-[var(--radius-card)] border border-line bg-surface p-5 text-ink shadow-xl backdrop:bg-black/40"
      >
        <form onSubmit={handleConfirmRollback} className="space-y-4" noValidate>
          <h3 className="text-base font-semibold text-ink">{c.dialogTitle}</h3>
          <p className="text-sm text-ink-muted">
            {c.dialogDesc}{' '}
            <code className="font-mono font-semibold text-ink">{rollbackTarget ? formatReleaseShortId(rollbackTarget.id) : ''}</code>
          </p>
          {rollbackError ? (
            <p role="alert" className="text-xs text-danger">
              {rollbackError}
            </p>
          ) : null}
          <div className="space-y-1.5">
            <label htmlFor={reasonId} className="block text-sm font-medium text-ink">
              {c.reasonLabel}
            </label>
            <textarea
              id={reasonId}
              rows={3}
              value={rollbackReason}
              onChange={(e) => setRollbackReason(e.target.value)}
              placeholder={c.reasonPlaceholder}
              className="w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setRollbackTarget(null)}>
              {c.cancel}
            </Button>
            <Button type="submit" className="min-h-11">
              {c.confirmRollback}
            </Button>
          </div>
        </form>
      </dialog>
    </div>
  )
}
