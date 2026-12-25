'use client'

import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  COMMON_IANA_TIMEZONES,
  type EffectivePreferenceSnapshot,
  formatHourClock,
  isValidIanaTimeZone,
  type NotifyPrefsMessages,
  validateQuietHoursDraft,
} from './notify-prefs-model'

export interface QuietHoursEditorPanelProps {
  readonly copy: NotifyPrefsMessages
  readonly effectivePreference: EffectivePreferenceSnapshot | null
  readonly onDirtyChange?: (dirty: boolean) => void
  readonly onQuietHoursMutated: () => Promise<void> | void
}

const HOURS = Array.from({ length: 24 }, (_, idx) => idx)

export function QuietHoursEditorPanel({ copy, effectivePreference, onDirtyChange, onQuietHoursMutated }: QuietHoursEditorPanelProps) {
  const t = copy.quietHours
  const tzSelectRef = useRef<HTMLSelectElement>(null)
  const endSelectRef = useRef<HTMLSelectElement>(null)

  const [timeZone, setTimeZone] = useState<string>('Asia/Shanghai')
  const [startHour, setStartHour] = useState<number>(22)
  const [endHour, setEndHour] = useState<number>(7)
  const [urgentBypass, setUrgentBypass] = useState<boolean>(true)
  const [dirty, setDirty] = useState(false)
  const [metaEdited, setMetaEdited] = useState(false)
  const [zoneEdited, setZoneEdited] = useState(false)
  const [startEdited, setStartEdited] = useState(false)
  const [endEdited, setEndEdited] = useState(false)
  const [bypassEdited, setBypassEdited] = useState(false)
  const [invalidField, setInvalidField] = useState<'endHour' | 'timeZone' | null>(null)
  const [submitting, setSubmitting] = useState<'idle' | 'saving' | 'clearing'>('idle')
  const [receiptState, setReceiptState] = useState<{ kind: 'saved' | 'cleared' | 'degraded'; message: string } | null>(null)
  const [errorState, setErrorState] = useState<{ message: string; needLogin?: boolean } | null>(null)

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    if (!effectivePreference) return
    // Field by field: an edit made before the preferences arrive must not leave defaults in place of the other stored values
    if (effectivePreference.quietStartMinute !== null && effectivePreference.quietEndMinute !== null) {
      if (!startEdited) setStartHour(Math.floor(effectivePreference.quietStartMinute / 60))
      if (!endEdited) setEndHour(Math.floor(effectivePreference.quietEndMinute / 60))
    }
  }, [startEdited, endEdited, effectivePreference])

  useEffect(() => {
    if (zoneEdited || !effectivePreference?.timeZone || !isValidIanaTimeZone(effectivePreference.timeZone)) return
    setTimeZone(effectivePreference.timeZone)
  }, [zoneEdited, effectivePreference])

  const timezoneOptions = useMemo(() => {
    const list: string[] = [...COMMON_IANA_TIMEZONES]
    if (effectivePreference?.timeZone && isValidIanaTimeZone(effectivePreference.timeZone) && !list.includes(effectivePreference.timeZone)) {
      list.unshift(effectivePreference.timeZone)
    }
    if (timeZone && isValidIanaTimeZone(timeZone) && !list.includes(timeZone)) {
      list.unshift(timeZone)
    }
    return list
  }, [effectivePreference?.timeZone, timeZone])

  const draftValidation = validateQuietHoursDraft({ startHour, endHour, timeZone })
  const isOvernight = draftValidation.ok && draftValidation.overnight
  const durationHours = draftValidation.ok ? draftValidation.durationHours : null

  const handleSaveQuietHours = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting !== 'idle') return

    const check = validateQuietHoursDraft({ startHour, endHour, timeZone })
    if (!check.ok) {
      setInvalidField(check.field)
      setReceiptState(null)
      setErrorState({ message: check.reason === 'invalid_timezone' ? t.invalidTimezoneError : t.sameHourError })
      if (check.field === 'timeZone') {
        tzSelectRef.current?.focus()
      } else {
        endSelectRef.current?.focus()
      }
      return
    }

    setInvalidField(null)
    setErrorState(null)
    setReceiptState(null)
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

      if (res.status === 404 || res.status === 501) {
        setReceiptState({ kind: 'degraded', message: t.degradedNotice })
        return
      }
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

      // The zone on screen is the one the member agreed to, so it is stored even when untouched. Without loaded preferences
      // it may be only the default, which must not replace a stored zone.
      let partialMetaDegraded = effectivePreference === null && metaEdited
      let metaRefused: number | null = null
      if (effectivePreference !== null && (metaEdited || effectivePreference.timeZone !== timeZone)) {
        try {
          const metaRes = await fetch('/api/notifications/preferences', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Origin: window.location.origin,
            },
            cache: 'no-store',
            body: JSON.stringify({ timeZone, urgentBypass }),
          })
          if (metaRes.status === 404 || metaRes.status === 501) {
            partialMetaDegraded = true
          } else if (!metaRes.ok) {
            metaRefused = metaRes.status
          }
        } catch {
          partialMetaDegraded = true
        }
      }

      await onQuietHoursMutated()
      if (metaRefused !== null) {
        // The draft stays dirty so that saving again sends the zone again.
        if (metaRefused === 401) setErrorState({ message: copy.errorUnauthorized, needLogin: true })
        else setErrorState({ message: metaRefused === 403 ? copy.errorForbidden : copy.errorUnavailable })
        return
      }
      setDirty(false)
      setMetaEdited(false)
      setZoneEdited(false)
      setStartEdited(false)
      setEndEdited(false)
      setBypassEdited(false)
      setReceiptState({
        kind: 'saved',
        // The preferences route accepts urgentBypass but has nowhere to keep it, so never report that choice as saved.
        message: partialMetaDegraded ? t.savedPartialReceipt : bypassEdited ? t.savedBypassNotStoredReceipt : t.savedReceipt,
      })
    } catch {
      setErrorState({ message: copy.errorUnavailable })
    } finally {
      setSubmitting('idle')
    }
  }

  const handleClearQuietHours = async () => {
    if (submitting !== 'idle') return
    setInvalidField(null)
    setErrorState(null)
    setReceiptState(null)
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

      if (res.status === 404 || res.status === 501) {
        setReceiptState({ kind: 'degraded', message: t.degradedNotice })
        return
      }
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

      await onQuietHoursMutated()
      setDirty(false)
      setMetaEdited(false)
      setZoneEdited(false)
      setStartEdited(false)
      setEndEdited(false)
      setReceiptState({ kind: 'cleared', message: t.clearedReceipt })
    } catch {
      setErrorState({ message: copy.errorUnavailable })
    } finally {
      setSubmitting('idle')
    }
  }

  const handleResetQuietHours = () => {
    if (submitting !== 'idle') return
    setInvalidField(null)
    setErrorState(null)
    setReceiptState(null)
    if (effectivePreference?.quietStartMinute !== null && effectivePreference?.quietStartMinute !== undefined && effectivePreference.quietEndMinute !== null) {
      setStartHour(Math.floor(effectivePreference.quietStartMinute / 60))
      setEndHour(Math.floor(effectivePreference.quietEndMinute / 60))
    } else {
      setStartHour(22)
      setEndHour(7)
    }
    if (effectivePreference?.timeZone && isValidIanaTimeZone(effectivePreference.timeZone)) {
      setTimeZone(effectivePreference.timeZone)
    } else {
      setTimeZone('Asia/Shanghai')
    }
    setUrgentBypass(true)
    setDirty(false)
    setMetaEdited(false)
    setZoneEdited(false)
    setStartEdited(false)
    setEndEdited(false)
  }

  return (
    <section
      aria-labelledby="quiet-hours-editor-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="quiet-hours-editor-heading" className="type-h2 text-ink [overflow-wrap:anywhere]">
            {t.heading}
          </h2>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.subtitle}</p>
        </div>

        <div className="inline-flex flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
          <span>{t.previewPrefix}</span>
          <span className="font-mono font-semibold text-ink tabular-nums">
            {formatHourClock(startHour)} – {formatHourClock(endHour)}
          </span>
          {durationHours !== null ? (
            <span className="text-ink-muted tabular-nums">
              ({durationHours}
              {t.durationSuffix})
            </span>
          ) : null}
          {isOvernight ? (
            <span data-state="quiet-overnight-badge" className="rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-strong">
              {t.overnightBadge}
            </span>
          ) : null}
        </div>
      </div>

      <form aria-labelledby="quiet-hours-editor-heading" noValidate onSubmit={handleSaveQuietHours} className="min-w-0 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="min-w-0 space-y-1.5">
            <label htmlFor="notify-prefs-timezone" className="block text-sm font-medium text-ink">
              {t.timezoneLabel}
            </label>
            <select
              ref={tzSelectRef}
              id="notify-prefs-timezone"
              name="timeZone"
              value={timeZone}
              disabled={submitting !== 'idle'}
              aria-invalid={invalidField === 'timeZone' ? 'true' : 'false'}
              aria-describedby={invalidField === 'timeZone' ? 'notify-prefs-timezone-hint notify-prefs-quiet-error' : 'notify-prefs-timezone-hint'}
              onChange={(event) => {
                setTimeZone(event.target.value)
                setZoneEdited(true)
                setDirty(true)
                setMetaEdited(true)
                setInvalidField(null)
                setErrorState(null)
                setReceiptState(null)
              }}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink aria-invalid:border-danger"
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
            <p id="notify-prefs-timezone-hint" className="text-xs leading-4 text-ink-muted">
              {t.timezoneHint}
            </p>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor="notify-prefs-quiet-start" className="block text-sm font-medium text-ink">
              {t.startHourLabel}
            </label>
            <select
              id="notify-prefs-quiet-start"
              name="startHour"
              value={String(startHour)}
              disabled={submitting !== 'idle'}
              aria-invalid="false"
              onChange={(event) => {
                setStartHour(Number(event.target.value))
                setStartEdited(true)
                setDirty(true)
                setInvalidField(null)
                setErrorState(null)
                setReceiptState(null)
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

          <div className="min-w-0 space-y-1.5">
            <label htmlFor="notify-prefs-quiet-end" className="block text-sm font-medium text-ink">
              {t.endHourLabel}
            </label>
            <select
              ref={endSelectRef}
              id="notify-prefs-quiet-end"
              name="endHour"
              value={String(endHour)}
              disabled={submitting !== 'idle'}
              aria-invalid={invalidField === 'endHour' ? 'true' : 'false'}
              aria-describedby={invalidField === 'endHour' ? 'notify-prefs-quiet-error' : undefined}
              onChange={(event) => {
                setEndHour(Number(event.target.value))
                setEndEdited(true)
                setDirty(true)
                setInvalidField(null)
                setErrorState(null)
                setReceiptState(null)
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
        </div>

        <div
          data-slot="switch-field"
          className="flex min-h-11 min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p id="notify-prefs-urgent-label" className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
              {t.urgentBypassLabel}
            </p>
            <p id="notify-prefs-urgent-desc" className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">
              {t.urgentBypassDescription}
            </p>
          </div>
          <button
            id="notify-prefs-urgent-bypass"
            type="button"
            role="switch"
            data-action="toggle-urgent-bypass"
            aria-checked={urgentBypass}
            aria-labelledby="notify-prefs-urgent-label"
            aria-describedby="notify-prefs-urgent-desc"
            disabled={submitting !== 'idle'}
            onClick={() => {
              setUrgentBypass((prev) => !prev)
              setBypassEdited(true)
              setDirty(true)
              setMetaEdited(true)
              setReceiptState(null)
              setErrorState(null)
            }}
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
            id="notify-prefs-quiet-error"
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

        {receiptState ? (
          <p
            role="status"
            data-state={receiptState.kind === 'saved' ? 'quiet-save-receipt' : receiptState.kind === 'cleared' ? 'quiet-clear-receipt' : 'quiet-save-degraded'}
            className={`rounded-[var(--radius-control)] border px-3.5 py-2.5 text-sm ${
              receiptState.kind === 'degraded' ? 'border-warn/30 bg-warn-soft/50 text-warn' : 'border-ok/25 bg-ok-soft text-ok'
            }`}
          >
            {receiptState.message}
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
            <Button
              type="button"
              variant="ghost"
              data-action="reset-quiet-hours"
              disabled={submitting !== 'idle'}
              onClick={handleResetQuietHours}
              className="min-h-11"
            >
              {t.resetButton}
            </Button>
          ) : null}
        </div>
      </form>
    </section>
  )
}
