'use client'

import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { type EffectivePreferenceView, formatHourClock, type NotificationsMessages, validateQuietHoursWindow } from './notifications-model'

export interface QuietHoursPanelProps {
  readonly copy: NotificationsMessages
  readonly effectivePreference: EffectivePreferenceView | null
  readonly onDirtyChange?: (dirty: boolean) => void
  readonly onQuietHoursMutated: () => void
}

const HOURS = Array.from({ length: 24 }, (_, idx) => idx)

export function QuietHoursPanel({ copy, effectivePreference, onDirtyChange, onQuietHoursMutated }: QuietHoursPanelProps) {
  const t = copy.quietHours
  const endSelectRef = useRef<HTMLSelectElement>(null)

  const [startHour, setStartHour] = useState<number>(22)
  const [endHour, setEndHour] = useState<number>(7)
  const [urgentBypass, setUrgentBypass] = useState<boolean>(true)
  const [dirty, setDirty] = useState(false)
  const [sameHourInvalid, setSameHourInvalid] = useState(false)
  const [submitting, setSubmitting] = useState<'idle' | 'saving' | 'clearing'>('idle')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorState, setErrorState] = useState<{ message: string; needLogin?: boolean } | null>(null)

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  // 当服务端生效免打扰值首次到达且用户尚未编辑草稿时同步起止整点
  useEffect(() => {
    if (dirty || !effectivePreference) return
    if (effectivePreference.quietStartMinute !== null && effectivePreference.quietEndMinute !== null) {
      setStartHour(Math.floor(effectivePreference.quietStartMinute / 60))
      setEndHour(Math.floor(effectivePreference.quietEndMinute / 60))
    }
  }, [dirty, effectivePreference])

  const windowCheck = validateQuietHoursWindow(startHour, endHour)
  const isOvernight = windowCheck.ok && windowCheck.overnight

  const handleSaveQuietHours = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting !== 'idle') return

    const check = validateQuietHoursWindow(startHour, endHour)
    if (!check.ok) {
      setSameHourInvalid(true)
      setStatusMessage(null)
      setErrorState({ message: t.sameHourError })
      endSelectRef.current?.focus()
      return
    }

    setSameHourInvalid(false)
    setErrorState(null)
    setStatusMessage(null)
    setSubmitting('saving')

    try {
      const res = await fetch('/api/notifications/quiet-hours', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: window.location.origin,
        },
        cache: 'no-store',
        body: JSON.stringify({ startHour, endHour }),
      })
      if (res.status === 401) {
        setErrorState({ message: copy.errorUnauthorized, needLogin: true })
        return
      }
      if (res.status === 403) {
        setErrorState({ message: copy.errorForbidden })
        return
      }
      if (!res.ok) {
        setErrorState({ message: copy.errorUnavailable })
        return
      }

      setDirty(false)
      setStatusMessage(t.savedReceipt)
      onQuietHoursMutated()
    } catch {
      setErrorState({ message: copy.errorUnavailable })
    } finally {
      setSubmitting('idle')
    }
  }

  const handleClearQuietHours = async () => {
    if (submitting !== 'idle') return
    setSameHourInvalid(false)
    setErrorState(null)
    setStatusMessage(null)
    setSubmitting('clearing')

    try {
      const res = await fetch('/api/notifications/quiet-hours', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: window.location.origin,
        },
        cache: 'no-store',
        body: JSON.stringify({ startHour: null, endHour: null }),
      })
      if (res.status === 401) {
        setErrorState({ message: copy.errorUnauthorized, needLogin: true })
        return
      }
      if (res.status === 403) {
        setErrorState({ message: copy.errorForbidden })
        return
      }
      if (!res.ok) {
        setErrorState({ message: copy.errorUnavailable })
        return
      }

      setDirty(false)
      setStatusMessage(t.clearedReceipt)
      onQuietHoursMutated()
    } catch {
      setErrorState({ message: copy.errorUnavailable })
    } finally {
      setSubmitting('idle')
    }
  }

  const handleResetDraft = () => {
    setSameHourInvalid(false)
    setErrorState(null)
    setStatusMessage(null)
    if (effectivePreference?.quietStartMinute !== null && effectivePreference?.quietStartMinute !== undefined && effectivePreference.quietEndMinute !== null) {
      setStartHour(Math.floor(effectivePreference.quietStartMinute / 60))
      setEndHour(Math.floor(effectivePreference.quietEndMinute / 60))
    } else {
      setStartHour(22)
      setEndHour(7)
    }
    setDirty(false)
  }

  return (
    <section
      aria-labelledby="quiet-hours-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="quiet-hours-heading" className="type-h2 text-ink">
            {t.heading}
          </h2>
          <p className="text-sm leading-5 text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
          <span>{t.previewLabel}</span>
          <span className="font-mono font-semibold text-ink tabular-nums">
            {formatHourClock(startHour)} – {formatHourClock(endHour)}
          </span>
          {isOvernight ? (
            <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-strong">{t.overnightBadge}</span>
          ) : null}
        </div>
      </div>

      <form onSubmit={handleSaveQuietHours} noValidate className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <label htmlFor="quiet-hours-start" className="block text-sm font-medium text-ink">
              {t.startHourLabel}
            </label>
            <select
              id="quiet-hours-start"
              value={String(startHour)}
              disabled={submitting !== 'idle'}
              onChange={(event) => {
                setStartHour(Number(event.target.value))
                setDirty(true)
                setSameHourInvalid(false)
                setErrorState(null)
                setStatusMessage(null)
              }}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink tabular-nums"
            >
              {HOURS.map((hour) => (
                <option key={hour} value={String(hour)}>
                  {formatHourClock(hour)}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="quiet-hours-end" className="block text-sm font-medium text-ink">
              {t.endHourLabel}
            </label>
            <select
              ref={endSelectRef}
              id="quiet-hours-end"
              value={String(endHour)}
              disabled={submitting !== 'idle'}
              aria-invalid={sameHourInvalid ? 'true' : 'false'}
              aria-describedby={sameHourInvalid ? 'quiet-hours-error' : undefined}
              onChange={(event) => {
                setEndHour(Number(event.target.value))
                setDirty(true)
                setSameHourInvalid(false)
                setErrorState(null)
                setStatusMessage(null)
              }}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink tabular-nums aria-invalid:border-danger"
            >
              {HOURS.map((hour) => (
                <option key={hour} value={String(hour)}>
                  {formatHourClock(hour)}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
            <p className="text-xs font-medium text-ink-muted">{t.timezoneLabel}</p>
            <p className="font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]">{effectivePreference?.timeZone ?? t.timezoneUnset}</p>
            <p className="text-xs leading-4 text-ink-muted">{t.timezoneNote}</p>
          </div>
        </div>

        {/* 紧急询盘升级绕过免打扰开关（满足 min-h-11 与 role="switch"） */}
        <div
          data-slot="switch-field"
          className="flex min-h-11 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p id="quiet-hours-urgent-label" className="text-sm font-medium text-ink">
              {t.urgentBypassLabel}
            </p>
            <p id="quiet-hours-urgent-desc" className="text-xs leading-5 text-ink-muted">
              {t.urgentBypassDescription}
            </p>
          </div>
          <button
            id="quiet-hours-urgent-bypass"
            type="button"
            role="switch"
            aria-checked={urgentBypass}
            aria-labelledby="quiet-hours-urgent-label"
            aria-describedby="quiet-hours-urgent-desc"
            disabled={submitting !== 'idle'}
            onClick={() => setUrgentBypass((prev) => !prev)}
            className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] px-1 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span
              aria-hidden="true"
              className={`inline-flex h-6 w-11 items-center rounded-[var(--radius-pill)] border p-0.5 transition-colors ${
                urgentBypass ? 'border-brand bg-brand' : 'border-line-strong bg-surface-muted'
              }`}
            >
              <span
                className={`block size-4 rounded-full bg-surface shadow-[var(--shadow-card)] transition-transform ${
                  urgentBypass ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </span>
          </button>
        </div>

        {errorState ? (
          <div
            id="quiet-hours-error"
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
          >
            <p>{errorState.message}</p>
            {errorState.needLogin ? (
              <a href="/login" className="mt-2 inline-flex min-h-11 items-center font-medium underline">
                {copy.signInAction}
              </a>
            ) : null}
          </div>
        ) : null}

        {statusMessage ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 text-sm text-ok">
            {statusMessage}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" data-action="save-quiet-hours" disabled={submitting !== 'idle'} className="min-h-11">
            {submitting === 'saving' ? t.savingButton : t.saveButton}
          </Button>
          <Button
            type="button"
            variant="outline"
            data-action="clear-quiet-hours"
            disabled={submitting !== 'idle'}
            onClick={() => void handleClearQuietHours()}
            className="min-h-11"
          >
            {submitting === 'clearing' ? t.clearingButton : t.clearButton}
          </Button>
          {dirty ? (
            <Button type="button" variant="ghost" disabled={submitting !== 'idle'} onClick={handleResetDraft} className="min-h-11">
              {t.resetButton}
            </Button>
          ) : null}
        </div>
      </form>
    </section>
  )
}
