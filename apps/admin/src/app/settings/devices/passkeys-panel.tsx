'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { type DevicesPasskeysMessages, formatSessionTimestamp, type PasskeyCapabilityState, type PasskeyCredentialRecord } from './devices-passkeys-model'

export interface PasskeysPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: DevicesPasskeysMessages
  readonly passkeys: readonly PasskeyCredentialRecord[]
  readonly backendConnected: boolean
  readonly loading?: boolean
  readonly capabilityOverride?: PasskeyCapabilityState
  readonly loadError: boolean
  readonly receiptMessage: string | null
  readonly registerNotice: string | null
  readonly onRetry: () => void
  readonly onRegisterPasskey: (nickname: string) => Promise<boolean>
  readonly codeRequired: boolean
  readonly code: string
  readonly onCodeChange: (code: string) => void
  readonly onDeletePasskey: (targetItem: PasskeyCredentialRecord) => Promise<void>
}

interface WebAuthnPublicKeyStatic {
  readonly getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>
  readonly isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>
}

function readWindowPublicKey(): WebAuthnPublicKeyStatic | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { PublicKeyCredential?: WebAuthnPublicKeyStatic }).PublicKeyCredential
}

function getInitialCapability(override?: PasskeyCapabilityState): PasskeyCapabilityState {
  if (override) return override
  if (typeof window === 'undefined') return 'checking'
  if (!readWindowPublicKey()) return 'unsupported'
  return 'checking'
}

export function PasskeysPanel({
  locale,
  copy,
  passkeys,
  backendConnected,
  loading = false,
  capabilityOverride,
  loadError,
  receiptMessage,
  registerNotice,
  onRetry,
  onRegisterPasskey,
  codeRequired,
  code,
  onCodeChange,
  onDeletePasskey,
}: PasskeysPanelProps) {
  const t = copy.passkeys
  const deleteTriggerRef = useRef<HTMLElement | null>(null)
  const runtimePublicKey = readWindowPublicKey()

  const [capability, setCapability] = useState<PasskeyCapabilityState>(() => getInitialCapability(capabilityOverride))
  const [registering, setRegistering] = useState(false)
  const [nickname, setNickname] = useState('')
  const [pendingDelete, setPendingDelete] = useState<PasskeyCredentialRecord | null>(null)

  useEffect(() => {
    if (capabilityOverride) {
      setCapability(capabilityOverride)
      return
    }
    if (typeof window === 'undefined') return
    if (!runtimePublicKey) {
      setCapability('unsupported')
      return
    }

    let cancelled = false
    setCapability('checking')
    const detect = async () => {
      try {
        if (typeof runtimePublicKey.getClientCapabilities === 'function') {
          const caps = await runtimePublicKey.getClientCapabilities()
          if (cancelled) return
          const supported =
            caps && typeof caps === 'object' ? caps.passkeyPlatformAuthenticator !== false && caps.userVerifyingPlatformAuthenticator !== false : true
          setCapability(supported ? 'supported' : 'unsupported')
          return
        }
        if (typeof runtimePublicKey.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
          const available = await runtimePublicKey.isUserVerifyingPlatformAuthenticatorAvailable()
          if (!cancelled) setCapability(available ? 'supported' : 'unsupported')
          return
        }
        if (!cancelled) setCapability('supported')
      } catch {
        if (!cancelled) setCapability('unsupported')
      }
    }

    void detect()
    return () => {
      cancelled = true
    }
  }, [capabilityOverride, runtimePublicKey])

  const handleRegisterClick = async () => {
    if (!backendConnected || capability !== 'supported' || registering) return
    setRegistering(true)
    try {
      if (await onRegisterPasskey(nickname.trim())) setNickname('')
    } finally {
      setRegistering(false)
    }
  }

  const capabilityBadgeText =
    capability === 'supported' ? t.capabilitySupportedBadge : capability === 'unsupported' ? t.capabilityUnsupportedBadge : t.capabilityCheckingBadge

  const capabilityBadgeClass =
    capability === 'supported'
      ? 'border-ok/25 bg-ok-soft text-ok'
      : capability === 'unsupported'
        ? 'border-warn/25 bg-warn-soft text-warn'
        : 'border-line bg-surface-muted text-ink-muted'

  const checklistRows = [
    {
      id: 'browser',
      title: t.checklistBrowserTitle,
      desc: t.checklistBrowserDesc,
      statusText: capability === 'supported' ? t.checklistStatusReady : capability === 'unsupported' ? t.checklistStatusUnsupported : t.capabilityCheckingBadge,
      statusClass:
        capability === 'supported'
          ? 'border-ok/25 bg-ok-soft text-ok'
          : capability === 'unsupported'
            ? 'border-warn/25 bg-warn-soft text-warn'
            : 'border-line bg-surface-muted text-ink-muted',
    },
    {
      id: 'authenticator',
      title: t.checklistAuthenticatorTitle,
      desc: t.checklistAuthenticatorDesc,
      statusText: capability === 'unsupported' ? t.checklistStatusUnsupported : t.checklistStatusRecommended,
      statusClass: capability === 'unsupported' ? 'border-warn/25 bg-warn-soft text-warn' : 'border-info/25 bg-info-soft text-info',
    },
    {
      id: 'backend',
      title: t.checklistBackendTitle,
      desc: t.checklistBackendDesc,
      statusText: loading ? t.checklistStatusChecking : backendConnected ? t.checklistStatusReady : t.checklistStatusPending,
      statusClass: loading
        ? 'border-line bg-surface-muted text-ink-muted'
        : backendConnected
          ? 'border-ok/25 bg-ok-soft text-ok'
          : 'border-warn/25 bg-warn-soft text-warn',
    },
    {
      id: 'recovery',
      title: t.checklistRecoveryTitle,
      desc: t.checklistRecoveryDesc,
      statusText: t.checklistStatusRecommended,
      statusClass: 'border-info/25 bg-info-soft text-info',
    },
  ] as const

  return (
    <section
      data-slot="passkeys-panel"
      aria-labelledby="passkeys-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 grow basis-64 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="passkeys-heading" className="type-h2 text-ink">
              {t.heading}
            </h2>
            <span
              data-slot="passkey-capability-badge"
              data-capability={capability}
              className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${capabilityBadgeClass}`}
            >
              {capabilityBadgeText}
            </span>
          </div>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {capability !== 'unsupported' ? (
            <Button
              type="button"
              variant="default"
              data-action="register-passkey"
              disabled={!backendConnected || capability === 'checking' || registering}
              aria-describedby={!backendConnected ? 'passkey-backend-pending-notice' : undefined}
              onClick={() => void handleRegisterClick()}
              className="min-h-11"
            >
              {registering ? t.registeringButton : t.registerButton}
            </Button>
          ) : null}

          <Button asChild variant="outline" className="min-h-11">
            <Link href="/settings" data-action="go-to-security-settings">
              {t.goToSecuritySettings}
            </Link>
          </Button>
        </div>
      </div>

      {backendConnected ? (
        <div className="flex flex-wrap gap-3">
          {capability !== 'unsupported' ? (
            <label className="flex min-w-0 grow basis-64 flex-col gap-1 text-sm font-medium text-ink">
              {t.nicknameLabel}
              <input
                data-field="passkey-nickname"
                type="text"
                maxLength={64}
                autoComplete="off"
                value={nickname}
                onChange={(event) => setNickname(event.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm font-normal text-ink"
              />
            </label>
          ) : null}
          {codeRequired ? (
            <label className="flex min-w-0 grow basis-64 flex-col gap-1 text-sm font-medium text-ink">
              {t.codeLabel}
              <input
                data-field="passkey-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(event) => onCodeChange(event.target.value.trim())}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm font-normal text-ink"
              />
            </label>
          ) : null}
        </div>
      ) : null}

      {capability === 'unsupported' ? (
        <div
          role="status"
          data-slot="passkey-unsupported-notice"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
        >
          <p className="font-medium text-warn">{t.unsupportedNoticeTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{t.unsupportedNoticeBody}</p>
        </div>
      ) : null}

      {!backendConnected && !loading && !loadError ? (
        <div
          id="passkey-backend-pending-notice"
          role="status"
          data-slot="passkey-backend-pending"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
        >
          <p className="font-medium text-warn">{t.backendPendingTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{t.backendPendingBody}</p>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          data-slot="passkeys-load-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{t.loadErrorTitle}</p>
            <p className="text-xs text-ink-muted">{t.loadErrorBody}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-passkeys" onClick={onRetry} className="min-h-11">
            {t.retryButton}
          </Button>
        </div>
      ) : null}

      {registerNotice ? (
        <div role="status" className="rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-4 py-3 text-sm text-info">
          {registerNotice}
        </div>
      ) : null}

      {receiptMessage ? (
        <div
          role="status"
          data-slot="passkeys-receipt"
          className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
        >
          {receiptMessage}
        </div>
      ) : null}

      <div className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
        <h3 className="text-sm font-semibold text-ink">{t.checklistHeading}</h3>
        <ul data-slot="passkey-checklist" className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {checklistRows.map((row) => (
            <li
              key={row.id}
              data-checklist-item={row.id}
              className="flex flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink">{row.title}</span>
                <span className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2 py-0.5 text-xs font-medium ${row.statusClass}`}>
                  {row.statusText}
                </span>
              </div>
              <p className="text-xs leading-5 text-ink-muted">{row.desc}</p>
            </li>
          ))}
        </ul>
      </div>

      {backendConnected ? (
        passkeys.length === 0 ? (
          <div data-slot="passkey-empty-state" className="rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas p-5 text-center">
            <p className="text-sm font-medium text-ink">{t.emptyStateTitle}</p>
            <p className="mt-1 text-xs text-ink-muted">{t.emptyStateBody}</p>
          </div>
        ) : (
          <ul data-slot="passkey-list" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
            {passkeys.map((pk) => {
              const regTime = formatSessionTimestamp(pk.registeredAt, locale, t.neverUsedLabel)
              const usedTime = pk.lastUsedAt ? formatSessionTimestamp(pk.lastUsedAt, locale, t.neverUsedLabel) : t.neverUsedLabel

              return (
                <li
                  key={pk.code}
                  data-slot="passkey-item"
                  data-passkey-code={pk.code}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink [overflow-wrap:anywhere]">{pk.nickname}</span>
                      <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{pk.code}</span>
                      <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs text-ink-muted">{pk.providerName}</span>
                    </div>
                    <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                      <div className="flex items-center gap-1">
                        <dt>{t.registeredAtLabel}:</dt>
                        <dd>{regTime}</dd>
                      </div>
                      <div className="flex items-center gap-1">
                        <dt>{t.lastUsedAtLabel}:</dt>
                        <dd>{usedTime}</dd>
                      </div>
                    </dl>
                  </div>

                  <div className="flex shrink-0 items-center">
                    <Button
                      type="button"
                      variant="outline"
                      data-action="delete-passkey"
                      onClick={(event) => {
                        deleteTriggerRef.current = event.currentTarget
                        setPendingDelete(pk)
                      }}
                      className="min-h-11"
                    >
                      {t.deletePasskeyButton}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingDelete(null)
        }}
        locale={locale}
        tone="danger"
        title={t.deleteConfirmTitle}
        description={t.deleteConfirmDescription}
        summaryItems={
          pendingDelete
            ? [
                { label: t.deleteConfirmSummaryName, value: `${pendingDelete.nickname} (${pendingDelete.code})` },
                { label: t.deleteConfirmSummaryProvider, value: pendingDelete.providerName },
              ]
            : []
        }
        consequences={[t.deleteConfirmConsequence1, t.deleteConfirmConsequence2]}
        confirmLabel={t.deleteConfirmSubmit}
        cancelLabel={t.deleteConfirmCancel}
        returnFocusRef={deleteTriggerRef}
        onConfirm={async () => {
          if (!pendingDelete) return
          await onDeletePasskey(pendingDelete)
        }}
      />
    </section>
  )
}
