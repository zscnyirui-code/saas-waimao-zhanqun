'use client'

import type { Role } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toShortOffboardRef, validateSixDigitDynamicCode } from '@/app/team/member-offboard/member-offboard-model'
import { ReaderTime } from '@/components/local-time'
import { StepUpCodeField } from '@/components/step-up-code-field'
import { Button } from '@/components/ui/button'
import { ConfirmDialog, type ConfirmSummaryItem } from '@/components/ui/confirm-dialog'
import { ForbiddenStateCard } from './forbidden-state'
import {
  canActorManageMembers,
  canActorRemoveTargetMember,
  formatSecurityTimestamp,
  type RemovableMemberRecord,
  type RemovedMemberReceipt,
  type RolesDevicesMessages,
} from './roles-devices-model'

export interface MemberSessionRevocationPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: RolesDevicesMessages
  readonly backendConnected: boolean
  readonly permissionDenied: boolean
  readonly actorRole: Role | null
  readonly members: readonly RemovableMemberRecord[]
  readonly loading: boolean
  readonly loadError: boolean
  readonly removedReceipt: RemovedMemberReceipt | null
  readonly onDismissReceipt: () => void
  readonly onRetry: () => void
  readonly onRemoveMember: (member: RemovableMemberRecord, stepUpCode?: string) => Promise<void>
  readonly stepUpRequired?: boolean
}

export function MemberSessionRevocationPanel({
  locale,
  copy,
  backendConnected,
  permissionDenied,
  actorRole,
  members,
  loading,
  loadError,
  removedReceipt,
  onDismissReceipt,
  onRetry,
  onRemoveMember,
  stepUpRequired = false,
}: MemberSessionRevocationPanelProps) {
  const t = copy.memberRevocation
  const activeTriggerRef = useRef<HTMLElement | null>(null)
  const [pendingMember, setPendingMember] = useState<RemovableMemberRecord | null>(null)
  const [stepUpCode, setStepUpCode] = useState('')
  // the person picked on the members page (?member=MBR-…)
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => setPicked(new URLSearchParams(window.location.search).get('member')), [])
  const focusPicked = useCallback((button: HTMLButtonElement | null) => button?.focus(), [])

  const canManage = canActorManageMembers(actorRole, permissionDenied)
  const showForbidden = permissionDenied || (backendConnected && !canManage)

  const roleLabelOf = (role: Role): string => copy.roles[role]

  const resolveDisplayName = (member: RemovableMemberRecord): string => member.name.trim() || t.unnamedMember

  const confirmSummaryItems: readonly ConfirmSummaryItem[] = pendingMember
    ? [
        { label: t.confirmSummaryMember, value: `${resolveDisplayName(pendingMember)} (${pendingMember.code})` },
        { label: t.confirmSummaryEmail, value: pendingMember.email },
        { label: t.confirmSummaryRole, value: roleLabelOf(pendingMember.role) },
      ]
    : []

  const formatRemovedReceiptBody = (receipt: RemovedMemberReceipt): string => {
    if (receipt.revokedSessionsCount !== null) {
      return t.removedReceiptBodyWithCount
        .replace('{name}', receipt.memberName)
        .replace('{email}', receipt.memberEmail)
        .replace('{count}', String(receipt.revokedSessionsCount))
    }
    return t.removedReceiptBodyDefault.replace('{name}', receipt.memberName).replace('{email}', receipt.memberEmail)
  }

  return (
    <section
      data-slot="member-revocation-panel"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="type-h2 text-ink">{t.heading}</h2>
            {backendConnected && canManage ? (
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                {t.activeCountBadge}: {members.filter((member) => member.status !== 'SUSPENDED').length}
              </span>
            ) : null}
          </div>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
        </div>
      </div>

      {!backendConnected && !loadError && !showForbidden ? (
        <div
          role="status"
          data-slot="members-manage-backend-pending"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
        >
          <p className="font-medium text-warn">{t.backendPendingTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{t.backendPendingBody}</p>
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          data-slot="members-manage-load-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{t.loadErrorTitle}</p>
            <p className="text-xs text-ink-muted">{t.loadErrorBody}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-members-manage" onClick={onRetry} className="min-h-11">
            {t.retryButton}
          </Button>
        </div>
      ) : null}

      {removedReceipt ? (
        <div
          role="status"
          data-slot="member-removed-receipt"
          className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3.5 text-sm text-ink"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-ok">{t.removedReceiptTitle}</p>
            <p className="text-sm leading-5 text-ink [overflow-wrap:anywhere]">{formatRemovedReceiptBody(removedReceipt)}</p>
            <p className="text-xs text-ink-muted">
              {t.removedReceiptMetaRole.replace('{role}', roleLabelOf(removedReceipt.previousRole)).replace('{code}', removedReceipt.memberCode)}
            </p>
          </div>
          <Button type="button" variant="outline" data-action="dismiss-removed-receipt" onClick={onDismissReceipt} className="min-h-11">
            {t.dismissReceiptButton}
          </Button>
        </div>
      ) : null}

      {showForbidden ? (
        <ForbiddenStateCard locale={locale} scope="action" missingPermission="member.manage" actorRole={actorRole} backHref="/settings" />
      ) : null}

      {backendConnected && canManage && !loadError ? (
        members.length === 0 ? (
          <div data-slot="members-manage-empty" className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-8 text-center">
            <p className="text-sm font-medium text-ink">{t.emptyTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{t.emptyBody}</p>
          </div>
        ) : (
          <div data-slot="removable-members-table" className="@container w-full min-w-0">
            <table className="block w-full border-collapse text-left md:table">
              <caption className="sr-only">{t.tableCaption}</caption>
              <thead className="hidden border-b border-line bg-surface-muted md:table-header-group">
                <tr>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colMember}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colEmail}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colRole}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colLastLogin}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                    {t.colStatus}
                  </th>
                  <th scope="col" className="px-4 py-3 text-right text-xs font-medium text-ink-muted">
                    {t.colAction}
                  </th>
                </tr>
              </thead>
              <tbody className="block space-y-3 md:table-row-group md:space-y-0 md:divide-y md:divide-line">
                {members.map((member) => {
                  const displayName = resolveDisplayName(member)
                  const lastLoginText = formatSecurityTimestamp(member.lastLoginAt, locale, member.lastLoginHidden ? t.lastLoginHidden : t.neverLoggedIn)
                  const isSuspended = member.status === 'SUSPENDED'
                  const guard = canActorRemoveTargetMember(actorRole, member, permissionDenied)
                  const selected = picked !== null && toShortOffboardRef(member.targetId, 'MBR') === picked

                  return (
                    <tr
                      key={member.code}
                      data-slot="removable-member-row"
                      data-member-code={member.code}
                      data-selected={selected || undefined}
                      className="block rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 data-selected:bg-brand-soft md:table-row md:rounded-none md:border-0 md:bg-transparent md:p-0"
                    >
                      <th scope="row" className="block pb-2 font-medium text-ink md:table-cell md:px-4 md:py-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="[overflow-wrap:anywhere]">{displayName}</span>
                          <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs font-normal text-ink-muted">{member.code}</span>
                          {member.isCurrentUser ? (
                            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-brand/25 bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-strong">
                              {t.currentUserBadge}
                            </span>
                          ) : null}
                        </div>
                      </th>

                      <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm text-ink md:table-cell md:px-4 md:py-3.5">
                        <span className="text-xs font-medium text-ink-muted md:hidden">{t.colEmail}</span>
                        <span className="min-w-0 font-mono text-xs text-ink [overflow-wrap:anywhere]">{member.email}</span>
                      </td>

                      <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm md:table-cell md:px-4 md:py-3.5">
                        <span className="text-xs font-medium text-ink-muted md:hidden">{t.colRole}</span>
                        <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink">
                          {roleLabelOf(member.role)}
                        </span>
                      </td>

                      <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm text-ink-muted md:table-cell md:px-4 md:py-3.5">
                        <span className="text-xs font-medium text-ink-muted md:hidden">{t.colLastLogin}</span>
                        <span className="text-xs text-ink-muted">
                          <ReaderTime value={lastLoginText} />
                        </span>
                      </td>

                      <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm md:table-cell md:px-4 md:py-3.5">
                        <span className="text-xs font-medium text-ink-muted md:hidden">{t.colStatus}</span>
                        <span
                          className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${
                            isSuspended ? 'border-warn/25 bg-warn-soft text-warn' : 'border-ok/25 bg-ok-soft text-ok'
                          }`}
                        >
                          {isSuspended ? t.statusSuspended : t.statusActive}
                        </span>
                      </td>

                      <td className="flex flex-wrap items-center justify-between gap-2 pt-2 md:table-cell md:px-4 md:py-3.5 md:text-right">
                        <span className="text-xs font-medium text-ink-muted md:hidden">{t.colAction}</span>
                        {isSuspended ? (
                          <span aria-hidden="true" className="text-ink-muted">
                            —
                          </span>
                        ) : guard.allowed ? (
                          <Button
                            type="button"
                            variant="outline"
                            data-action="remove-member"
                            ref={selected ? focusPicked : undefined}
                            disabled={loading}
                            onClick={(event) => {
                              activeTriggerRef.current = event.currentTarget
                              setStepUpCode('')
                              setPendingMember(member)
                            }}
                            className="min-h-11 border-danger/30 text-danger hover:bg-danger-soft"
                          >
                            {t.removeMemberButton}
                            <span className="sr-only"> {displayName}</span>
                          </Button>
                        ) : (
                          <Button type="button" variant="outline" data-action="member-remove-protected" disabled className="min-h-11">
                            {guard.reason === 'cannot_remove_self' ? t.protectedSelfButton : t.protectedOwnerButton}
                          </Button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      <ConfirmDialog
        open={pendingMember !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingMember(null)
        }}
        locale={locale}
        tone="danger"
        title={t.confirmTitle}
        description={t.confirmDescription}
        summaryItems={confirmSummaryItems}
        consequences={[t.confirmConsequenceRevokeSessions, t.confirmConsequenceImmediateInvalidation]}
        confirmLabel={t.confirmSubmit}
        cancelLabel={t.confirmCancel}
        returnFocusRef={activeTriggerRef}
        confirmDisabled={stepUpRequired && !validateSixDigitDynamicCode(stepUpCode)}
        onConfirm={async () => {
          if (!pendingMember) return
          if (!stepUpRequired) {
            await onRemoveMember(pendingMember)
            return
          }
          try {
            await onRemoveMember(pendingMember, stepUpCode.trim())
          } finally {
            // a code is good once
            setStepUpCode('')
          }
        }}
      >
        {stepUpRequired && pendingMember ? <StepUpCodeField locale={locale} value={stepUpCode} error={null} onChange={setStepUpCode} /> : null}
      </ConfirmDialog>
    </section>
  )
}
