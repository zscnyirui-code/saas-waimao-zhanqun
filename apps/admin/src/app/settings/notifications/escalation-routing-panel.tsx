'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import {
  DEFAULT_FALLBACK_CHANNELS,
  type EffectivePreferenceView,
  ESCALATION_RECIPIENT_ROLES,
  type EscalationRecipientRole,
  type FallbackChannelCode,
  formatMinuteClock,
  INSPECTABLE_EFFECTIVE_EVENTS,
  type InquiryEscalationThresholds,
  type InspectableEffectiveEvent,
  moveChannelOrder,
  type NotificationsMessages,
  parseEffectivePreferencePayload,
  parseInquiryEscalationPayload,
  validateEscalationDraft,
} from './notifications-model'

export interface EscalationRoutingPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: NotificationsMessages
  readonly effectiveRefreshToken: number
  readonly onDirtyChange?: (dirty: boolean) => void
  readonly onUnattendedEffectiveChange?: (pref: EffectivePreferenceView | null) => void
}

type ErrorKind = 'unauthorized' | 'forbidden' | 'unavailable'

const escalationPostResultSchema = z.strictObject({
  changed: z.boolean(),
})

export function EscalationRoutingPanel({ copy, effectiveRefreshToken, onDirtyChange, onUnattendedEffectiveChange }: EscalationRoutingPanelProps) {
  const t = copy.escalation
  const remindInputRef = useRef<HTMLInputElement>(null)
  const escalateInputRef = useRef<HTMLInputElement>(null)
  const loadAbortRef = useRef<AbortController | null>(null)
  const effectiveAbortRef = useRef<AbortController | null>(null)

  const [baseline, setBaseline] = useState<InquiryEscalationThresholds | null>(null)
  const [remindDraft, setRemindDraft] = useState('')
  const [escalateDraft, setEscalateDraft] = useState('')
  const [recipientRole, setRecipientRole] = useState<EscalationRecipientRole>('SALES_LEAD')
  const [fallbackChannels, setFallbackChannels] = useState<readonly FallbackChannelCode[]>(DEFAULT_FALLBACK_CHANNELS)

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<ErrorKind | null>(null)
  const [invalidField, setInvalidField] = useState<'remindMinutes' | 'escalateMinutes' | null>(null)
  const [formError, setFormError] = useState<{ message: string; needLogin?: boolean } | null>(null)
  const [statusReceipt, setStatusReceipt] = useState<string | null>(null)

  const [selectedEvent, setSelectedEvent] = useState<InspectableEffectiveEvent>('inquiry.unattended')
  const [effectiveMap, setEffectiveMap] = useState<Partial<Record<InspectableEffectiveEvent, EffectivePreferenceView>>>({})
  const [loadingEffective, setLoadingEffective] = useState(false)
  const [effectiveError, setEffectiveError] = useState<ErrorKind | null>(null)

  const isThresholdsDirty =
    baseline !== null && (remindDraft.trim() !== String(baseline.remindMinutes) || escalateDraft.trim() !== String(baseline.escalateMinutes))

  useEffect(() => {
    onDirtyChange?.(isThresholdsDirty)
  }, [isThresholdsDirty, onDirtyChange])

  const fetchSingleEffective = useCallback(async (eventType: InspectableEffectiveEvent, signal?: AbortSignal) => {
    try {
      const res = await fetch(`/api/notifications/preferences/effective?eventType=${encodeURIComponent(eventType)}`, {
        method: 'GET',
        cache: 'no-store',
        signal,
      })
      if (res.status === 401) return { ok: false as const, kind: 'unauthorized' as const }
      if (res.status === 403) return { ok: false as const, kind: 'forbidden' as const }
      if (res.status !== 200) return { ok: false as const, kind: 'unavailable' as const }
      const parsed = parseEffectivePreferencePayload(await res.json())
      if (!parsed.ok) return { ok: false as const, kind: 'unavailable' as const }
      return { ok: true as const, value: parsed.value }
    } catch {
      return { ok: false as const, kind: 'unavailable' as const }
    }
  }, [])

  const loadEscalationAndEffective = useCallback(async () => {
    loadAbortRef.current?.abort()
    const controller = new AbortController()
    loadAbortRef.current = controller

    setLoading(true)
    setLoadError(null)
    setFormError(null)

    try {
      const [escRes, receivedOutcome, unattendedOutcome] = await Promise.all([
        fetch('/api/notifications/inquiry-escalation', {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetchSingleEffective('inquiry.received', controller.signal),
        fetchSingleEffective('inquiry.unattended', controller.signal),
      ])

      if (controller.signal.aborted) return

      if (escRes.status === 401) {
        setBaseline(null)
        setLoadError('unauthorized')
        return
      }
      if (escRes.status === 403) {
        setBaseline(null)
        setLoadError('forbidden')
        return
      }
      if (escRes.status !== 200) {
        setBaseline(null)
        setLoadError('unavailable')
        return
      }

      const parsedEsc = parseInquiryEscalationPayload(await escRes.json())
      if (!parsedEsc.ok) {
        setBaseline(null)
        setLoadError('unavailable')
        return
      }

      setBaseline(parsedEsc.value)
      setRemindDraft(String(parsedEsc.value.remindMinutes))
      setEscalateDraft(String(parsedEsc.value.escalateMinutes))
      setInvalidField(null)

      const nextMap: Partial<Record<InspectableEffectiveEvent, EffectivePreferenceView>> = {}
      if (receivedOutcome.ok) nextMap['inquiry.received'] = receivedOutcome.value
      if (unattendedOutcome.ok) {
        nextMap['inquiry.unattended'] = unattendedOutcome.value
        onUnattendedEffectiveChange?.(unattendedOutcome.value)
        setEffectiveError(null)
      } else {
        onUnattendedEffectiveChange?.(null)
        setEffectiveError(unattendedOutcome.kind)
      }
      setEffectiveMap((prev) => ({ ...prev, ...nextMap }))
    } catch {
      if (controller.signal.aborted) return
      setBaseline(null)
      setLoadError('unavailable')
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
      }
    }
  }, [fetchSingleEffective, onUnattendedEffectiveChange])

  useEffect(() => {
    void loadEscalationAndEffective()
    return () => {
      loadAbortRef.current?.abort()
      effectiveAbortRef.current?.abort()
    }
  }, [loadEscalationAndEffective])

  // 当免打扰面板更新后同步刷新当前选中的生效偏好与 inquiry.unattended
  useEffect(() => {
    if (effectiveRefreshToken === 0) return
    let cancelled = false
    void (async () => {
      const unattended = await fetchSingleEffective('inquiry.unattended')
      if (cancelled) return
      if (unattended.ok) {
        onUnattendedEffectiveChange?.(unattended.value)
        setEffectiveMap((prev) => ({ ...prev, 'inquiry.unattended': unattended.value }))
        setEffectiveError(null)
      }
      if (selectedEvent !== 'inquiry.unattended') {
        const current = await fetchSingleEffective(selectedEvent)
        if (!cancelled && current.ok) {
          setEffectiveMap((prev) => ({ ...prev, [selectedEvent]: current.value }))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [effectiveRefreshToken, fetchSingleEffective, onUnattendedEffectiveChange, selectedEvent])

  const handleSelectEffectiveEvent = async (eventKey: InspectableEffectiveEvent) => {
    setSelectedEvent(eventKey)
    setEffectiveError(null)
    effectiveAbortRef.current?.abort()
    const controller = new AbortController()
    effectiveAbortRef.current = controller
    setLoadingEffective(true)
    const outcome = await fetchSingleEffective(eventKey, controller.signal)
    if (controller.signal.aborted) return
    setLoadingEffective(false)
    if (!outcome.ok) {
      setEffectiveError(outcome.kind)
      return
    }
    setEffectiveMap((prev) => ({ ...prev, [eventKey]: outcome.value }))
    if (eventKey === 'inquiry.unattended') {
      onUnattendedEffectiveChange?.(outcome.value)
    }
  }

  const handleSubmitEscalation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return

    setStatusReceipt(null)
    const check = validateEscalationDraft(remindDraft, escalateDraft)
    if (!check.ok) {
      setInvalidField(check.field)
      const message =
        check.reason === 'invalid_remind' ? t.errorInvalidRemind : check.reason === 'invalid_escalate' ? t.errorInvalidEscalate : t.errorEscalateBeforeRemind
      setFormError({ message })
      if (check.field === 'remindMinutes') {
        remindInputRef.current?.focus()
      } else {
        escalateInputRef.current?.focus()
      }
      return
    }

    setInvalidField(null)
    setFormError(null)
    setSaving(true)

    try {
      const postRes = await fetch('/api/notifications/inquiry-escalation', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: window.location.origin,
        },
        cache: 'no-store',
        body: JSON.stringify(check.value),
      })

      if (postRes.status === 401) {
        setFormError({ message: copy.errorUnauthorized, needLogin: true })
        return
      }
      if (postRes.status === 403) {
        setFormError({ message: t.errorForbiddenSave })
        return
      }
      if (!postRes.ok) {
        // Server rejects escalation earlier than the reminder (owner-approved 2026-12-28).
        const reason = postRes.status === 400 ? ((await postRes.json().catch(() => null)) as { reason?: unknown } | null)?.reason : undefined
        setFormError({ message: reason === 'escalate_before_remind' ? t.errorEscalateBeforeRemind : copy.errorUnavailable })
        return
      }

      const postParsed = escalationPostResultSchema.safeParse(await postRes.json())
      if (!postParsed.success) {
        setFormError({ message: copy.errorUnavailable })
        return
      }

      const readbackRes = await fetch('/api/notifications/inquiry-escalation', {
        method: 'GET',
        cache: 'no-store',
      })
      if (readbackRes.status === 401) {
        setFormError({ message: copy.errorUnauthorized, needLogin: true })
        return
      }
      if (!readbackRes.ok) {
        setFormError({ message: copy.errorUnavailable })
        return
      }
      const readbackParsed = parseInquiryEscalationPayload(await readbackRes.json())
      if (!readbackParsed.ok) {
        setFormError({ message: copy.errorUnavailable })
        return
      }

      setBaseline(readbackParsed.value)
      setRemindDraft(String(readbackParsed.value.remindMinutes))
      setEscalateDraft(String(readbackParsed.value.escalateMinutes))
      setStatusReceipt(postParsed.data.changed ? t.savedReceipt : t.unchangedReceipt)
    } catch {
      setFormError({ message: copy.errorUnavailable })
    } finally {
      setSaving(false)
    }
  }

  const handleResetThresholds = () => {
    if (!baseline) return
    setRemindDraft(String(baseline.remindMinutes))
    setEscalateDraft(String(baseline.escalateMinutes))
    setInvalidField(null)
    setFormError(null)
    setStatusReceipt(null)
  }

  const activeEffective = effectiveMap[selectedEvent] ?? null
  const formatChannelName = (rawChannel: string): string => {
    const upper = rawChannel.toUpperCase() as keyof typeof t.channels
    return t.channels[upper] ?? rawChannel
  }

  const formatEffectiveQuiet = (pref: EffectivePreferenceView): string => {
    if (pref.quietStartMinute === null || pref.quietEndMinute === null) return t.unsetValue
    const overnight = pref.quietEndMinute < pref.quietStartMinute ? ` (${copy.quietHours.overnightBadge})` : ''
    return `${formatMinuteClock(pref.quietStartMinute)} – ${formatMinuteClock(pref.quietEndMinute)}${overnight}`
  }

  const loadErrorMessage = loadError === 'unauthorized' ? copy.errorUnauthorized : loadError === 'forbidden' ? copy.errorForbidden : copy.errorUnavailable

  return (
    <section
      aria-labelledby="escalation-routing-heading"
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="escalation-routing-heading" className="type-h2 text-ink">
            {t.heading}
          </h2>
          <p className="text-sm leading-5 text-ink-muted">{t.subtitle}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          data-action="reload-escalation"
          disabled={loading || saving}
          onClick={() => void loadEscalationAndEffective()}
          className="min-h-11"
        >
          {t.reloadButton}
        </Button>
      </div>

      {loading ? (
        <div role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
          {t.loadingStatus}
        </div>
      ) : loadError ? (
        <div role="alert" className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
          <p>{loadErrorMessage}</p>
          {loadError === 'unauthorized' ? (
            <a href="/login" className="inline-flex min-h-11 items-center font-medium underline">
              {copy.signInAction}
            </a>
          ) : null}
        </div>
      ) : (
        <form onSubmit={handleSubmitEscalation} noValidate className="space-y-4">
          <p className="text-xs text-ink-muted">{t.permissionHint}</p>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="escalation-remind-minutes" className="block text-sm font-medium text-ink">
                {t.remindMinutesLabel}
              </label>
              <p id="escalation-remind-hint" className="text-xs leading-5 text-ink-muted">
                {t.remindMinutesHint}
              </p>
              <input
                ref={remindInputRef}
                id="escalation-remind-minutes"
                name="remindMinutes"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                disabled={saving}
                value={remindDraft}
                aria-invalid={invalidField === 'remindMinutes' ? 'true' : 'false'}
                aria-describedby={invalidField === 'remindMinutes' ? 'escalation-remind-hint escalation-form-error' : 'escalation-remind-hint'}
                onChange={(event) => {
                  setRemindDraft(event.target.value)
                  if (invalidField === 'remindMinutes') setInvalidField(null)
                  setFormError(null)
                  setStatusReceipt(null)
                }}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink tabular-nums aria-invalid:border-danger"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="escalation-escalate-minutes" className="block text-sm font-medium text-ink">
                {t.escalateMinutesLabel}
              </label>
              <p id="escalation-escalate-hint" className="text-xs leading-5 text-ink-muted">
                {t.escalateMinutesHint}
              </p>
              <input
                ref={escalateInputRef}
                id="escalation-escalate-minutes"
                name="escalateMinutes"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                disabled={saving}
                value={escalateDraft}
                aria-invalid={invalidField === 'escalateMinutes' ? 'true' : 'false'}
                aria-describedby={invalidField === 'escalateMinutes' ? 'escalation-escalate-hint escalation-form-error' : 'escalation-escalate-hint'}
                onChange={(event) => {
                  setEscalateDraft(event.target.value)
                  if (invalidField === 'escalateMinutes') setInvalidField(null)
                  setFormError(null)
                  setStatusReceipt(null)
                }}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink tabular-nums aria-invalid:border-danger"
              />
            </div>
          </div>

          {/* 升级接收角色与免鼠标键盘可达的渠道回退优先级 */}
          <div className="grid gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="escalation-recipient-role" className="block text-sm font-medium text-ink">
                {t.recipientRoleLabel}
              </label>
              <select
                id="escalation-recipient-role"
                value={recipientRole}
                disabled={saving}
                onChange={(event) => setRecipientRole(event.target.value as EscalationRecipientRole)}
                className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                {ESCALATION_RECIPIENT_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {t.recipientRoles[role]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <div>
                <h3 className="text-sm font-medium text-ink">{t.fallbackOrderHeading}</h3>
                <p className="text-xs text-ink-muted">{t.fallbackOrderHint}</p>
              </div>
              <ol className="space-y-2">
                {fallbackChannels.map((channelCode, index) => {
                  const channelLabel = t.channels[channelCode]
                  return (
                    <li
                      key={channelCode}
                      data-slot="fallback-channel-row"
                      data-channel={channelCode}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2"
                    >
                      <span className="text-sm font-medium text-ink">
                        <span className="mr-2 inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand-strong">
                          {t.priorityPrefix} {index + 1}
                        </span>
                        {channelLabel}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-action="move-channel-up"
                          disabled={index === 0}
                          aria-label={`${t.moveUpButton} ${channelLabel}`}
                          onClick={() => setFallbackChannels((prev) => moveChannelOrder(prev, index, 'up'))}
                          className="min-h-11"
                        >
                          {t.moveUpButton}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-action="move-channel-down"
                          disabled={index === fallbackChannels.length - 1}
                          aria-label={`${t.moveDownButton} ${channelLabel}`}
                          onClick={() => setFallbackChannels((prev) => moveChannelOrder(prev, index, 'down'))}
                          className="min-h-11"
                        >
                          {t.moveDownButton}
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ol>
            </div>
          </div>

          <p className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/50 px-3.5 py-2.5 text-xs leading-5 text-warn">
            {t.routingWriteBoundary}
          </p>

          {formError ? (
            <div
              id="escalation-form-error"
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
            >
              <p>{formError.message}</p>
              {formError.needLogin ? (
                <a href="/login" className="mt-2 inline-flex min-h-11 items-center font-medium underline">
                  {copy.signInAction}
                </a>
              ) : null}
            </div>
          ) : null}

          {statusReceipt ? (
            <p role="status" className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 text-sm text-ok">
              {statusReceipt}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" data-action="save-escalation" disabled={saving} className="min-h-11">
              {saving ? t.savingButton : t.saveButton}
            </Button>
            {isThresholdsDirty ? (
              <Button type="button" variant="outline" disabled={saving} onClick={handleResetThresholds} className="min-h-11">
                {t.resetButton}
              </Button>
            ) : null}
          </div>
        </form>
      )}

      {/* 合并生效通知偏好检视器（直连 /api/notifications/preferences/effective） */}
      <div data-slot="effective-preferences-summary" className="space-y-3 border-t border-line pt-4">
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-ink">{t.effectiveHeading}</h3>
          <p className="text-xs leading-5 text-ink-muted">{t.effectiveSubtitle}</p>
        </div>

        <div className="flex flex-wrap gap-2">
          {INSPECTABLE_EFFECTIVE_EVENTS.map((eventKey) => {
            const active = selectedEvent === eventKey
            return (
              <Button
                key={eventKey}
                type="button"
                variant={active ? 'default' : 'outline'}
                size="sm"
                data-effective-event={eventKey}
                aria-pressed={active}
                disabled={loadingEffective && active}
                onClick={() => void handleSelectEffectiveEvent(eventKey)}
                className="min-h-11"
              >
                {t.effectiveEvents[eventKey]}
              </Button>
            )
          })}
        </div>

        {effectiveError ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
            {effectiveError === 'unauthorized' ? copy.errorUnauthorized : effectiveError === 'forbidden' ? copy.errorForbidden : copy.errorUnavailable}
          </p>
        ) : activeEffective ? (
          <dl className="grid gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0">
              <dt className="text-xs text-ink-muted">{t.effectiveChannelsLabel}</dt>
              <dd className="mt-1 text-sm font-medium text-ink [overflow-wrap:anywhere]">
                {activeEffective.channels && activeEffective.channels.length > 0 ? activeEffective.channels.map(formatChannelName).join(' · ') : t.unsetValue}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-ink-muted">{t.effectiveDigestLabel}</dt>
              <dd className="mt-1 text-sm font-medium text-ink">
                {activeEffective.digest === null ? t.unsetValue : activeEffective.digest ? t.digestEnabled : t.digestDisabled}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-ink-muted">{t.effectiveQuietLabel}</dt>
              <dd className="mt-1 text-sm font-medium text-ink tabular-nums">{formatEffectiveQuiet(activeEffective)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-ink-muted">{t.effectiveTimezoneLabel}</dt>
              <dd className="mt-1 font-mono text-sm font-medium text-ink [overflow-wrap:anywhere]">
                {activeEffective.timeZone ?? copy.quietHours.timezoneUnset}
              </dd>
            </div>
          </dl>
        ) : null}
      </div>
    </section>
  )
}
