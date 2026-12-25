'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog, type ConfirmSummaryItem } from '@/components/ui/confirm-dialog'
import {
  canDirectlyRevokeSession,
  type DeviceFormFactor,
  formatSessionTimestamp,
  type SecurityDiagnosticsMessages,
  type SecurityPasskeyRecord,
  type SecuritySessionRecord,
  validatePasskeyNickname,
  type WebAuthnCapabilityState,
} from './security-diagnostics-model'

export interface SessionsPasskeysSectionProps {
  readonly locale: EnabledAdminLocale
  readonly copy: SecurityDiagnosticsMessages
  readonly readOnly: boolean
  readonly sessions: readonly SecuritySessionRecord[]
  readonly sessionsBackendConnected: boolean
  readonly sessionsLoading: boolean
  readonly sessionsLoadError: boolean
  readonly sessionsReceipt: string | null
  readonly sessionsActionError: string | null
  readonly onRetrySessions: () => void
  readonly onRevokeSingleSession: (target: SecuritySessionRecord) => Promise<void>
  readonly onRevokeAllOtherSessions: () => Promise<void>
  readonly onRevokeCurrentSession: () => Promise<void>
  readonly capability: WebAuthnCapabilityState
  readonly registeredKeys: readonly SecurityPasskeyRecord[]
  readonly webauthnBackendConnected: boolean
  readonly passkeysLoadError: boolean
  readonly passkeysReceipt: string | null
  readonly passkeysNotice: string | null
  readonly onRetryPasskeys: () => void
  readonly onRegisterPasskey: (nickname: string) => Promise<boolean>
  readonly codeRequired: boolean
  readonly code: string
  readonly onCodeChange: (code: string) => void
  readonly onDeletePasskey: (target: SecurityPasskeyRecord) => Promise<void>
}

type PendingSessionConfirm =
  | { readonly kind: 'single'; readonly session: SecuritySessionRecord }
  | { readonly kind: 'others'; readonly count: number }
  | { readonly kind: 'current'; readonly session: SecuritySessionRecord }
  | null

export function SessionsPasskeysSection({
  locale,
  copy,
  readOnly,
  sessions,
  sessionsBackendConnected,
  sessionsLoading,
  sessionsLoadError,
  sessionsReceipt,
  sessionsActionError,
  onRetrySessions,
  onRevokeSingleSession,
  onRevokeAllOtherSessions,
  onRevokeCurrentSession,
  capability,
  registeredKeys,
  webauthnBackendConnected,
  passkeysLoadError,
  passkeysReceipt,
  passkeysNotice,
  onRetryPasskeys,
  onRegisterPasskey,
  codeRequired,
  code,
  onCodeChange,
  onDeletePasskey,
}: SessionsPasskeysSectionProps) {
  const tSessions = copy.sessions
  const tWebauthn = copy.webauthn
  const baseId = useId()
  const nicknameInputId = `${baseId}-passkey-nickname`
  const nicknameHintId = `${baseId}-passkey-nickname-hint`
  const nicknameErrorId = `${baseId}-passkey-nickname-error`

  const sessionTriggerRef = useRef<HTMLElement | null>(null)
  const deleteKeyTriggerRef = useRef<HTMLElement | null>(null)
  const nicknameInputRef = useRef<HTMLInputElement>(null)
  const registerInFlightRef = useRef(false)

  const [pendingSessionConfirm, setPendingSessionConfirm] = useState<PendingSessionConfirm>(null)
  const [pendingDeleteKey, setPendingDeleteKey] = useState<SecurityPasskeyRecord | null>(null)

  const [nickname, setNickname] = useState('')
  const [nicknameTouched, setNicknameTouched] = useState(false)
  const [registerAttempted, setRegisterAttempted] = useState(false)
  const [registering, setRegistering] = useState(false)

  const otherSessions = sessions.filter((item) => canDirectlyRevokeSession(item))
  const nicknameCheck = validatePasskeyNickname(nickname)
  const showNicknameError = (nicknameTouched || registerAttempted) && !nicknameCheck.valid

  const formFactorLabelOf = (kind: DeviceFormFactor): string => {
    if (kind === 'MOBILE') return tSessions.formFactorMobile
    if (kind === 'TABLET') return tSessions.formFactorTablet
    return tSessions.formFactorDesktop
  }

  const resolveDeviceName = (session: SecuritySessionRecord): string => {
    if (session.deviceLabel.trim()) return session.deviceLabel
    return session.isCurrent ? tSessions.defaultCurrentDeviceLabel : tSessions.unknownDeviceLabel
  }

  const sessionDialogSummary: readonly ConfirmSummaryItem[] =
    pendingSessionConfirm?.kind === 'single' || pendingSessionConfirm?.kind === 'current'
      ? [
          {
            label: tSessions.confirmSummaryDevice,
            value: `${resolveDeviceName(pendingSessionConfirm.session)} (${pendingSessionConfirm.session.code})`,
          },
          {
            label: tSessions.confirmSummaryClient,
            value: `${pendingSessionConfirm.session.browser || tSessions.unknownBrowser} · ${pendingSessionConfirm.session.os || tSessions.unknownOs}`,
          },
          {
            label: tSessions.confirmSummaryRegion,
            value: pendingSessionConfirm.session.region || (pendingSessionConfirm.session.isCurrent ? tSessions.regionCurrentBrowser : tSessions.regionUnknown),
          },
          {
            label: tSessions.confirmSummaryLastActive,
            value: formatSessionTimestamp(pendingSessionConfirm.session.lastActiveAt, locale, tSessions.lastActiveJustNow),
          },
        ]
      : pendingSessionConfirm?.kind === 'others'
        ? [
            { label: tSessions.confirmAllSummaryCount, value: String(pendingSessionConfirm.count) },
            { label: tSessions.confirmAllSummaryRetained, value: tSessions.confirmAllRetainedValue },
          ]
        : []

  const sessionDialogConsequences: readonly string[] =
    pendingSessionConfirm?.kind === 'single'
      ? [tSessions.confirmSingleConsequence1, tSessions.confirmSingleConsequence2]
      : pendingSessionConfirm?.kind === 'others'
        ? [tSessions.confirmAllConsequence1, tSessions.confirmAllConsequence2]
        : pendingSessionConfirm?.kind === 'current'
          ? [tSessions.confirmCurrentConsequence1, tSessions.confirmCurrentConsequence2]
          : []

  const handleRegisterSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (readOnly || capability !== 'supported' || !webauthnBackendConnected || registerInFlightRef.current) return
    setRegisterAttempted(true)

    const validation = validatePasskeyNickname(nickname)
    if (!validation.valid) {
      nicknameInputRef.current?.focus()
      return
    }

    registerInFlightRef.current = true
    setRegistering(true)
    try {
      const ok = await onRegisterPasskey(validation.trimmed)
      if (ok) {
        setNickname('')
        setNicknameTouched(false)
        setRegisterAttempted(false)
      }
    } finally {
      registerInFlightRef.current = false
      setRegistering(false)
    }
  }

  const capabilityBadgeText =
    capability === 'supported'
      ? tWebauthn.capabilitySupportedBadge
      : capability === 'unsupported'
        ? tWebauthn.capabilityUnsupportedBadge
        : tWebauthn.capabilityCheckingBadge

  const capabilityBadgeTone =
    capability === 'supported'
      ? 'border-ok/25 bg-ok-soft text-ok'
      : capability === 'unsupported'
        ? 'border-warn/25 bg-warn-soft text-warn'
        : 'border-line bg-surface-muted text-ink-muted'

  return (
    <div className="min-w-0 space-y-6">
      {/* 1. 登录设备会话管理 */}
      <section
        data-slot="sessions-panel"
        aria-labelledby={`${baseId}-sessions-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 grow basis-64 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={`${baseId}-sessions-heading`} className="type-h2 text-ink">
                {tSessions.heading}
              </h2>
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                {tSessions.activeCountBadge}: {sessions.length}
              </span>
            </div>
            <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{tSessions.description}</p>
          </div>

          <Button
            type="button"
            variant="outline"
            data-action="revoke-other-sessions"
            disabled={otherSessions.length === 0 || sessionsLoading || readOnly}
            onClick={(event) => {
              if (otherSessions.length === 0 || readOnly) return
              sessionTriggerRef.current = event.currentTarget
              setPendingSessionConfirm({ kind: 'others', count: otherSessions.length })
            }}
            className="min-h-11"
          >
            {tSessions.revokeOtherSessionsButton}
          </Button>
        </div>

        {!sessionsBackendConnected && !sessionsLoadError ? (
          <div
            role="status"
            data-slot="sessions-backend-pending"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
          >
            <p className="font-medium text-warn">{tSessions.backendPendingTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{tSessions.backendPendingBody}</p>
          </div>
        ) : null}

        {sessionsLoadError ? (
          <div
            role="alert"
            data-slot="sessions-load-error"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium">{tSessions.loadErrorTitle}</p>
              <p className="text-xs text-ink-muted">{tSessions.loadErrorBody}</p>
            </div>
            <Button type="button" variant="outline" data-action="retry-sessions" onClick={onRetrySessions} className="min-h-11">
              {tSessions.retryButton}
            </Button>
          </div>
        ) : null}

        {sessionsActionError ? (
          <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
            {sessionsActionError}
          </div>
        ) : null}

        {sessionsReceipt ? (
          <div
            role="status"
            data-slot="sessions-receipt"
            className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
          >
            {sessionsReceipt}
          </div>
        ) : null}

        <ul data-slot="device-sessions-list" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
          {sessions.map((session) => {
            const displayLabel = resolveDeviceName(session)
            const formattedTime = formatSessionTimestamp(session.lastActiveAt, locale, tSessions.lastActiveJustNow)
            const browserText = session.browser || tSessions.unknownBrowser
            const osText = session.os || tSessions.unknownOs
            const regionText = session.region || (session.isCurrent ? tSessions.regionCurrentBrowser : tSessions.regionUnknown)

            return (
              <li
                key={session.code}
                data-slot="device-session-item"
                data-session-code={session.code}
                data-current-session={session.isCurrent ? 'true' : 'false'}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink [overflow-wrap:anywhere]">{displayLabel}</span>
                    <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{session.code}</span>
                    <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 text-xs text-ink-muted">
                      {formFactorLabelOf(session.formFactor)}
                    </span>
                    {session.isCurrent ? (
                      <span
                        data-slot="current-session-badge"
                        className="inline-flex items-center rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok"
                      >
                        {tSessions.currentSessionBadge}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">
                    {browserText} · {osText} · {regionText} · {tSessions.lastActiveLabel}: {formattedTime}
                  </p>
                </div>

                <div className="flex shrink-0 items-center">
                  {session.isCurrent ? (
                    <Button
                      type="button"
                      variant="outline"
                      data-action="revoke-current-session"
                      disabled={sessionsLoading}
                      onClick={(event) => {
                        sessionTriggerRef.current = event.currentTarget
                        setPendingSessionConfirm({ kind: 'current', session })
                      }}
                      className="min-h-11"
                    >
                      {tSessions.revokeCurrentButton}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      data-action="revoke-session"
                      disabled={sessionsLoading || readOnly}
                      onClick={(event) => {
                        if (readOnly) return
                        sessionTriggerRef.current = event.currentTarget
                        setPendingSessionConfirm({ kind: 'single', session })
                      }}
                      className="min-h-11"
                    >
                      {tSessions.revokeSingleButton}
                    </Button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>

        <ConfirmDialog
          open={pendingSessionConfirm !== null}
          onOpenChange={(open) => {
            if (!open) setPendingSessionConfirm(null)
          }}
          locale={locale}
          tone="danger"
          returnFocusRef={sessionTriggerRef}
          title={
            pendingSessionConfirm?.kind === 'current'
              ? tSessions.confirmCurrentTitle
              : pendingSessionConfirm?.kind === 'others'
                ? tSessions.confirmAllTitle
                : tSessions.confirmSingleTitle
          }
          description={
            pendingSessionConfirm?.kind === 'current'
              ? tSessions.confirmCurrentDescription
              : pendingSessionConfirm?.kind === 'others'
                ? tSessions.confirmAllDescription
                : tSessions.confirmSingleDescription
          }
          summaryItems={sessionDialogSummary}
          consequences={sessionDialogConsequences}
          confirmLabel={
            pendingSessionConfirm?.kind === 'current'
              ? tSessions.confirmCurrentConfirmLabel
              : pendingSessionConfirm?.kind === 'others'
                ? tSessions.confirmAllConfirmLabel
                : tSessions.confirmSingleConfirmLabel
          }
          cancelLabel={pendingSessionConfirm?.kind === 'current' ? tSessions.confirmCurrentCancelLabel : tSessions.confirmSingleCancelLabel}
          onConfirm={async () => {
            if (!pendingSessionConfirm) return
            if (pendingSessionConfirm.kind === 'single') {
              await onRevokeSingleSession(pendingSessionConfirm.session)
            } else if (pendingSessionConfirm.kind === 'others') {
              await onRevokeAllOtherSessions()
            } else {
              await onRevokeCurrentSession()
            }
          }}
        />
      </section>

      {/* 2. 通行密钥（WebAuthn Passkeys）探测与管理 */}
      <section
        data-slot="passkeys-panel"
        aria-labelledby={`${baseId}-passkeys-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 grow basis-64 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={`${baseId}-passkeys-heading`} className="type-h2 text-ink">
                {tWebauthn.heading}
              </h2>
              <span
                data-slot="passkey-capability-badge"
                data-capability={capability}
                className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${capabilityBadgeTone}`}
              >
                {capabilityBadgeText}
              </span>
            </div>
            <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{tWebauthn.description}</p>
          </div>
        </div>

        {capability === 'unsupported' ? (
          <div
            role="status"
            data-slot="passkey-unsupported-notice"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
          >
            <p className="font-medium text-warn">{tWebauthn.unsupportedNoticeTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{tWebauthn.unsupportedNoticeBody}</p>
          </div>
        ) : (
          <form data-slot="passkey-register-form" noValidate onSubmit={(event) => void handleRegisterSubmit(event)} className="space-y-2.5">
            <label htmlFor={nicknameInputId} className="block text-sm font-medium text-ink">
              {tWebauthn.nicknameLabel}
            </label>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1 space-y-1.5">
                <input
                  ref={nicknameInputRef}
                  id={nicknameInputId}
                  data-field="passkey-nickname"
                  type="text"
                  maxLength={64}
                  autoComplete="off"
                  disabled={readOnly || !webauthnBackendConnected || registering || capability === 'checking'}
                  value={nickname}
                  onChange={(event) => setNickname(event.target.value)}
                  onBlur={() => {
                    if (nickname.length > 0) setNicknameTouched(true)
                  }}
                  placeholder={tWebauthn.nicknamePlaceholder}
                  aria-invalid={showNicknameError ? 'true' : 'false'}
                  aria-describedby={showNicknameError ? `${nicknameHintId} ${nicknameErrorId}` : nicknameHintId}
                  className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle aria-invalid:border-danger disabled:opacity-55"
                />
                <p id={nicknameHintId} className="text-xs text-ink-muted">
                  {tWebauthn.nicknameHint}
                </p>
                {showNicknameError ? (
                  <p id={nicknameErrorId} data-slot="passkey-nickname-error" role="alert" className="text-xs font-medium text-danger">
                    {tWebauthn.nicknameError}
                  </p>
                ) : null}
              </div>

              <Button
                type="submit"
                variant="default"
                data-action="register-passkey"
                disabled={readOnly || !webauthnBackendConnected || capability === 'checking' || registering}
                aria-busy={registering ? 'true' : undefined}
                className="min-h-11 shrink-0"
              >
                {registering ? tWebauthn.registeringButton : tWebauthn.registerButton}
              </Button>
            </div>
          </form>
        )}

        {!webauthnBackendConnected && !passkeysLoadError ? (
          <div
            role="status"
            data-slot="passkey-backend-pending"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
          >
            <p className="font-medium text-warn">{tWebauthn.backendPendingTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{tWebauthn.backendPendingBody}</p>
          </div>
        ) : null}

        {passkeysLoadError ? (
          <div
            role="alert"
            data-slot="passkeys-load-error"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium">{tWebauthn.loadErrorTitle}</p>
              <p className="text-xs text-ink-muted">{tWebauthn.loadErrorBody}</p>
            </div>
            <Button type="button" variant="outline" data-action="retry-passkeys" onClick={onRetryPasskeys} className="min-h-11">
              {tWebauthn.retryButton}
            </Button>
          </div>
        ) : null}

        {passkeysNotice ? (
          <div
            role="status"
            data-slot="passkeys-notice"
            className="rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-4 py-3 text-sm text-info"
          >
            {passkeysNotice}
          </div>
        ) : null}

        {passkeysReceipt ? (
          <div
            role="status"
            data-slot="passkeys-receipt"
            className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
          >
            {passkeysReceipt}
          </div>
        ) : null}

        {codeRequired && webauthnBackendConnected ? (
          <label className="flex flex-col gap-1 text-sm font-medium text-ink">
            {tWebauthn.codeLabel}
            <input
              data-field="passkey-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              disabled={readOnly}
              value={code}
              onChange={(event) => onCodeChange(event.target.value.trim())}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm font-normal text-ink disabled:opacity-55"
            />
          </label>
        ) : null}

        {!webauthnBackendConnected ? null : registeredKeys.length === 0 ? (
          <div data-slot="passkeys-empty" className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-4 py-5 text-center">
            <p className="text-sm font-medium text-ink">{tWebauthn.emptyTitle}</p>
            <p className="mt-1 text-xs text-ink-muted">{tWebauthn.emptyBody}</p>
          </div>
        ) : (
          <ul data-slot="passkeys-list" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
            {registeredKeys.map((item) => {
              const regTime = formatSessionTimestamp(item.registeredAt, locale, tWebauthn.neverUsedText)
              const usedTime = item.lastUsedAt ? formatSessionTimestamp(item.lastUsedAt, locale, tWebauthn.neverUsedText) : tWebauthn.neverUsedText

              return (
                <li
                  key={item.code}
                  data-slot="passkey-item"
                  data-passkey-code={item.code}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink [overflow-wrap:anywhere]">{item.nickname}</span>
                      <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{item.code}</span>
                      <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs text-ink-muted">
                        {item.providerName}
                      </span>
                    </div>
                    <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">
                      {tWebauthn.registeredAtLabel}: {regTime} · {tWebauthn.lastUsedAtLabel}: {usedTime}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center">
                    <Button
                      type="button"
                      variant="outline"
                      data-action="delete-passkey"
                      disabled={readOnly}
                      onClick={(event) => {
                        if (readOnly) return
                        deleteKeyTriggerRef.current = event.currentTarget
                        setPendingDeleteKey(item)
                      }}
                      className="min-h-11"
                    >
                      {tWebauthn.deleteButton}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        <ConfirmDialog
          open={pendingDeleteKey !== null}
          onOpenChange={(open) => {
            if (!open) setPendingDeleteKey(null)
          }}
          locale={locale}
          tone="danger"
          returnFocusRef={deleteKeyTriggerRef}
          title={tWebauthn.confirmDeleteTitle}
          description={tWebauthn.confirmDeleteDescription}
          summaryItems={
            pendingDeleteKey
              ? [
                  { label: tWebauthn.confirmDeleteSummaryName, value: `${pendingDeleteKey.nickname} (${pendingDeleteKey.code})` },
                  { label: tWebauthn.confirmDeleteSummaryProvider, value: pendingDeleteKey.providerName },
                ]
              : []
          }
          consequences={[tWebauthn.confirmDeleteConsequence1, tWebauthn.confirmDeleteConsequence2]}
          confirmLabel={tWebauthn.confirmDeleteConfirmLabel}
          onConfirm={async () => {
            if (!pendingDeleteKey) return
            await onDeletePasskey(pendingDeleteKey)
          }}
        />
      </section>
    </div>
  )
}
