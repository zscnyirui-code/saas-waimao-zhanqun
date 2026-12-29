'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { localTime } from '@/lib/local-time'
import {
  type DevicePlatformKind,
  inferDevicePlatform,
  type NotificationsMessages,
  type PushDeviceRecord,
  type PushPermissionState,
  parsePushDevicesPayload,
  sanitizeDeviceLabel,
} from './notifications-model'

export interface PushDevicesPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: NotificationsMessages
  readonly vapidConfigured?: boolean
  readonly permissionOverride?: PushPermissionState
  readonly onRegisterPushDevice?: () => Promise<{ ok: boolean; message?: string }>
}

type LoadErrorKind = 'unauthorized' | 'forbidden' | 'unavailable'

function detectBrowserPushPermission(override?: PushPermissionState): PushPermissionState {
  if (override) return override
  if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator)) {
    return 'unsupported'
  }
  const raw = window.Notification?.permission
  if (raw === 'granted' || raw === 'denied' || raw === 'default') return raw
  return 'unsupported'
}

function formatLastSeen(lastSeenAt: string | null | undefined, _locale: EnabledAdminLocale, fallback: string): string {
  if (!lastSeenAt) return fallback
  const parsed = new Date(lastSeenAt)
  if (Number.isNaN(parsed.getTime())) return fallback
  return localTime(parsed.toISOString(), 'UTC')
}

export function PushDevicesPanel({ locale, copy, vapidConfigured = false, permissionOverride, onRegisterPushDevice }: PushDevicesPanelProps) {
  const t = copy.pushDevices
  const abortRef = useRef<AbortController | null>(null)
  const triggerBtnRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map())
  const activeTriggerRef = useRef<HTMLElement | null>(null)

  // The server cannot know the browser's permission: start from its answer and read the real one after hydration.
  const [permissionState, setPermissionState] = useState<PushPermissionState>(permissionOverride ?? 'unsupported')
  const [devices, setDevices] = useState<readonly PushDeviceRecord[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<LoadErrorKind | null>(null)

  const [iosGuideOpen, setIosGuideOpen] = useState(false)
  const [checkingGateway, setCheckingGateway] = useState(false)
  const [gatewayNotice, setGatewayNotice] = useState<'unconfigured' | 'ready' | null>(null)
  const [receiptMessage, setReceiptMessage] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ message: string; needLogin?: boolean } | null>(null)

  const [pendingRevoke, setPendingRevoke] = useState<{
    readonly device: PushDeviceRecord
    readonly displayName: string
    readonly platformText: string
    readonly statusText: string
  } | null>(null)

  useEffect(() => {
    setPermissionState(detectBrowserPushPermission(permissionOverride))
  }, [permissionOverride])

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
    if (permissionState === 'granted') return 'bg-ok-soft text-ok border-ok/25'
    if (permissionState === 'denied') return 'bg-danger-soft text-danger border-danger/25'
    if (permissionState === 'default') return 'bg-warn-soft text-warn border-warn/25'
    return 'bg-surface-muted text-ink-muted border-line'
  }

  const handleRegisterOrTestPush = async () => {
    if (checkingGateway) return
    setActionError(null)
    setReceiptMessage(null)

    if (!vapidConfigured && !onRegisterPushDevice) {
      setGatewayNotice('unconfigured')
      return
    }

    setCheckingGateway(true)
    try {
      if (onRegisterPushDevice) {
        const outcome = await onRegisterPushDevice()
        if (!outcome.ok) {
          setGatewayNotice('unconfigured')
          return
        }
      }
      setGatewayNotice('ready')
      await fetchDevicesPage(null, false)
    } catch {
      setActionError({ message: copy.errorUnavailable })
    } finally {
      setCheckingGateway(false)
    }
  }

  const handleConfirmRevoke = async () => {
    if (!pendingRevoke) return
    setActionError(null)
    setReceiptMessage(null)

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
    setReceiptMessage(t.revokeSuccessReceipt)
  }

  const loadErrorInfo = loadError ? mapErrorCopy(loadError) : null

  return (
    <section
      aria-labelledby="push-devices-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="push-devices-heading" className="type-h2 text-ink">
            {t.heading}
          </h2>
          <p className="text-sm leading-5 text-ink-muted">{t.subtitle}</p>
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
            data-action="register-push-device"
            disabled={checkingGateway}
            onClick={() => void handleRegisterOrTestPush()}
            className="min-h-11"
          >
            {checkingGateway ? t.registerChecking : t.registerButton}
          </Button>
        </div>
      </div>

      {/* 浏览器权限状态条与 iOS 引导开关 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-ink-muted">{t.permissionLabel}</span>
          <span className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${permissionBadgeClass()}`}>
            {permissionBadgeText()}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-action="toggle-ios-guide"
          aria-expanded={iosGuideOpen}
          aria-controls="ios-push-guide-panel"
          onClick={() => setIosGuideOpen((prev) => !prev)}
          className="min-h-11"
        >
          {t.iosGuideToggle}
        </Button>
      </div>

      {/* 权限被拒时的分步恢复指引 */}
      {permissionState === 'denied' ? (
        <div
          data-state="push-permission-denied"
          className="space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 p-3.5 text-sm text-ink"
        >
          <p className="font-medium text-warn">{t.permissionDeniedTitle}</p>
          <ol className="list-decimal space-y-1 pl-5 text-xs leading-5 text-ink-muted">
            {t.permissionDeniedSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </div>
      ) : null}

      {/* iPhone / iPad 添加到主屏幕网页推送分步引导 */}
      <div id="ios-push-guide-panel" hidden={!iosGuideOpen} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-sm">
        <h3 className="text-sm font-semibold text-ink">{t.iosGuideTitle}</h3>
        <ol className="list-decimal space-y-1 pl-5 text-xs leading-5 text-ink-muted">
          {t.iosGuideSteps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </div>

      {/* Web Push / VAPID / 移动推送网关未配置诚实降级提示 */}
      {gatewayNotice === 'unconfigured' ? (
        <div
          role="status"
          data-state="push-provider-unconfigured"
          className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/60 px-3.5 py-3 text-sm"
        >
          <p className="font-semibold text-warn">{t.providerUnconfiguredTitle}</p>
          <p className="text-xs leading-5 text-ink">{t.providerUnconfiguredBody}</p>
        </div>
      ) : null}

      {gatewayNotice === 'ready' ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 text-sm text-ok">
          {t.providerReadyReceipt}
        </p>
      ) : null}

      {receiptMessage ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5 text-sm text-ok">
          {receiptMessage}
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

      {/* 列表加载态 / 失败态 / 空态 / 已登记设备列表 */}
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
        <div className="space-y-3">
          <ul className="space-y-2.5">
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
                  key={`push-device-slot-${ordinal}-${device.status}`}
                  data-slot="push-device-item"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{displayName}</span>
                      <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass}`}>{statusText}</span>
                    </div>
                    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-muted">
                      <div className="flex items-center gap-1.5">
                        <dt>{t.platformLabel}:</dt>
                        <dd className="font-medium text-ink">{platformText}</dd>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <dt>{t.lastSeenLabel}:</dt>
                        <dd className="font-medium text-ink">
                          <ReaderTime value={lastSeenText} />
                        </dd>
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
                { label: t.confirmRevokeDeviceField, value: pendingRevoke.displayName },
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
