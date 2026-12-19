'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import enCopy from './messages/notify-prefs.en.json'
import zhCopy from './messages/notify-prefs.zh-CN.json'

/** 14 项核心可通知领域事件（全部严格对应 @platform/core NOTIFIABLE_EVENTS）。 */
export const NOTIFY_PREF_EVENTS = [
  'inquiry.received',
  'inquiry.unattended',
  'quote.accepted',
  'payment.succeeded',
  'payment.failed',
  'payment.disputed',
  'site.published',
  'site.publish_failed',
  'domain.status_changed',
  'certificate.expiring',
  'wallet.low_balance',
  'wallet.empty',
  'social.account_unhealthy',
  'security.alert',
] as const

export type NotifyPrefEvent = (typeof NOTIFY_PREF_EVENTS)[number]

const HOURS = Array.from({ length: 24 }, (_, idx) => idx)

const minuteSchema = z.number().int().min(0).max(1439).nullable()
const effectiveResponseSchema = z.strictObject({
  preference: z.strictObject({
    channels: z.array(z.string()).nullable(),
    digest: z.boolean().nullable(),
    quietStartMinute: minuteSchema,
    quietEndMinute: minuteSchema,
    timeZone: z
      .string()
      .regex(/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+){0,2}$/)
      .nullable(),
  }),
})

export interface EffectivePreferenceSnapshot {
  channels: readonly string[] | null
  digest: boolean | null
  quietStartMinute: number | null
  quietEndMinute: number | null
  timeZone: string | null
}

/** 校验免打扰起止小时草稿（0-23 且起止不能相同；startHour > endHour 判定为跨夜次日）。 */
export function validateQuietHoursDraft(
  startHour: number,
  endHour: number,
): { ok: true; overnight: boolean } | { ok: false; reason: 'same_hour' | 'out_of_range' } {
  if (!Number.isInteger(startHour) || !Number.isInteger(endHour) || startHour < 0 || startHour > 23 || endHour < 0 || endHour > 23) {
    return { ok: false, reason: 'out_of_range' }
  }
  if (startHour === endHour) {
    return { ok: false, reason: 'same_hour' }
  }
  return { ok: true, overnight: startHour > endHour }
}

/** 将整点小时格式化为 HH:00。 */
export function formatHourClock(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

function formatMinuteClock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

type ErrorKind = 'unauthorized' | 'forbidden' | 'unavailable'

async function fetchEffectivePreference(
  eventType: NotifyPrefEvent,
  signal?: AbortSignal,
): Promise<{ ok: true; preference: EffectivePreferenceSnapshot } | { ok: false; kind: ErrorKind }> {
  try {
    const res = await fetch(`/api/notifications/preferences/effective?eventType=${encodeURIComponent(eventType)}`, {
      method: 'GET',
      cache: 'no-store',
      signal,
    })
    if (res.status === 401) return { ok: false, kind: 'unauthorized' }
    if (res.status === 403) return { ok: false, kind: 'forbidden' }
    if (res.status !== 200) return { ok: false, kind: 'unavailable' }
    const parsed = effectiveResponseSchema.safeParse(await res.json())
    if (!parsed.success) return { ok: false, kind: 'unavailable' }
    return { ok: true, preference: parsed.data.preference }
  } catch {
    return { ok: false, kind: 'unavailable' }
  }
}

/**
 * 个人免打扰编辑器与 14 项通知事件渠道矩阵（Tokens v2 + mwg: forms / accessibility）：
 * - 免打扰写入复用真实 `POST /api/notifications/quiet-hours`（清除发送 `{ startHour: null, endHour: null }`），成功后回读 `effective` 展示生效回执；
 * - 跨夜（`startHour > endHour`）实时标注“次日 / Next day”；`startHour === endHour` 前端校验拦截并聚焦结束时间；
 * - 失败保留草稿 + `role="alert"`；未保存草稿自动注册 `beforeunload` 守卫；
 * - 14 项事件渠道矩阵诚实区分真实生效渠道、待接入保存按钮与未开放渠道（WhatsApp / WeChat / Zalo）。
 */
export function NotifyPrefsEditor({ locale }: { locale: EnabledAdminLocale }) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const endSelectRef = useRef<HTMLSelectElement>(null)
  const eventControllerRef = useRef<AbortController | null>(null)

  const [selectedEvent, setSelectedEvent] = useState<NotifyPrefEvent>('inquiry.received')
  const [startHour, setStartHour] = useState<number>(22)
  const [endHour, setEndHour] = useState<number>(7)
  const [dirty, setDirty] = useState(false)
  const [sameHourInvalid, setSameHourInvalid] = useState(false)

  const [submittingAction, setSubmittingAction] = useState<'idle' | 'saving' | 'clearing'>('idle')
  const [loadingEvent, setLoadingEvent] = useState(false)
  const [effective, setEffective] = useState<EffectivePreferenceSnapshot | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorState, setErrorState] = useState<{ message: string; needLogin?: boolean } | null>(null)

  // 未保存草稿时启用 beforeunload 守卫
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  useEffect(() => () => eventControllerRef.current?.abort(), [])

  const mapError = useCallback(
    (kind: ErrorKind) => {
      if (kind === 'unauthorized') return { message: copy.errorUnauthorized, needLogin: true }
      if (kind === 'forbidden') return { message: copy.errorForbidden, needLogin: false }
      return { message: copy.errorUnavailable, needLogin: false }
    },
    [copy.errorForbidden, copy.errorUnauthorized, copy.errorUnavailable],
  )

  const readEventEffective = useCallback(
    async (eventType: NotifyPrefEvent, syncQuietDraft = false) => {
      eventControllerRef.current?.abort()
      const controller = new AbortController()
      eventControllerRef.current = controller
      setLoadingEvent(true)
      const outcome = await fetchEffectivePreference(eventType, controller.signal)
      if (controller.signal.aborted) return null
      setLoadingEvent(false)
      if (!outcome.ok) {
        setErrorState(mapError(outcome.kind))
        return null
      }
      setEffective(outcome.preference)
      if (syncQuietDraft && outcome.preference.quietStartMinute !== null && outcome.preference.quietEndMinute !== null) {
        setStartHour(Math.floor(outcome.preference.quietStartMinute / 60))
        setEndHour(Math.floor(outcome.preference.quietEndMinute / 60))
      }
      return outcome.preference
    },
    [mapError],
  )

  const handleSelectEvent = async (eventType: NotifyPrefEvent) => {
    setSelectedEvent(eventType)
    setErrorState(null)
    await readEventEffective(eventType, false)
  }

  const handleSaveQuietHours = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submittingAction !== 'idle') return

    const check = validateQuietHoursDraft(startHour, endHour)
    if (!check.ok) {
      setSameHourInvalid(true)
      setStatusMessage(null)
      setErrorState({ message: copy.sameHourError })
      endSelectRef.current?.focus()
      return
    }

    setSameHourInvalid(false)
    setErrorState(null)
    setStatusMessage(null)
    setSubmittingAction('saving')

    try {
      const res = await fetch('/api/notifications/quiet-hours', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ startHour, endHour }),
      })
      if (res.status === 401) {
        setErrorState(mapError('unauthorized'))
        return
      }
      if (res.status === 403) {
        setErrorState(mapError('forbidden'))
        return
      }
      if (!res.ok) {
        setErrorState(mapError('unavailable'))
        return
      }
      // 保存成功后回读 effective 展示真实生效值
      const verified = await readEventEffective(selectedEvent, false)
      if (verified) {
        setDirty(false)
        setStatusMessage(copy.savedReceipt)
      }
    } catch {
      setErrorState(mapError('unavailable'))
    } finally {
      setSubmittingAction('idle')
    }
  }

  const handleClearQuietHours = async () => {
    if (submittingAction !== 'idle') return
    setSameHourInvalid(false)
    setErrorState(null)
    setStatusMessage(null)
    setSubmittingAction('clearing')

    try {
      const res = await fetch('/api/notifications/quiet-hours', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ startHour: null, endHour: null }),
      })
      if (res.status === 401) {
        setErrorState(mapError('unauthorized'))
        return
      }
      if (res.status === 403) {
        setErrorState(mapError('forbidden'))
        return
      }
      if (!res.ok) {
        setErrorState(mapError('unavailable'))
        return
      }
      const verified = await readEventEffective(selectedEvent, false)
      if (verified) {
        setDirty(false)
        setStatusMessage(copy.clearedReceipt)
      }
    } catch {
      setErrorState(mapError('unavailable'))
    } finally {
      setSubmittingAction('idle')
    }
  }

  const handleResetDraft = () => {
    setSameHourInvalid(false)
    setErrorState(null)
    if (
      effective?.quietStartMinute !== null &&
      effective?.quietStartMinute !== undefined &&
      effective?.quietEndMinute !== null &&
      effective?.quietEndMinute !== undefined
    ) {
      setStartHour(Math.floor(effective.quietStartMinute / 60))
      setEndHour(Math.floor(effective.quietEndMinute / 60))
    } else {
      setStartHour(22)
      setEndHour(7)
    }
    setDirty(false)
  }

  const draftCheck = validateQuietHoursDraft(startHour, endHour)
  const isOvernight = draftCheck.ok && draftCheck.overnight
  const effectiveChannels = new Set((effective?.channels ?? []).map((c) => c.toUpperCase()))

  const effectiveQuietText =
    effective?.quietStartMinute !== null &&
    effective?.quietStartMinute !== undefined &&
    effective?.quietEndMinute !== null &&
    effective?.quietEndMinute !== undefined
      ? `${formatMinuteClock(effective.quietStartMinute)} – ${formatMinuteClock(effective.quietEndMinute)}${
          effective.quietEndMinute < effective.quietStartMinute ? ` (${copy.overnightBadge})` : ''
        }`
      : copy.unsetLabel

  const r1Channels = [
    { code: 'IN_APP', label: copy.channelInApp },
    { code: 'WEB_PUSH', label: copy.channelWebPush },
    { code: 'EMAIL', label: copy.channelEmail },
  ] as const

  const r2Channels = [
    { code: 'WHATSAPP', label: copy.channelWhatsapp },
    { code: 'WECHAT', label: copy.channelWechat },
    { code: 'ZALO', label: copy.channelZalo },
  ] as const

  return (
    <div className="mt-3 space-y-5 rounded-[var(--radius-card)] border border-line bg-canvas p-4 md:p-5">
      <div>
        <h3 className="text-base font-semibold text-ink">{copy.sectionTitle}</h3>
        <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.sectionSubtitle}</p>
      </div>

      {/* 免打扰时段编辑器 */}
      <form
        onSubmit={handleSaveQuietHours}
        noValidate
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-ink">{copy.quietHeading}</h4>
          <span className="text-xs text-ink-muted">
            {copy.previewLabel}
            <span className="font-mono font-medium text-ink">
              {formatHourClock(startHour)} – {formatHourClock(endHour)}
            </span>
            {isOvernight ? (
              <span className="ml-1.5 inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-strong">
                {copy.overnightBadge}
              </span>
            ) : null}
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="notify-quiet-start" className="block text-xs font-medium text-ink-muted">
              {copy.startHourLabel}
            </label>
            <select
              id="notify-quiet-start"
              value={String(startHour)}
              disabled={submittingAction !== 'idle'}
              onChange={(event) => {
                setStartHour(Number(event.target.value))
                setDirty(true)
                setSameHourInvalid(false)
                setErrorState(null)
              }}
              className="ui-interactive mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            >
              {HOURS.map((h) => (
                <option key={h} value={String(h)}>
                  {formatHourClock(h)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="notify-quiet-end" className="block text-xs font-medium text-ink-muted">
              {copy.endHourLabel}
            </label>
            <select
              ref={endSelectRef}
              id="notify-quiet-end"
              value={String(endHour)}
              disabled={submittingAction !== 'idle'}
              aria-invalid={sameHourInvalid ? 'true' : 'false'}
              aria-describedby={sameHourInvalid ? 'notify-quiet-error' : undefined}
              onChange={(event) => {
                setEndHour(Number(event.target.value))
                setDirty(true)
                setSameHourInvalid(false)
                setErrorState(null)
              }}
              className="ui-interactive mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink aria-invalid:border-danger"
            >
              {HOURS.map((h) => (
                <option key={h} value={String(h)}>
                  {formatHourClock(h)}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
            <p className="text-xs text-ink-muted">{copy.timezoneLabel}</p>
            <p className="mt-1.5 font-mono text-sm font-medium text-ink [overflow-wrap:anywhere]">{effective?.timeZone ?? copy.timezoneUnset}</p>
          </div>
        </div>

        {dirty ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/50 px-3 py-2 text-xs text-warn">
            <span>{copy.dirtyNotice}</span>
            <Button type="button" variant="outline" size="sm" onClick={handleResetDraft} className="min-h-11">
              {copy.resetDraftButton}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" data-action="save-quiet-hours" disabled={submittingAction !== 'idle'} className="min-h-11">
            {submittingAction === 'saving' ? copy.savingQuietButton : copy.saveQuietButton}
          </Button>
          <Button
            type="button"
            variant="outline"
            data-action="clear-quiet-hours"
            disabled={submittingAction !== 'idle'}
            onClick={() => void handleClearQuietHours()}
            className="min-h-11"
          >
            {submittingAction === 'clearing' ? copy.clearingQuietButton : copy.clearQuietButton}
          </Button>
        </div>

        {errorState ? (
          <div
            id="notify-quiet-error"
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
          >
            <p>{errorState.message}</p>
            {errorState.needLogin ? (
              <a href="/login" className="mt-2 inline-flex min-h-11 items-center font-medium underline">
                {copy.signInLink}
              </a>
            ) : null}
          </div>
        ) : null}

        {statusMessage ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 text-sm text-ok">
            {statusMessage}
          </p>
        ) : null}

        {effective ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="text-xs font-medium text-ink-muted">{copy.effectiveHeading}</p>
            <dl className="mt-2 grid gap-2 sm:grid-cols-3">
              <div>
                <dt className="text-xs text-ink-muted">{copy.effectiveQuietLabel}</dt>
                <dd className="mt-0.5 text-sm font-medium text-ink tabular-nums">{effectiveQuietText}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">{copy.effectiveDigestLabel}</dt>
                <dd className="mt-0.5 text-sm font-medium text-ink">
                  {effective.digest === null ? copy.unsetLabel : effective.digest ? copy.digestOn : copy.digestOff}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">{copy.effectiveChannelsLabel}</dt>
                <dd className="mt-0.5 text-sm font-medium text-ink">
                  {effective.channels && effective.channels.length > 0 ? effective.channels.join(', ') : copy.unsetLabel}
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
      </form>

      {/* 14 项通知事件与渠道矩阵 */}
      <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div>
          <h4 className="text-sm font-semibold text-ink">{copy.eventsHeading}</h4>
          <p className="mt-1 text-xs text-ink-muted">{copy.eventsHint}</p>
        </div>

        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {NOTIFY_PREF_EVENTS.map((eventKey) => {
            const active = selectedEvent === eventKey
            return (
              <Button
                key={eventKey}
                type="button"
                variant={active ? 'default' : 'outline'}
                data-notify-event={eventKey}
                aria-pressed={active}
                disabled={loadingEvent && active}
                onClick={() => void handleSelectEvent(eventKey)}
                className="min-h-11 justify-start whitespace-normal text-left"
              >
                {copy.events[eventKey]}
              </Button>
            )
          })}
        </div>

        {loadingEvent ? (
          <p role="status" className="text-xs text-ink-muted">
            {copy.loadingEvent}
          </p>
        ) : null}

        <div className="space-y-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 className="text-sm font-medium text-ink">
              {copy.channelsHeading} · <span className="text-brand-strong">{copy.events[selectedEvent]}</span>
            </h5>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            {r1Channels.map((ch) => {
              const enabled = effectiveChannels.has(ch.code)
              return (
                <div key={ch.code} className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5">
                  <span className="text-sm font-medium text-ink">{ch.label}</span>
                  <span
                    className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                      enabled ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'
                    }`}
                  >
                    {enabled ? copy.channelActiveBadge : copy.channelInactiveBadge}
                  </span>
                </div>
              )
            })}
            {r2Channels.map((ch) => (
              <div
                key={ch.code}
                aria-disabled="true"
                className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface-muted/60 px-3 py-2.5 opacity-65"
              >
                <span className="text-sm text-ink-muted">{ch.label}</span>
                <span className="rounded-[var(--radius-pill)] bg-surface px-2 py-0.5 text-xs text-ink-muted">{copy.channelR2Unavailable}</span>
              </div>
            ))}
          </div>

          <p className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/50 px-3 py-2 text-xs text-warn">{copy.channelWritePendingNotice}</p>

          <Button type="button" variant="outline" data-action="save-event-channels" disabled className="min-h-11">
            {copy.saveChannelsButton}
          </Button>
        </div>
      </div>
    </div>
  )
}
