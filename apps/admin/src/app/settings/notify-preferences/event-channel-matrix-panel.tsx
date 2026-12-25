'use client'

import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  buildPreferencesPutBody,
  deriveRowDraftFromEffective,
  type EffectivePreferenceSnapshot,
  type EventChannelRowDraft,
  MATRIX_CHANNELS,
  MATRIX_EVENT_KEYS,
  type MatrixChannelCode,
  type MatrixEventKey,
  type NotifyPrefsMessages,
  parseEffectivePreferencePayload,
  toggleRowChannel,
  toggleRowDigest,
} from './notify-prefs-model'

export interface EventChannelMatrixPanelProps {
  readonly copy: NotifyPrefsMessages
  readonly pushChannelConnected: boolean
  readonly refreshToken: number
  readonly onDirtyChange?: (dirty: boolean) => void
  readonly onPrimaryEffectiveLoaded?: (effective: EffectivePreferenceSnapshot) => void
}

type LoadErrorKind = 'unauthorized' | 'forbidden' | 'unavailable'

function buildInitialRows(): EventChannelRowDraft[] {
  return MATRIX_EVENT_KEYS.map((eventType) => deriveRowDraftFromEffective(eventType, null))
}

export function EventChannelMatrixPanel({ copy, pushChannelConnected, refreshToken, onDirtyChange, onPrimaryEffectiveLoaded }: EventChannelMatrixPanelProps) {
  const t = copy.matrix
  const abortRef = useRef<AbortController | null>(null)
  const dirtyRef = useRef(false)

  const [baselineRows, setBaselineRows] = useState<readonly EventChannelRowDraft[]>(() => buildInitialRows())
  const [draftRows, setDraftRows] = useState<readonly EventChannelRowDraft[]>(() => buildInitialRows())
  const [preservedWebPush, setPreservedWebPush] = useState<Readonly<Record<string, boolean>>>({})
  const [dirty, setDirty] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<LoadErrorKind | null>(null)
  const [saveOutcome, setSaveOutcome] = useState<'saved' | 'degraded' | null>(null)
  const [saveError, setSaveError] = useState<{ message: string; needLogin?: boolean } | null>(null)

  dirtyRef.current = dirty

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  const mapErrorCopy = useCallback(
    (kind: LoadErrorKind): { message: string; needLogin: boolean } => {
      if (kind === 'unauthorized') return { message: copy.errorUnauthorized, needLogin: true }
      if (kind === 'forbidden') return { message: copy.errorForbidden, needLogin: false }
      return { message: copy.errorUnavailable, needLogin: false }
    },
    [copy.errorForbidden, copy.errorUnauthorized, copy.errorUnavailable],
  )

  const loadAllEffective = useCallback(
    async (overwriteDraft: boolean): Promise<boolean> => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setLoading(true)
      setLoadError(null)

      try {
        const results = await Promise.all(
          MATRIX_EVENT_KEYS.map(async (eventKey) => {
            const res = await fetch(`/api/notifications/preferences/effective?eventType=${encodeURIComponent(eventKey)}`, {
              method: 'GET',
              cache: 'no-store',
              signal: controller.signal,
            })
            if (res.status === 401) return { eventKey, ok: false as const, kind: 'unauthorized' as LoadErrorKind }
            if (res.status === 403) return { eventKey, ok: false as const, kind: 'forbidden' as LoadErrorKind }
            if (res.status !== 200) return { eventKey, ok: false as const, kind: 'unavailable' as LoadErrorKind }
            const parsed = parseEffectivePreferencePayload(await res.json())
            if (!parsed.ok) return { eventKey, ok: false as const, kind: 'unavailable' as LoadErrorKind }
            return { eventKey, ok: true as const, value: parsed.value }
          }),
        )

        if (controller.signal.aborted) return false

        const failed = results.find((item) => !item.ok)
        if (failed && !failed.ok) {
          setLoadError(failed.kind)
          return false
        }

        const nextRows: EventChannelRowDraft[] = []
        const webPushMap: Record<string, boolean> = {}
        let primarySnapshot: EffectivePreferenceSnapshot | null = null

        for (const item of results) {
          if (!item.ok) continue
          if (item.eventKey === 'inquiry.received') {
            primarySnapshot = item.value
          }
          const row = deriveRowDraftFromEffective(item.eventKey, item.value)
          nextRows.push(row)
          webPushMap[item.eventKey] = row.webPush
        }

        setBaselineRows(nextRows)
        setPreservedWebPush(webPushMap)
        if (overwriteDraft || !dirtyRef.current) {
          setDraftRows(nextRows)
        }
        if (primarySnapshot) {
          onPrimaryEffectiveLoaded?.(primarySnapshot)
        }
        return true
      } catch {
        if (controller.signal.aborted) return false
        setLoadError('unavailable')
        return false
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    },
    [onPrimaryEffectiveLoaded],
  )

  useEffect(() => {
    void loadAllEffective(false)
    return () => abortRef.current?.abort()
  }, [loadAllEffective])

  useEffect(() => {
    if (refreshToken === 0) return
    void loadAllEffective(false)
  }, [refreshToken, loadAllEffective])

  const visibleChannels: readonly MatrixChannelCode[] = pushChannelConnected ? MATRIX_CHANNELS : MATRIX_CHANNELS.filter((code) => code !== 'WEB_PUSH')

  const handleToggleChannel = (eventKey: MatrixEventKey, channel: MatrixChannelCode) => {
    if (saving) return
    setDraftRows((prev) => prev.map((row) => (row.eventType === eventKey ? toggleRowChannel(row, channel) : row)))
    setDirty(true)
    setSaveOutcome(null)
    setSaveError(null)
  }

  const handleToggleDigest = (eventKey: MatrixEventKey) => {
    if (saving) return
    setDraftRows((prev) => prev.map((row) => (row.eventType === eventKey ? toggleRowDigest(row) : row)))
    setDirty(true)
    setSaveOutcome(null)
    setSaveError(null)
  }

  const handleResetDraft = () => {
    if (saving) return
    setDraftRows(baselineRows)
    setDirty(false)
    setSaveOutcome(null)
    setSaveError(null)
  }

  const handleSaveMatrix = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return

    setSaving(true)
    setSaveOutcome(null)
    setSaveError(null)

    const payload = buildPreferencesPutBody(draftRows, {
      pushChannelConnected,
      preservedWebPushByEvent: preservedWebPush,
    })

    try {
      const res = await fetch('/api/notifications/preferences', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: window.location.origin,
        },
        cache: 'no-store',
        body: JSON.stringify(payload),
      })

      if (res.status === 404 || res.status === 501) {
        setSaveOutcome('degraded')
        return
      }
      if (res.status === 401) {
        setSaveError(mapErrorCopy('unauthorized'))
        return
      }
      if (res.status === 403) {
        setSaveError(mapErrorCopy('forbidden'))
        return
      }
      if (!res.ok) {
        setSaveError(mapErrorCopy('unavailable'))
        return
      }

      const reloaded = await loadAllEffective(true)
      if (reloaded) {
        setDirty(false)
        setSaveOutcome('saved')
      }
    } catch {
      setSaveError(mapErrorCopy('unavailable'))
    } finally {
      setSaving(false)
    }
  }

  const loadErrorInfo = loadError ? mapErrorCopy(loadError) : null
  const desktopGridClass = pushChannelConnected
    ? 'md:grid-cols-[minmax(0,1.8fr)_repeat(4,minmax(0,1fr))]'
    : 'md:grid-cols-[minmax(0,1.8fr)_repeat(3,minmax(0,1fr))]'

  return (
    <section
      aria-labelledby="event-matrix-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="event-matrix-heading" className="type-h2 text-ink [overflow-wrap:anywhere]">
            {t.heading}
          </h2>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.subtitle}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          data-action="reload-matrix-preferences"
          disabled={loading || saving}
          onClick={() => void loadAllEffective(false)}
          className="min-h-11"
        >
          {t.reloadButton}
        </Button>
      </div>

      {!pushChannelConnected ? (
        <div
          role="status"
          data-state="push-channel-unconnected"
          className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 px-3.5 py-3 text-sm"
        >
          <p className="font-semibold text-warn [overflow-wrap:anywhere]">{t.pushUnconnectedTitle}</p>
          <p className="text-xs leading-5 text-ink [overflow-wrap:anywhere]">{t.pushUnconnectedBody}</p>
        </div>
      ) : null}

      {loading && loadError === null ? (
        <p role="status" data-state="matrix-loading" className="text-xs text-ink-muted">
          {t.loadingStatus}
        </p>
      ) : null}

      {loadErrorInfo ? (
        <div
          role="alert"
          data-state="matrix-load-error"
          className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger"
        >
          <p>{loadErrorInfo.message}</p>
          {loadErrorInfo.needLogin ? (
            <a href="/login" className="inline-flex min-h-11 items-center font-medium underline">
              {copy.signInAction}
            </a>
          ) : null}
        </div>
      ) : null}

      <form aria-labelledby="event-matrix-heading" noValidate onSubmit={handleSaveMatrix} className="min-w-0 space-y-4">
        <div
          className={`hidden items-center gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-xs font-semibold text-ink-muted md:grid ${desktopGridClass}`}
        >
          <span>{t.eventColHeader}</span>
          {visibleChannels.map((code) => (
            <span key={code} className="text-center">
              {t.channels[code]}
            </span>
          ))}
          <span className="text-center">{t.digestLabel}</span>
        </div>

        <div className="min-w-0 space-y-3">
          {draftRows.map((row) => {
            const eventCopy = t.events[row.eventType]
            const isEnabledFor = (channel: MatrixChannelCode): boolean => {
              if (channel === 'IN_APP') return row.inApp
              if (channel === 'EMAIL') return row.email
              return row.webPush
            }

            return (
              <div
                key={row.eventType}
                data-matrix-event={row.eventType}
                className={`min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 md:grid md:items-center md:gap-3 ${desktopGridClass}`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{eventCopy.title}</h3>
                    <span
                      className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                        row.inheritedDefault ? 'bg-surface-muted text-ink-muted' : 'bg-brand-soft text-brand-strong'
                      }`}
                    >
                      {row.inheritedDefault ? t.inheritedBadge : t.customBadge}
                    </span>
                  </div>
                  <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{eventCopy.description}</p>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 md:contents">
                  {visibleChannels.map((channel) => {
                    const checked = isEnabledFor(channel)
                    const channelLabel = t.channels[channel]
                    return (
                      <div
                        key={channel}
                        className="flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 md:justify-center md:border-0 md:bg-transparent md:p-0"
                      >
                        <span className="text-xs font-medium text-ink md:sr-only">{channelLabel}</span>
                        <button
                          type="button"
                          role="switch"
                          data-matrix-switch={`${row.eventType}:${channel}`}
                          data-event={row.eventType}
                          data-channel={channel}
                          aria-checked={checked}
                          aria-label={`${eventCopy.title} · ${channelLabel}`}
                          disabled={saving || channel === 'IN_APP'}
                          onClick={() => handleToggleChannel(row.eventType, channel)}
                          className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] px-1 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <span
                            aria-hidden="true"
                            className={`inline-flex h-6 w-11 items-center rounded-[var(--radius-pill)] border p-0.5 transition-colors ${
                              checked ? 'border-brand bg-brand' : 'border-line-strong bg-surface-muted'
                            }`}
                          >
                            <span
                              className={`block size-4 rounded-full bg-surface shadow-[var(--shadow-card)] transition-transform ${
                                checked ? 'translate-x-5' : 'translate-x-0'
                              }`}
                            />
                          </span>
                        </button>
                      </div>
                    )
                  })}

                  <div className="flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 md:justify-center md:border-0 md:bg-transparent md:p-0">
                    <div className="min-w-0 md:sr-only">
                      <p className="text-xs font-medium text-ink">{t.digestLabel}</p>
                      <p className="text-xs text-ink-muted">{t.digestHint}</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      data-matrix-digest={row.eventType}
                      aria-checked={row.digest}
                      aria-label={`${eventCopy.title} · ${t.digestLabel}`}
                      disabled={saving}
                      onClick={() => handleToggleDigest(row.eventType)}
                      className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] px-1 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-6 w-11 items-center rounded-[var(--radius-pill)] border p-0.5 transition-colors ${
                          row.digest ? 'border-brand bg-brand' : 'border-line-strong bg-surface-muted'
                        }`}
                      >
                        <span
                          className={`block size-4 rounded-full bg-surface shadow-[var(--shadow-card)] transition-transform ${
                            row.digest ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>

        {saveOutcome === 'saved' ? (
          <p
            role="status"
            data-state="matrix-save-receipt"
            className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 text-sm text-ok"
          >
            {t.saveReceipt}
          </p>
        ) : null}

        {saveOutcome === 'degraded' ? (
          <div
            role="status"
            data-state="matrix-save-degraded"
            className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 px-3.5 py-3 text-sm"
          >
            <p className="font-semibold text-warn">{t.saveDegradedTitle}</p>
            <p className="text-xs leading-5 text-ink">{t.saveDegradedBody}</p>
          </div>
        ) : null}

        {saveError ? (
          <div
            role="alert"
            data-state="matrix-save-error"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
          >
            <p>{saveError.message}</p>
            {saveError.needLogin ? (
              <a href="/login" className="mt-2 inline-flex min-h-11 items-center font-medium underline">
                {copy.signInAction}
              </a>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" data-action="save-matrix-preferences" disabled={saving} className="min-h-11">
            {saving ? t.savingButton : t.saveButton}
          </Button>
          {dirty ? (
            <Button type="button" variant="ghost" data-action="reset-matrix-draft" disabled={saving} onClick={handleResetDraft} className="min-h-11">
              {t.resetDraftButton}
            </Button>
          ) : null}
        </div>
      </form>
    </section>
  )
}
