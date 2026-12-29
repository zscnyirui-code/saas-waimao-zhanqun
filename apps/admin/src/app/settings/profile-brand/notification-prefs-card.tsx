'use client'

import { type FormEvent, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  buildNotificationPreferencesPayload,
  deriveNotifyRowFromEffective,
  formatHourLabel,
  type NotifyMatrixRowDraft,
  PROFILE_BRAND_ENDPOINTS,
  PROFILE_IANA_TIMEZONES,
  PROFILE_NOTIFY_CHANNELS,
  PROFILE_NOTIFY_EVENTS,
  type ProfileBrandMessages,
  type ProfileNotifyChannel,
  type ProfileNotifyEventKey,
  parseEffectivePreferencePayload,
  type QuietHoursDraft,
  type SaveLifecycleState,
  toggleNotifyMatrixChannel,
  validateQuietHoursWindow,
} from './profile-brand-model'

export interface NotificationPrefsCardProps {
  readonly copy: ProfileBrandMessages
  readonly rows: readonly NotifyMatrixRowDraft[]
  readonly quietHours: QuietHoursDraft
  readonly onRowsChange: (nextRows: NotifyMatrixRowDraft[]) => void
  readonly onQuietHoursChange: (nextQuiet: QuietHoursDraft) => void
  readonly onForbiddenDetected: () => void
  readonly onAnnounce: (text: string) => void
}

const HOURS = Array.from({ length: 24 }, (_, idx) => idx)

const SELECT_CLASS =
  'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 type-body text-ink disabled:cursor-not-allowed disabled:bg-surface-muted'

export function NotificationPrefsCard({
  copy,
  rows,
  quietHours,
  onRowsChange,
  onQuietHoursChange,
  onForbiddenDetected,
  onAnnounce,
}: NotificationPrefsCardProps) {
  const t = copy.notifications
  const uid = useId()

  const sectionHeadingId = `${uid}-notify-heading`
  const matrixHeadingId = `${uid}-matrix-heading`
  const quietHeadingId = `${uid}-quiet-heading`
  const startHourId = `${uid}-quiet-start`
  const endHourId = `${uid}-quiet-end`
  const tzId = `${uid}-quiet-tz`
  const quietErrId = `${uid}-quiet-error`

  const endSelectRef = useRef<HTMLSelectElement>(null)
  const tzSelectRef = useRef<HTMLSelectElement>(null)
  const matrixLockRef = useRef(false)
  const quietLockRef = useRef(false)

  const [notifySaveState, setNotifySaveState] = useState<SaveLifecycleState>('idle')
  const [notifyUnconnected, setNotifyUnconnected] = useState(false)

  const [quietSaveState, setQuietSaveState] = useState<SaveLifecycleState>('idle')
  const [quietUnconnected, setQuietUnconnected] = useState(false)
  const [quietCleared, setQuietCleared] = useState(false)
  const [clearingBusy, setClearingBusy] = useState(false)
  const [quietErrorReason, setQuietErrorReason] = useState<'same_hour' | 'invalid_timezone' | null>(null)

  const timezoneOptions = useMemo(() => {
    const base: string[] = [...PROFILE_IANA_TIMEZONES]
    if (quietHours.timeZone && !base.includes(quietHours.timeZone)) {
      base.unshift(quietHours.timeZone)
    }
    return base
  }, [quietHours.timeZone])

  const quietCheck = validateQuietHoursWindow(quietHours)
  const isOvernight = quietCheck.ok && quietCheck.overnight

  const readbackEffectiveEvents = async (eventKeys: readonly ProfileNotifyEventKey[]): Promise<'ok' | 'forbidden' | 'failed'> => {
    try {
      const results = await Promise.all(
        eventKeys.map(async (eventKey) => {
          const res = await fetch(`${PROFILE_BRAND_ENDPOINTS.notificationEffective}?eventType=${encodeURIComponent(eventKey)}`, {
            method: 'GET',
            cache: 'no-store',
          })
          if (res.status === 403) return { eventKey, kind: 'forbidden' as const }
          if (!res.ok) return { eventKey, kind: 'failed' as const }
          const parsed = parseEffectivePreferencePayload(await res.json().catch(() => null))
          if (!parsed.ok) return { eventKey, kind: 'failed' as const }
          return { eventKey, kind: 'ok' as const, snapshot: parsed.value }
        }),
      )

      if (results.some((item) => item.kind === 'forbidden')) {
        onForbiddenDetected()
        return 'forbidden'
      }
      if (results.some((item) => item.kind === 'failed')) {
        return 'failed'
      }

      const byEvent = new Map<ProfileNotifyEventKey, NotifyMatrixRowDraft>()
      for (const item of results) {
        if (item.kind === 'ok') {
          byEvent.set(item.eventKey, deriveNotifyRowFromEffective(item.eventKey, item.snapshot))
        }
      }
      if (byEvent.size > 0) {
        const merged = rows.map((row) => byEvent.get(row.eventType) ?? row)
        onRowsChange(merged)
      }
      return 'ok'
    } catch {
      return 'failed'
    }
  }

  const handleToggleChannel = (eventType: ProfileNotifyEventKey, channel: ProfileNotifyChannel) => {
    if (matrixLockRef.current || notifySaveState === 'saving') return
    const nextRows = toggleNotifyMatrixChannel(rows, eventType, channel)
    onRowsChange(nextRows)
    if (notifySaveState === 'saved' || notifySaveState === 'error') {
      setNotifySaveState('idle')
    }
    if (notifyUnconnected) {
      setNotifyUnconnected(false)
    }
  }

  const submitNotifyMatrix = async () => {
    if (matrixLockRef.current || notifySaveState === 'saving') return
    matrixLockRef.current = true
    setNotifyUnconnected(false)
    setNotifySaveState('saving')

    try {
      const payload = buildNotificationPreferencesPayload(rows, quietHours.timeZone)
      const res = await fetch(PROFILE_BRAND_ENDPOINTS.notificationPreferences, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        cache: 'no-store',
        body: JSON.stringify(payload),
      })

      if (res.status === 403) {
        onForbiddenDetected()
        return
      }
      if (res.status === 404 || res.status === 501) {
        setNotifyUnconnected(true)
        setNotifySaveState('error')
        onAnnounce(t.matrix.unconnectedAlert)
        return
      }
      if (!res.ok) {
        setNotifySaveState('error')
        onAnnounce(t.matrix.errorAlert)
        return
      }

      const readback = await readbackEffectiveEvents(PROFILE_NOTIFY_EVENTS)
      if (readback === 'forbidden') return
      setNotifySaveState('saved')
      onAnnounce(t.matrix.savedStatus)
    } catch {
      setNotifySaveState('error')
      onAnnounce(t.matrix.errorAlert)
    } finally {
      matrixLockRef.current = false
    }
  }

  const handleMatrixFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submitNotifyMatrix()
  }

  const updateQuietDraft = (patch: Partial<QuietHoursDraft>) => {
    const next = { ...quietHours, ...patch }
    onQuietHoursChange(next)
    setQuietCleared(false)
    if (quietSaveState === 'saved' || quietSaveState === 'error') {
      setQuietSaveState('idle')
    }
    if (quietUnconnected) {
      setQuietUnconnected(false)
    }
    if (quietErrorReason) {
      const recheck = validateQuietHoursWindow(next)
      if (recheck.ok) {
        setQuietErrorReason(null)
      }
    }
  }

  const submitQuietHours = async () => {
    if (quietLockRef.current || quietSaveState === 'saving' || clearingBusy) return

    const validation = validateQuietHoursWindow(quietHours)
    if (!validation.ok) {
      const reason = validation.reason === 'invalid_timezone' ? 'invalid_timezone' : 'same_hour'
      setQuietErrorReason(reason)
      setQuietSaveState('idle')
      const errMsg = reason === 'invalid_timezone' ? t.quietHours.invalidTimezoneError : t.quietHours.sameHourError
      onAnnounce(errMsg)
      if (reason === 'invalid_timezone') tzSelectRef.current?.focus()
      else endSelectRef.current?.focus()
      return
    }

    setQuietErrorReason(null)
    setQuietUnconnected(false)
    setQuietCleared(false)
    quietLockRef.current = true
    setQuietSaveState('saving')

    try {
      const res = await fetch(PROFILE_BRAND_ENDPOINTS.quietHours, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        cache: 'no-store',
        body: JSON.stringify({
          startHour: quietHours.startHour,
          endHour: quietHours.endHour,
          timeZone: quietHours.timeZone,
        }),
      })

      if (res.status === 403) {
        onForbiddenDetected()
        return
      }
      if (res.status === 404 || res.status === 501) {
        setQuietUnconnected(true)
        setQuietSaveState('error')
        onAnnounce(t.quietHours.unconnectedAlert)
        return
      }
      if (!res.ok) {
        setQuietSaveState('error')
        onAnnounce(t.quietHours.errorAlert)
        return
      }

      const readback = await readbackEffectiveEvents(['inquiry.received'])
      if (readback === 'forbidden') return
      setQuietSaveState('saved')
      onAnnounce(t.quietHours.savedStatus)
    } catch {
      setQuietSaveState('error')
      onAnnounce(t.quietHours.errorAlert)
    } finally {
      quietLockRef.current = false
    }
  }

  const handleQuietFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submitQuietHours()
  }

  const handleClearQuietHours = async () => {
    if (quietLockRef.current || quietSaveState === 'saving' || clearingBusy) return
    setQuietErrorReason(null)
    setQuietUnconnected(false)
    quietLockRef.current = true
    setClearingBusy(true)

    try {
      let res = await fetch(PROFILE_BRAND_ENDPOINTS.quietHours, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })

      if (res.status === 405) {
        res = await fetch(PROFILE_BRAND_ENDPOINTS.quietHours, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          cache: 'no-store',
          body: JSON.stringify({ startHour: null, endHour: null }),
        })
      }

      if (res.status === 403) {
        onForbiddenDetected()
        return
      }
      if (res.status === 404 || res.status === 501) {
        setQuietUnconnected(true)
        setQuietSaveState('error')
        onAnnounce(t.quietHours.unconnectedAlert)
        return
      }
      if (!res.ok) {
        setQuietSaveState('error')
        onAnnounce(t.quietHours.errorAlert)
        return
      }

      const readback = await readbackEffectiveEvents(['inquiry.received'])
      if (readback === 'forbidden') return
      setQuietCleared(true)
      setQuietSaveState('saved')
      onAnnounce(t.quietHours.clearedStatus)
    } catch {
      setQuietSaveState('error')
      onAnnounce(t.quietHours.errorAlert)
    } finally {
      quietLockRef.current = false
      setClearingBusy(false)
    }
  }

  return (
    <section
      data-section="notifications"
      aria-labelledby={sectionHeadingId}
      className="min-w-0 space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="space-y-1">
        <h2 id={sectionHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {t.heading}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
      </div>

      {/* 子表单 A：通知事件 × 渠道矩阵 */}
      <form
        data-subform="notify-matrix"
        data-notify-save-state={notifySaveState}
        data-notify-unconnected={notifyUnconnected ? 'true' : undefined}
        aria-labelledby={matrixHeadingId}
        action={PROFILE_BRAND_ENDPOINTS.notificationPreferences}
        method="POST"
        noValidate
        onSubmit={handleMatrixFormSubmit}
        className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-4"
      >
        <h3 id={matrixHeadingId} className="type-h3 text-ink">
          {t.matrix.subheading}
        </h3>

        <div className="w-full min-w-0 overflow-x-auto">
          <table className="w-full min-w-0 border-collapse text-left">
            <caption className="sr-only">{t.matrix.caption}</caption>
            <thead>
              <tr className="border-b border-line type-caption text-ink-muted">
                <th scope="col" className="break-keep py-2.5 pr-3 font-medium">
                  {t.matrix.eventColumn}
                </th>
                {PROFILE_NOTIFY_CHANNELS.map((channel) => (
                  <th key={channel} scope="col" className="break-keep px-1 py-2.5 font-medium sm:px-2">
                    {t.matrix.channels[channel]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.eventType} className="align-middle">
                  <th scope="row" className="py-2.5 pr-3 type-body-strong text-ink [overflow-wrap:break-word]">
                    {t.matrix.events[row.eventType]}
                  </th>
                  {PROFILE_NOTIFY_CHANNELS.map((channel) => {
                    const boxId = `${uid}-chk-${row.eventType}-${channel}`
                    // In-app delivery is always on and is not a stored choice.
                    const checked = channel === 'IN_APP' ? true : channel === 'WEB_PUSH' ? row.webPush : row.email
                    return (
                      <td key={channel} className="px-1 py-1.5 sm:px-2">
                        <div className="inline-flex min-h-11 items-center gap-1 sm:gap-2">
                          <input
                            id={boxId}
                            name={`${row.eventType}:${channel}`}
                            type="checkbox"
                            data-matrix-checkbox={`${row.eventType}:${channel}`}
                            checked={checked}
                            disabled={channel === 'IN_APP'}
                            onChange={() => handleToggleChannel(row.eventType, channel)}
                            className="size-4 shrink-0 rounded border-line-strong"
                          />
                          <label htmlFor={boxId} className="inline-flex min-h-11 min-w-6 cursor-pointer items-center type-caption text-ink">
                            <span className="max-sm:sr-only">{t.matrix.channels[channel]}</span>
                          </label>
                        </div>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {notifySaveState === 'saved' ? (
          <p
            role="status"
            data-notify-receipt="saved"
            className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 type-body text-ok"
          >
            {t.matrix.savedStatus}
          </p>
        ) : null}

        {notifySaveState === 'error' && notifyUnconnected ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-3.5 py-2.5 type-body text-warn">
            {t.matrix.unconnectedAlert}
          </p>
        ) : null}

        {notifySaveState === 'error' && !notifyUnconnected ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-3.5 py-2.5"
          >
            <p className="type-body text-danger">{t.matrix.errorAlert}</p>
            <Button type="button" variant="outline" data-action="retry-notify-matrix" className="min-h-11" onClick={() => void submitNotifyMatrix()}>
              {copy.common.retryAction}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button
            type="submit"
            data-action="save-notify-matrix"
            disabled={notifySaveState === 'saving'}
            aria-busy={notifySaveState === 'saving' ? 'true' : undefined}
            className="min-h-11 px-4"
          >
            {notifySaveState === 'saving' ? t.matrix.savingAction : t.matrix.saveAction}
          </Button>
        </div>
      </form>

      {/* 子表单 B：个人免打扰时段（独立兄弟 <form>，严禁嵌套 <form>） */}
      <form
        data-subform="quiet-hours"
        data-quiet-save-state={quietSaveState}
        data-quiet-unconnected={quietUnconnected ? 'true' : undefined}
        aria-labelledby={quietHeadingId}
        action={PROFILE_BRAND_ENDPOINTS.quietHours}
        method="POST"
        noValidate
        onSubmit={handleQuietFormSubmit}
        className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <h3 id={quietHeadingId} className="type-h3 text-ink">
              {t.quietHours.subheading}
            </h3>
            <p className="type-caption text-ink-muted">{t.quietHours.helper}</p>
          </div>

          {isOvernight ? (
            <span
              data-quiet-overnight="true"
              className="inline-flex items-center rounded-full border border-brand/30 bg-brand-soft px-3 py-1 type-caption font-medium text-brand"
            >
              {t.quietHours.overnightBadge}
            </span>
          ) : quietCheck.ok ? (
            <span className="inline-flex items-center rounded-full border border-line bg-surface px-3 py-1 type-caption text-ink-muted">
              {t.quietHours.sameDayBadge}
            </span>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={startHourId} className="type-body-strong text-ink">
              {t.quietHours.startHourLabel}
            </label>
            <select
              id={startHourId}
              name="quietStartHour"
              value={String(quietHours.startHour)}
              aria-invalid="false"
              onChange={(event) => updateQuietDraft({ startHour: Number.parseInt(event.target.value, 10) })}
              className={SELECT_CLASS}
            >
              {HOURS.map((hour) => (
                <option key={hour} value={String(hour)}>
                  {formatHourLabel(hour)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={endHourId} className="type-body-strong text-ink">
              {t.quietHours.endHourLabel}
            </label>
            <select
              ref={endSelectRef}
              id={endHourId}
              name="quietEndHour"
              value={String(quietHours.endHour)}
              aria-invalid={quietErrorReason === 'same_hour' ? 'true' : 'false'}
              aria-describedby={quietErrorReason === 'same_hour' ? quietErrId : undefined}
              onChange={(event) => updateQuietDraft({ endHour: Number.parseInt(event.target.value, 10) })}
              className={SELECT_CLASS}
            >
              {HOURS.map((hour) => (
                <option key={hour} value={String(hour)}>
                  {quietHours.startHour > hour ? `${t.quietHours.nextDayPrefix}${formatHourLabel(hour)}` : formatHourLabel(hour)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={tzId} className="type-body-strong text-ink">
              {t.quietHours.timeZoneLabel}
            </label>
            <select
              ref={tzSelectRef}
              id={tzId}
              name="quietTimeZone"
              value={quietHours.timeZone}
              aria-invalid={quietErrorReason === 'invalid_timezone' ? 'true' : 'false'}
              aria-describedby={quietErrorReason === 'invalid_timezone' ? quietErrId : undefined}
              onChange={(event) => updateQuietDraft({ timeZone: event.target.value })}
              className={SELECT_CLASS}
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
        </div>

        {quietCheck.ok ? (
          <p className="type-caption tabular-nums text-ink-muted">
            {t.quietHours.windowPreviewPrefix}
            {formatHourLabel(quietHours.startHour)} – {isOvernight ? t.quietHours.nextDayPrefix : ''}
            {formatHourLabel(quietHours.endHour)} ({quietHours.timeZone})
          </p>
        ) : null}

        {quietErrorReason === 'same_hour' ? (
          <p
            id={quietErrId}
            role="alert"
            data-quiet-same-hour-error="true"
            className="rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-3.5 py-2.5 type-body font-medium text-danger"
          >
            {t.quietHours.sameHourError}
          </p>
        ) : quietErrorReason === 'invalid_timezone' ? (
          <p
            id={quietErrId}
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-3.5 py-2.5 type-body font-medium text-danger"
          >
            {t.quietHours.invalidTimezoneError}
          </p>
        ) : null}

        {quietSaveState === 'saved' && quietCleared ? (
          <p role="status" data-quiet-cleared="true" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 type-body text-ok">
            {t.quietHours.clearedStatus}
          </p>
        ) : quietSaveState === 'saved' ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 type-body text-ok">
            {t.quietHours.savedStatus}
          </p>
        ) : null}

        {quietSaveState === 'error' && quietUnconnected ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-3.5 py-2.5 type-body text-warn">
            {t.quietHours.unconnectedAlert}
          </p>
        ) : quietSaveState === 'error' ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-3.5 py-2.5"
          >
            <p className="type-body text-danger">{t.quietHours.errorAlert}</p>
            <Button type="button" variant="outline" data-action="retry-quiet-hours" className="min-h-11" onClick={() => void submitQuietHours()}>
              {copy.common.retryAction}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button
            type="button"
            variant="outline"
            data-action="clear-quiet-hours"
            disabled={clearingBusy || quietSaveState === 'saving'}
            aria-busy={clearingBusy ? 'true' : undefined}
            className="min-h-11"
            onClick={() => void handleClearQuietHours()}
          >
            {clearingBusy ? t.quietHours.clearingAction : t.quietHours.clearAction}
          </Button>
          <Button
            type="submit"
            data-action="save-quiet-hours"
            disabled={quietSaveState === 'saving' || clearingBusy}
            aria-busy={quietSaveState === 'saving' ? 'true' : undefined}
            className="min-h-11 px-4"
          >
            {quietSaveState === 'saving' ? t.quietHours.savingAction : t.quietHours.saveAction}
          </Button>
        </div>
      </form>
    </section>
  )
}
