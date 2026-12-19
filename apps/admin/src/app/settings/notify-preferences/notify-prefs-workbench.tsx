'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useState } from 'react'
import { EventChannelMatrixPanel } from './event-channel-matrix-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import type { EffectivePreferenceSnapshot, NotifyPrefsContext, PushPermissionState } from './notify-prefs-model'
import { PushDevicesIosPanel } from './push-devices-ios-panel'
import { QuietHoursEditorPanel } from './quiet-hours-editor-panel'

export interface NotifyPrefsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: NotifyPrefsContext
  readonly pushChannelConnected?: boolean
  readonly permissionOverride?: PushPermissionState
  readonly userAgentOverride?: string
  readonly standaloneOverride?: boolean
  readonly onRequestPushPermission?: () => Promise<PushPermissionState>
}

export function NotifyPrefsWorkbench({
  locale,
  initialContext,
  pushChannelConnected,
  permissionOverride,
  userAgentOverride,
  standaloneOverride,
  onRequestPushPermission,
}: NotifyPrefsWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const resolvedPushConnected = pushChannelConnected ?? initialContext?.pushChannelConnected ?? false

  const [matrixDirty, setMatrixDirty] = useState(false)
  const [quietDirty, setQuietDirty] = useState(false)
  const [primaryEffective, setPrimaryEffective] = useState<EffectivePreferenceSnapshot | null>(null)
  const [matrixRefreshToken, setMatrixRefreshToken] = useState(0)

  const anyDirty = matrixDirty || quietDirty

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
    setMatrixRefreshToken((prev) => prev + 1)
  }, [])

  return (
    <div className="min-w-0 space-y-6">
      {initialContext ? (
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 text-xs text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            <span>{copy.workspaceRefLabel}:</span>
            <strong className="font-mono font-semibold text-ink">{initialContext.workspaceRef}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1.5">
            <span>{copy.memberRefLabel}:</span>
            <strong className="font-mono font-semibold text-ink">{initialContext.memberRef}</strong>
          </span>
        </div>
      ) : null}

      {anyDirty ? (
        <div
          role="status"
          data-state="dirty-draft-banner"
          className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 px-4 py-2.5 text-xs font-medium text-warn"
        >
          {copy.dirtyBanner}
        </div>
      ) : null}

      <EventChannelMatrixPanel
        copy={copy}
        pushChannelConnected={resolvedPushConnected}
        refreshToken={matrixRefreshToken}
        onDirtyChange={setMatrixDirty}
        onPrimaryEffectiveLoaded={setPrimaryEffective}
      />

      <QuietHoursEditorPanel copy={copy} effectivePreference={primaryEffective} onDirtyChange={setQuietDirty} onQuietHoursMutated={handleQuietHoursMutated} />

      <PushDevicesIosPanel
        locale={locale}
        copy={copy}
        pushChannelConnected={resolvedPushConnected}
        permissionOverride={permissionOverride}
        userAgentOverride={userAgentOverride}
        standaloneOverride={standaloneOverride}
        onRequestPushPermission={onRequestPushPermission}
      />
    </div>
  )
}
