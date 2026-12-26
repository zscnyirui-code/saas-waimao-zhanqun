'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useState } from 'react'
import { EscalationRoutingPanel } from './escalation-routing-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import type { EffectivePreferenceView, PushPermissionState } from './notifications-model'
import { PushDevicesPanel } from './push-devices-panel'
import { QuietHoursPanel } from './quiet-hours-panel'

export interface NotificationsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly vapidConfigured?: boolean
  readonly vapidPublicKey?: string
  readonly permissionOverride?: PushPermissionState
  readonly onRegisterPushDevice?: () => Promise<{ ok: boolean; message?: string }>
}

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4)
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = typeof window !== 'undefined' && typeof window.atob === 'function' ? window.atob(base64) : Buffer.from(base64, 'base64').toString('binary')
  const buffer = new ArrayBuffer(raw.length)
  const output = new Uint8Array(buffer)
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i)
  }
  return output
}

async function subscribeBrowserAndRegisterDevice(vapidPublicKey: string): Promise<{ ok: boolean; message?: string }> {
  if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator)) {
    return { ok: false }
  }
  const permission =
    window.Notification.permission === 'granted'
      ? 'granted'
      : typeof window.Notification.requestPermission === 'function'
        ? await window.Notification.requestPermission()
        : 'default'
  if (permission !== 'granted') {
    return { ok: false }
  }

  const registration = await navigator.serviceWorker.ready
  const existing = await registration.pushManager.getSubscription()
  const sub =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToUint8Array(vapidPublicKey),
    }))
  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : (sub as unknown as { endpoint?: string; keys?: Record<string, string> })
  if (!json?.endpoint || !json?.keys?.p256dh || !json?.keys?.auth) {
    return { ok: false }
  }

  const res = await fetch('/api/notifications/push-devices', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: window.location.origin,
    },
    body: JSON.stringify({
      endpoint: json.endpoint,
      keys: {
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
    }),
  })
  return { ok: res.ok }
}

export function NotificationsWorkbench({
  locale,
  vapidConfigured = false,
  vapidPublicKey,
  permissionOverride,
  onRegisterPushDevice,
}: NotificationsWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const [escalationDirty, setEscalationDirty] = useState(false)
  const [quietDirty, setQuietDirty] = useState(false)
  const [unattendedEffective, setUnattendedEffective] = useState<EffectivePreferenceView | null>(null)
  const [effectiveRefreshToken, setEffectiveRefreshToken] = useState(0)

  const anyDirty = escalationDirty || quietDirty

  useEffect(() => {
    if (!anyDirty) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [anyDirty])

  const handleQuietHoursMutated = useCallback(() => {
    setEffectiveRefreshToken((prev) => prev + 1)
  }, [])

  const defaultRegisterHandler = useCallback(async () => {
    if (!vapidConfigured || !vapidPublicKey) return { ok: false }
    return subscribeBrowserAndRegisterDevice(vapidPublicKey)
  }, [vapidConfigured, vapidPublicKey])

  const resolvedRegisterHandler = onRegisterPushDevice ?? (vapidConfigured && vapidPublicKey ? defaultRegisterHandler : undefined)

  return (
    <div className="space-y-6">
      {anyDirty ? (
        <div role="status" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 px-4 py-2.5 text-xs font-medium text-warn">
          {copy.dirtyBanner}
        </div>
      ) : null}

      <PushDevicesPanel
        locale={locale}
        copy={copy}
        vapidConfigured={vapidConfigured}
        permissionOverride={permissionOverride}
        onRegisterPushDevice={resolvedRegisterHandler}
      />

      <EscalationRoutingPanel
        locale={locale}
        copy={copy}
        effectiveRefreshToken={effectiveRefreshToken}
        onDirtyChange={setEscalationDirty}
        onUnattendedEffectiveChange={setUnattendedEffective}
      />

      <QuietHoursPanel copy={copy} effectivePreference={unattendedEffective} onDirtyChange={setQuietDirty} onQuietHoursMutated={handleQuietHoursMutated} />
    </div>
  )
}
