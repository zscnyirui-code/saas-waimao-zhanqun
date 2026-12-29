'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { ConfirmDialog, type ConfirmSummaryItem } from '@/components/ui/confirm-dialog'
import { formatMemberTimestamp, type MembersInviteMessages, type PendingInviteRecord } from './members-invite-model'

export interface PendingInvitesPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: MembersInviteMessages
  readonly invites: readonly PendingInviteRecord[]
  readonly canManage: boolean
  readonly resendingCode: string | null
  readonly onResend: (invite: PendingInviteRecord) => Promise<void>
  readonly onRevoke: (invite: PendingInviteRecord) => Promise<void>
}

export function PendingInvitesPanel({ locale, copy, invites, canManage, resendingCode, onResend, onRevoke }: PendingInvitesPanelProps) {
  const p = copy.pendingInvites
  const activeTriggerRef = useRef<HTMLElement | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<PendingInviteRecord | null>(null)

  const summaryItems: readonly ConfirmSummaryItem[] = revokeTarget
    ? [
        { label: p.revokeSummaryEmail, value: revokeTarget.email },
        { label: p.revokeSummaryRole, value: copy.roles[revokeTarget.role] },
      ]
    : []

  return (
    <section
      data-slot="pending-invites-section"
      aria-labelledby="pending-invites-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="pending-invites-heading" className="type-h2 text-ink">
              {p.heading}
            </h2>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {invites.length} {p.countSuffix}
            </span>
          </div>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{p.description}</p>
        </div>
      </div>

      {invites.length === 0 ? (
        <div
          data-slot="pending-invites-empty"
          className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-6 text-center text-sm text-ink-muted"
        >
          {p.emptyBody}
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
          {invites.map((invite) => {
            const issuedText = formatMemberTimestamp(invite.createdAt, locale, '—')
            const expiresText = formatMemberTimestamp(invite.expiresAt, locale, '—')
            const isResending = resendingCode === invite.code

            return (
              <li
                key={invite.code}
                data-slot="pending-invite-item"
                data-invite-code={invite.code}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium text-ink [overflow-wrap:anywhere]">{invite.email}</span>
                    <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{invite.code}</span>
                    <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink">
                      {copy.roles[invite.role]}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${
                        invite.isExpired ? 'border-warn/25 bg-warn-soft text-warn' : 'border-info/25 bg-info-soft text-info'
                      }`}
                    >
                      {copy.inviteStatuses[invite.status]}
                    </span>
                  </div>

                  <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                    <div className="flex items-center gap-1">
                      <dt>{p.issuedAtLabel}:</dt>
                      <dd>
                        <ReaderTime value={issuedText} />
                      </dd>
                    </div>
                    <div className="flex items-center gap-1">
                      <dt>{p.expiresAtLabel}:</dt>
                      <dd>
                        <ReaderTime value={expiresText} />
                      </dd>
                    </div>
                  </dl>
                </div>

                {canManage ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      data-action="resend-invite"
                      disabled={isResending}
                      aria-busy={isResending ? 'true' : undefined}
                      onClick={() => void onResend(invite)}
                      className="min-h-11"
                    >
                      {isResending ? p.resendingButton : p.resendButton}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      data-action="revoke-invite"
                      disabled={isResending}
                      onClick={(event) => {
                        activeTriggerRef.current = event.currentTarget
                        setRevokeTarget(invite)
                      }}
                      className="min-h-11 text-danger hover:text-danger"
                    >
                      {p.revokeButton}
                    </Button>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRevokeTarget(null)
        }}
        locale={locale}
        tone="danger"
        title={p.revokeConfirmTitle}
        description={p.revokeConfirmDescription}
        summaryItems={summaryItems}
        consequences={[p.revokeConsequence1, p.revokeConsequence2]}
        confirmLabel={p.revokeConfirmSubmit}
        cancelLabel={p.revokeConfirmCancel}
        returnFocusRef={activeTriggerRef}
        onConfirm={async () => {
          if (!revokeTarget) return
          await onRevoke(revokeTarget)
        }}
      />
    </section>
  )
}
