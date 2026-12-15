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
  readonly permissionOverride?: PushPermissionState
  readonly onRegisterPushDevice?: () => Promise<{ ok: boolean; message?: string }>
}

export function NotificationsWorkbench({ locale, vapidConfigured = false, permissionOverride, onRegisterPushDevice }: NotificationsWorkbenchProps) {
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
        onRegisterPushDevice={onRegisterPushDevice}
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
