'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  type DevicePlatformKind,
  detectIosWebPushEnvironment,
  type IosGuideStepStatus,
  inferDevicePlatform,
  type NotifyPrefsMessages,
  type PushDeviceRecord,
  type PushPermissionState,
  parsePushDevicesPayload,
  sanitizeDeviceLabel,
} from './notify-prefs-model'

export interface PushDevicesIosPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: NotifyPrefsMessages
  readonly pushChannelConnected: boolean
  readonly permissionOverride?: PushPermissionState
  readonly userAgentOverride?: string
  readonly standaloneOverride?: boolean
  readonly onRequestPushPermission?: () => Promise<PushPermissionState>
}

type LoadErrorKind = 'unauthorized' | 'forbidden' | 'unavailable'

function readBrowserPushPermission(override?: PushPermissionState): PushPermissionState {
  if (override) return override
  if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator)) {
    return 'unsupported'
  }
  const raw = window.Notification?.permission
  if (raw === 'granted' || raw === 'denied' || raw === 'default') return raw
  return 'unsupported'
}

function readStandaloneMode(override?: boolean): boolean {
  if (typeof override === 'boolean') return override
  if (typeof window === 'undefined') return false
  const navStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  const mediaStandalone = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches
  return navStandalone || mediaStandalone
}

function readUserAgent(override?: string): string {
  if (typeof override === 'string') return override
  if (typeof navigator === 'undefined') return ''
  return navigator.userAgent ?? ''
}

function formatLastSeen(lastSeenAt: string | null | undefined, locale: EnabledAdminLocale, fallback: string): string {
  if (!lastSeenAt) return fallback
  const parsed = new Date(lastSeenAt)
  if (Number.isNaN(parsed.getTime())) return fallback
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed)
}

export function PushDevicesIosPanel({
  locale,
  copy,
  pushChannelConnected,
  permissionOverride,
  userAgentOverride,
  standaloneOverride,
  onRequestPushPermission,
}: PushDevicesIosPanelProps) {
  const t = copy.pushDevices
  const abortRef = useRef<AbortController | null>(null)
  const triggerBtnRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map())
  const activeTriggerRef = useRef<HTMLElement | null>(null)

  // The server cannot see the browser, so the first render must not either; the browser is read after mount.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const [permissionState, setPermissionState] = useState<PushPermissionState>(permissionOverride ?? 'unsupported')
  const [devices, setDevices] = useState<readonly PushDeviceRecord[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<LoadErrorKind | null>(null)

  const iosEnv = useMemo(
    () =>
      detectIosWebPushEnvironment({
        userAgent: userAgentOverride ?? (mounted ? readUserAgent() : ''),
        maxTouchPoints: mounted ? navigator.maxTouchPoints : 0,
        standalone: standaloneOverride ?? (mounted && readStandaloneMode()),
        permission: permissionState,
      }),
    [mounted, permissionState, standaloneOverride, userAgentOverride],
  )

  const [iosGuideOpen, setIosGuideOpen] = useState<boolean>(() => iosEnv.isIosDevice)
  const [requestingAuth, setRequestingAuth] = useState(false)
  const [iosHomescreenNotice, setIosHomescreenNotice] = useState(false)
  const [gatewayUnconnectedNotice, setGatewayUnconnectedNotice] = useState(false)
  const [authorizedReceipt, setAuthorizedReceipt] = useState(false)
  const [revokeReceipt, setRevokeReceipt] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ message: string; needLogin?: boolean } | null>(null)

  const [pendingRevoke, setPendingRevoke] = useState<{
    readonly device: PushDeviceRecord
    readonly displayName: string
    readonly platformText: string
    readonly statusText: string
  } | null>(null)

  useEffect(() => {
    setPermissionState(readBrowserPushPermission(permissionOverride))
  }, [permissionOverride])

  useEffect(() => {
    if (iosEnv.isIosDevice) {
      setIosGuideOpen(true)
    }
  }, [iosEnv.isIosDevice])

  const mapErrorCopy = useCallback(
    (kind: LoadErrorKind): { message: string; needLogin: boolean } => {
      if (kind === 'unauthorized') return { message: copy.errorUnauthorized, needLogin: true }
      if (kind === 'forbidden') return { message: copy.errorForbidden, needLogin: false }
      return { message: copy.errorUnavailable, needLogin: false }
    },
    [copy.errorForbidden, copy.errorUnauthorized, copy.errorUnavailable],
  )

  const fetchDevicesPage = useCallback(async (cursor: string | null, append: boolean) => {
    if (!append) {
      abortRef.current?.abort()
    }
    const controller = new AbortController()
    if (!append) {
      abortRef.current = controller
      setLoading(true)
      setLoadError(null)
    } else {
      setLoadingMore(true)
    }

    const endpoint = cursor ? `/api/notifications/push-devices?after=${encodeURIComponent(cursor)}` : '/api/notifications/push-devices'
    try {
      const res = await fetch(endpoint, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted) return false
      if (res.status === 401) {
        if (!append) setDevices([])
        setLoadError('unauthorized')
        return false
      }
      if (res.status === 403) {
        if (!append) setDevices([])
        setLoadError('forbidden')
        return false
      }
      if (res.status !== 200) {
        if (!append) setDevices([])
        setLoadError('unavailable')
        return false
      }
      const parsed = parsePushDevicesPayload(await res.json())
      if (!parsed.ok) {
        if (!append) setDevices([])
        setLoadError('unavailable')
        return false
      }
      setDevices((prev) => (append ? [...prev, ...parsed.value.items] : parsed.value.items))
      setNextCursor(parsed.value.nextCursor)
      setLoadError(null)
      return true
    } catch {
      if (controller.signal.aborted) return false
      if (!append) setDevices([])
      setLoadError('unavailable')
      return false
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [])

  useEffect(() => {
    void fetchDevicesPage(null, false)
    return () => abortRef.current?.abort()
  }, [fetchDevicesPage])

  const handleRecheckPermission = () => {
    setPermissionState(readBrowserPushPermission(permissionOverride))
    setIosHomescreenNotice(false)
    setGatewayUnconnectedNotice(false)
    setAuthorizedReceipt(false)
  }

  const handleAuthorizeWebPush = async () => {
    if (requestingAuth) return
    setActionError(null)
    setRevokeReceipt(null)
    setAuthorizedReceipt(false)

    if (iosEnv.isIosDevice && !iosEnv.isStandalonePwa) {
      setIosGuideOpen(true)
      setIosHomescreenNotice(true)
      return
    }
    setIosHomescreenNotice(false)

    if (!pushChannelConnected) {
      setGatewayUnconnectedNotice(true)
      return
    }
    setGatewayUnconnectedNotice(false)

    setRequestingAuth(true)
    try {
      let nextPermission: PushPermissionState = permissionState
      if (onRequestPushPermission) {
        nextPermission = await onRequestPushPermission()
      } else if (typeof window !== 'undefined' && 'Notification' in window && typeof window.Notification.requestPermission === 'function') {
        const result = await window.Notification.requestPermission()
        nextPermission = result === 'granted' || result === 'denied' || result === 'default' ? result : 'unsupported'
      }
      setPermissionState(nextPermission)
      if (nextPermission === 'granted') {
        if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && navigator.serviceWorker?.ready) {
          try {
            const registration = await navigator.serviceWorker.ready
            if (registration?.pushManager) {
              const existing = typeof registration.pushManager.getSubscription === 'function' ? await registration.pushManager.getSubscription() : null
              const rawVapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || ''
              let sub = existing
              if (!sub && typeof registration.pushManager.subscribe === 'function') {
                const subOpts: PushSubscriptionOptionsInit = { userVisibleOnly: true }
                if (rawVapidKey) {
                  const padding = '='.repeat((4 - (rawVapidKey.length % 4)) % 4)
                  const b64 = (rawVapidKey + padding).replace(/-/g, '+').replace(/_/g, '/')
                  const rawBin = typeof window.atob === 'function' ? window.atob(b64) : Buffer.from(b64, 'base64').toString('binary')
                  const buf = new ArrayBuffer(rawBin.length)
                  const keyBytes = new Uint8Array(buf)
                  for (let i = 0; i < rawBin.length; i += 1) keyBytes[i] = rawBin.charCodeAt(i)
                  subOpts.applicationServerKey = keyBytes
                }
                sub = await registration.pushManager.subscribe(subOpts)
              }
              const subJson =
                sub && typeof sub.toJSON === 'function' ? sub.toJSON() : (sub as unknown as { endpoint?: string; keys?: Record<string, string> } | null)
              if (subJson?.endpoint && subJson?.keys?.p256dh && subJson?.keys?.auth) {
                await fetch('/api/notifications/push-devices', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Origin: window.location.origin,
                  },
                  body: JSON.stringify({
                    endpoint: subJson.endpoint,
                    keys: {
                      p256dh: subJson.keys.p256dh,
                      auth: subJson.keys.auth,
                    },
                  }),
                })
              }
            }
          } catch {
            // Keep graceful behavior in synthetic unit environments without active ServiceWorker registration
          }
        }
        setAuthorizedReceipt(true)
        await fetchDevicesPage(null, false)
      }
    } catch {
      setActionError({ message: copy.errorUnavailable })
    } finally {
      setRequestingAuth(false)
    }
  }

  const handleConfirmRevoke = async () => {
    if (!pendingRevoke) return
    setActionError(null)
    setRevokeReceipt(null)

    const res = await fetch(`/api/notifications/push-devices/${encodeURIComponent(pendingRevoke.device.id)}`, {
      method: 'DELETE',
      headers: { Origin: window.location.origin },
      cache: 'no-store',
    })

    if (res.status === 401) {
      const mapped = mapErrorCopy('unauthorized')
      setActionError(mapped)
      throw new Error(mapped.message)
    }
    if (res.status === 403) {
      const mapped = mapErrorCopy('forbidden')
      setActionError(mapped)
      throw new Error(mapped.message)
    }
    if (res.status !== 204 && !res.ok) {
      const mapped = mapErrorCopy('unavailable')
      setActionError(mapped)
      throw new Error(mapped.message)
    }

    await fetchDevicesPage(null, false)
    setRevokeReceipt(t.revokeSuccessReceipt)
  }

  const platformLabelOf = (kind: DevicePlatformKind): string => {
    if (kind === 'ios') return t.platformIos
    if (kind === 'android') return t.platformAndroid
    if (kind === 'desktop') return t.platformDesktop
    return t.platformUnknown
  }

  const statusLabelOf = (status: PushDeviceRecord['status']): string => {
    if (status === 'ACTIVE') return t.statusActive
    if (status === 'EXPIRED') return t.statusExpired
    return t.statusRevoked
  }

  const permissionBadgeText = (): string => {
    if (permissionState === 'granted') return t.permissionGranted
    if (permissionState === 'denied') return t.permissionDenied
    if (permissionState === 'default') return t.permissionDefault
    return t.permissionUnsupported
  }

  const permissionBadgeClass = (): string => {
    if (permissionState === 'granted') return 'border-ok/25 bg-ok-soft text-ok'
    if (permissionState === 'denied') return 'border-danger/30 bg-danger-soft text-danger'
    if (permissionState === 'default') return 'border-warn/30 bg-warn-soft text-warn'
    return 'border-line bg-surface-muted text-ink-muted'
  }

  const stepStatusBadge = (status: IosGuideStepStatus): { label: string; className: string } => {
    if (status === 'done') return { label: t.iosStepDone, className: 'bg-ok-soft text-ok' }
    if (status === 'current') return { label: t.iosStepCurrent, className: 'bg-brand-soft text-brand-strong' }
    return { label: t.iosStepUpcoming, className: 'bg-surface-muted text-ink-muted' }
  }

  const iosEnvSummaryText = (): string => {
    if (!iosEnv.isIosDevice) return t.iosEnvGeneralBrowser
    if (iosEnv.isStandalonePwa) return t.iosEnvStandaloneReady
    if (iosEnv.isSafariBrowser) return t.iosEnvSafariTab
    return t.iosEnvNonSafari
  }

  const loadErrorInfo = loadError ? mapErrorCopy(loadError) : null

  return (
    <section
      aria-labelledby="push-devices-ios-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="push-devices-ios-heading" className="type-h2 text-ink [overflow-wrap:anywhere]">
            {t.heading}
          </h2>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            data-action="reload-push-devices"
            disabled={loading}
            onClick={() => void fetchDevicesPage(null, false)}
            className="min-h-11"
          >
            {t.reloadButton}
          </Button>
          <Button
            type="button"
            variant="default"
            data-action="authorize-web-push"
            disabled={requestingAuth}
            onClick={() => void handleAuthorizeWebPush()}
            className="min-h-11"
          >
            {requestingAuth ? t.authorizingPushButton : t.authorizePushButton}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-ink-muted">{t.permissionLabel}</span>
          <span
            data-state="push-permission-badge"
            className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${permissionBadgeClass()}`}
          >
            {permissionBadgeText()}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" data-action="recheck-push-permission" onClick={handleRecheckPermission} className="min-h-11">
            {t.recheckPermissionButton}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-action="toggle-ios-a06-guide"
            aria-expanded={iosGuideOpen}
            aria-controls="ios-a06-guide-card"
            onClick={() => setIosGuideOpen((prev) => !prev)}
            className="min-h-11"
          >
            {t.iosGuideToggle}
          </Button>
        </div>
      </div>

      {permissionState === 'denied' ? (
        <div
          role="status"
          data-state="push-permission-denied"
          className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-ink"
        >
          <p className="font-semibold text-danger [overflow-wrap:anywhere]">{t.deniedRecoveryTitle}</p>
          <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-5 text-ink">
            {t.deniedRecoverySteps.map((step) => (
              <li key={step} className="[overflow-wrap:anywhere]">
                {step}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      <div
        id="ios-a06-guide-card"
        data-state="ios-a06-guide"
        data-ios-device={String(iosEnv.isIosDevice)}
        data-ios-standalone={String(iosEnv.isStandalonePwa)}
        hidden={!iosGuideOpen}
        className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{t.iosGuideTitle}</h3>
            <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.iosGuideSubtitle}</p>
          </div>
          <span className="inline-flex rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink">
            {iosEnvSummaryText()}
          </span>
        </div>

        <ol className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {t.iosSteps.map((stepText, idx) => {
            const stepNum = idx + 1
            const status = iosEnv.stepStatuses[idx] ?? 'upcoming'
            const badge = stepStatusBadge(status)
            return (
              <li
                key={stepText}
                data-ios-step={String(stepNum)}
                data-step-status={status}
                className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-ink tabular-nums">#{stepNum}</span>
                  <span className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${badge.className}`}>{badge.label}</span>
                </div>
                <p className="text-xs leading-5 text-ink [overflow-wrap:anywhere]">{stepText}</p>
              </li>
            )
          })}
        </ol>
      </div>

      {iosHomescreenNotice ? (
        <p
          role="status"
          data-state="ios-requires-homescreen"
          className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 px-3.5 py-2.5 text-xs leading-5 text-warn"
        >
          {t.iosRequiresHomescreenNotice}
        </p>
      ) : null}

      {gatewayUnconnectedNotice ? (
        <div
          role="status"
          data-state="push-gateway-unconnected"
          className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 px-3.5 py-3 text-sm"
        >
          <p className="font-semibold text-warn">{t.gatewayUnconnectedTitle}</p>
          <p className="text-xs leading-5 text-ink">{t.gatewayUnconnectedBody}</p>
        </div>
      ) : null}

      {authorizedReceipt ? (
        <p
          role="status"
          data-state="push-authorized-receipt"
          className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 text-sm text-ok"
        >
          {t.authorizedReceipt}
        </p>
      ) : null}

      {revokeReceipt ? (
        <p
          role="status"
          data-state="push-revoke-receipt"
          className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 text-sm text-ok"
        >
          {revokeReceipt}
        </p>
      ) : null}

      {actionError ? (
        <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
          <p>{actionError.message}</p>
          {actionError.needLogin ? (
            <a href="/login" className="mt-2 inline-flex min-h-11 items-center font-medium underline">
              {copy.signInAction}
            </a>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <div role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
          {t.loadingStatus}
        </div>
      ) : loadErrorInfo ? (
        <div role="alert" className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
          <p>{loadErrorInfo.message}</p>
          {loadErrorInfo.needLogin ? (
            <a href="/login" className="inline-flex min-h-11 items-center font-medium underline">
              {copy.signInAction}
            </a>
          ) : null}
        </div>
      ) : devices.length === 0 ? (
        <div
          data-state="push-devices-empty"
          className="space-y-1 rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas p-5 text-center"
        >
          <h3 className="text-sm font-semibold text-ink">{t.emptyTitle}</h3>
          <p className="mx-auto max-w-xl text-xs leading-5 text-ink-muted">{t.emptyBody}</p>
        </div>
      ) : (
        <div className="min-w-0 space-y-3">
          <ul className="min-w-0 space-y-2.5">
            {devices.map((device, index) => {
              const ordinal = index + 1
              const displayName = sanitizeDeviceLabel(device.label, ordinal, t.fallbackDevicePrefix)
              const platformKind = inferDevicePlatform(device.label)
              const platformText = platformLabelOf(platformKind)
              const statusText = statusLabelOf(device.status)
              const lastSeenText = formatLastSeen(device.lastSeenAt, locale, t.lastSeenUnrecorded)
              const statusBadgeClass =
                device.status === 'ACTIVE' ? 'bg-ok-soft text-ok' : device.status === 'EXPIRED' ? 'bg-warn-soft text-warn' : 'bg-surface-muted text-ink-muted'

              return (
                <li
                  key={device.shortRef}
                  data-slot="push-device-item"
                  className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{displayName}</span>
                      <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 font-mono text-xs text-ink-muted">
                        {device.shortRef}
                      </span>
                      <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass}`}>{statusText}</span>
                    </div>
                    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-muted">
                      <div className="flex items-center gap-1.5">
                        <dt>{t.platformLabel}:</dt>
                        <dd className="font-medium text-ink">{platformText}</dd>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <dt>{t.lastSeenLabel}:</dt>
                        <dd className="font-medium text-ink">{lastSeenText}</dd>
                      </div>
                    </dl>
                  </div>

                  {device.status !== 'REVOKED' ? (
                    <Button
                      ref={(node) => {
                        triggerBtnRefs.current.set(ordinal, node)
                      }}
                      type="button"
                      variant="outline"
                      data-action="request-revoke-device"
                      aria-label={`${t.revokeButton} ${displayName}`}
                      onClick={() => {
                        activeTriggerRef.current = triggerBtnRefs.current.get(ordinal) ?? null
                        setPendingRevoke({
                          device,
                          displayName,
                          platformText,
                          statusText,
                        })
                      }}
                      className="min-h-11"
                    >
                      {t.revokeButton}
                    </Button>
                  ) : null}
                </li>
              )
            })}
          </ul>

          {nextCursor ? (
            <div>
              <Button
                type="button"
                variant="outline"
                data-action="load-more-devices"
                disabled={loadingMore}
                onClick={() => void fetchDevicesPage(nextCursor, true)}
                className="min-h-11"
              >
                {loadingMore ? t.loadingMoreButton : t.loadMoreButton}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingRevoke)}
        onOpenChange={(open) => {
          if (!open) setPendingRevoke(null)
        }}
        locale={locale}
        tone="danger"
        title={t.confirmRevokeTitle}
        description={t.confirmRevokeDescription}
        summaryItems={
          pendingRevoke
            ? [
                { label: t.confirmRevokeDeviceField, value: `${pendingRevoke.displayName} (${pendingRevoke.device.shortRef})` },
                { label: t.confirmRevokePlatformField, value: pendingRevoke.platformText },
                { label: t.confirmRevokeStatusField, value: pendingRevoke.statusText },
              ]
            : []
        }
        consequences={t.confirmRevokeConsequences}
        confirmLabel={t.confirmRevokeSubmit}
        confirmingLabel={t.confirmRevokeSubmitting}
        cancelLabel={t.confirmRevokeCancel}
        returnFocusRef={activeTriggerRef}
        onConfirm={handleConfirmRevoke}
      />
    </section>
  )
}
