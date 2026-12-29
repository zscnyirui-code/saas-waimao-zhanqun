'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { toShortOffboardRef } from '@/app/team/member-offboard/member-offboard-model'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import {
  type AssignableInviteRole,
  formatMemberTimestamp,
  isAssignableInviteRole,
  type MemberRole,
  type MembersInviteMessages,
  type WorkspaceMemberRecord,
} from './members-invite-model'

export interface MembersDirectoryPanelProps {
  readonly locale: EnabledAdminLocale
  readonly copy: MembersInviteMessages
  readonly members: readonly WorkspaceMemberRecord[]
  readonly activeSeats: number
  readonly seatLimit: number
  readonly backendConnected: boolean
  readonly canManage: boolean
  readonly actorRole: MemberRole | null
  readonly seatCapReached: boolean
  readonly loading: boolean
  readonly assignableRoles: readonly AssignableInviteRole[]
  readonly roleDrafts: Readonly<Record<string, { readonly role: AssignableInviteRole }>>
  readonly savingRole: boolean
  readonly onChooseRole: (member: WorkspaceMemberRecord, role: AssignableInviteRole) => void
  readonly onSaveRole: (member: WorkspaceMemberRecord) => void
  readonly onCancelRole: (member: WorkspaceMemberRecord) => void
  readonly onOpenInviteDialog: (trigger: HTMLButtonElement) => void
  readonly onRestore: (member: WorkspaceMemberRecord, trigger: HTMLButtonElement) => void
}

export function MembersDirectoryPanel({
  locale,
  copy,
  members,
  activeSeats,
  seatLimit,
  backendConnected,
  canManage,
  actorRole,
  seatCapReached,
  loading,
  assignableRoles,
  roleDrafts,
  savingRole,
  onChooseRole,
  onSaveRole,
  onCancelRole,
  onOpenInviteDialog,
  onRestore,
}: MembersDirectoryPanelProps) {
  const d = copy.directory

  const roleLabelOf = (role: MemberRole): string => copy.roles[role]

  // “保存”“取消”随后会消失，先把焦点交给同一行的下拉框，键盘用户不掉回页面开头。
  const focusRoleSelect = (button: HTMLButtonElement) => button.closest('[data-slot="member-row"]')?.querySelector('select')?.focus()

  return (
    <section
      data-slot="members-directory-panel"
      aria-labelledby="members-directory-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="members-directory-heading" className="type-h2 text-ink">
              {d.heading}
            </h2>
            {backendConnected ? (
              <span
                data-slot="seat-usage-badge"
                className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${
                  seatCapReached ? 'border-warn/30 bg-warn-soft text-warn' : 'border-line bg-surface-muted text-ink-muted'
                }`}
              >
                {d.seatUsageLabel}: {activeSeats} / {seatLimit}
              </span>
            ) : null}
          </div>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{d.description}</p>
        </div>

        {canManage ? (
          <Button
            type="button"
            variant="default"
            data-action="open-invite-dialog"
            disabled={!backendConnected || seatCapReached || loading}
            onClick={(event) => onOpenInviteDialog(event.currentTarget)}
            className="ui-press-primary min-h-11"
          >
            {d.inviteButton}
          </Button>
        ) : null}
      </div>

      {members.length === 0 ? (
        <div data-slot="members-empty-state" className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-8 text-center">
          <p className="text-sm font-medium text-ink">{d.emptyTitle}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{d.emptyBody}</p>
        </div>
      ) : (
        <div data-slot="members-table-region" className="@container w-full min-w-0">
          <table className="block w-full border-collapse text-left md:table">
            <caption className="sr-only">{d.tableCaption}</caption>
            <thead className="hidden border-b border-line bg-surface-muted md:table-header-group">
              <tr>
                <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                  {d.colName}
                </th>
                <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                  {d.colEmail}
                </th>
                <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                  {d.colRole}
                </th>
                <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                  {d.colLastLogin}
                </th>
                <th scope="col" className="px-4 py-3 text-xs font-medium text-ink-muted">
                  {d.colStatus}
                </th>
              </tr>
            </thead>
            <tbody className="block space-y-3 md:table-row-group md:space-y-0 md:divide-y md:divide-line">
              {members.map((member) => {
                const displayName = member.name || d.unnamedMember
                const lastLoginText = formatMemberTimestamp(member.lastLoginAt, locale, member.lastLoginHidden ? d.lastLoginHidden : d.neverLoggedIn)
                const isSuspended = member.status === 'SUSPENDED'
                // assignableRoles 永不含 OWNER；当前角色不在其中的行（含所有者）和本人的行只显示文字。
                const canSetRole =
                  canManage && !member.isCurrentUser && !isSuspended && isAssignableInviteRole(member.role) && assignableRoles.includes(member.role)
                const draftRole = roleDrafts[member.targetId]?.role
                const pendingRole = canSetRole && draftRole && draftRole !== member.role ? draftRole : null

                return (
                  <tr
                    key={member.code}
                    data-slot="member-row"
                    data-member-code={member.code}
                    className="block rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 md:table-row md:rounded-none md:border-0 md:bg-transparent md:p-0"
                  >
                    <th scope="row" className="block pb-2 font-medium text-ink md:table-cell md:px-4 md:py-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="[overflow-wrap:anywhere]">{displayName}</span>
                        <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs font-normal text-ink-muted">{member.code}</span>
                        {canManage && !member.isCurrentUser && !isSuspended && member.role !== 'OWNER' ? (
                          <Link
                            // the offboarding page is the owner's; an admin removes on the security page.
                            // A short reference, so the address carries no internal id.
                            href={`${actorRole === 'OWNER' ? '/team/member-offboard' : '/settings/security'}?member=${toShortOffboardRef(member.targetId, 'MBR')}`}
                            data-action="remove-member-link"
                            aria-label={`${d.removeLink} ${displayName} (${member.email})`}
                            className="inline-flex min-h-11 items-center text-sm font-normal text-danger underline underline-offset-2"
                          >
                            {d.removeLink}
                          </Link>
                        ) : null}
                        {canManage && isSuspended && !member.isCurrentUser && member.role !== 'OWNER' && assignableRoles.length > 0 ? (
                          <button
                            type="button"
                            data-action="restore-member"
                            aria-label={`${d.restoreLink} ${displayName} (${member.email})`}
                            onClick={(event) => onRestore(member, event.currentTarget)}
                            className="inline-flex min-h-11 items-center text-sm font-normal text-brand underline underline-offset-2"
                          >
                            {d.restoreLink}
                          </button>
                        ) : null}
                        {member.isCurrentUser ? (
                          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-brand/25 bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-strong">
                            {d.currentUserBadge}
                          </span>
                        ) : null}
                      </div>
                    </th>

                    <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm text-ink md:table-cell md:px-4 md:py-3.5">
                      <span className="text-xs font-medium text-ink-muted md:hidden">{d.colEmail}</span>
                      <span className="min-w-0 font-mono text-xs text-ink [overflow-wrap:anywhere]">{member.email}</span>
                    </td>

                    <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm md:table-cell md:px-4 md:py-3.5">
                      <span className="text-xs font-medium text-ink-muted md:hidden">{d.colRole}</span>
                      {canSetRole ? (
                        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 md:justify-start">
                          {/* 保存期间用 aria-disabled 而非 disabled，键盘焦点不丢；重复操作由工作台拦截。 */}
                          <select
                            aria-label={`${d.roleSelectLabel} ${displayName} (${member.email})`}
                            aria-disabled={savingRole}
                            value={pendingRole ?? member.role}
                            onChange={(event) => {
                              if (isAssignableInviteRole(event.currentTarget.value)) onChooseRole(member, event.currentTarget.value)
                            }}
                            className="min-h-11 min-w-0 max-w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink aria-disabled:opacity-60"
                          >
                            {assignableRoles.map((role) => (
                              <option key={role} value={role}>
                                {roleLabelOf(role)}
                              </option>
                            ))}
                          </select>
                          {pendingRole ? (
                            <div className="flex gap-2">
                              <Button
                                type="button"
                                variant="default"
                                data-action="save-member-role"
                                aria-label={`${d.roleSave} ${displayName} (${member.email})`}
                                aria-disabled={savingRole}
                                onClick={(event) => {
                                  focusRoleSelect(event.currentTarget)
                                  onSaveRole(member)
                                }}
                                className="ui-press-primary min-h-11 aria-disabled:opacity-60"
                              >
                                {d.roleSave}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                data-action="cancel-member-role"
                                aria-label={`${d.roleCancel} ${displayName} (${member.email})`}
                                aria-disabled={savingRole}
                                onClick={(event) => {
                                  focusRoleSelect(event.currentTarget)
                                  onCancelRole(member)
                                }}
                                className="min-h-11 aria-disabled:opacity-60"
                              >
                                {d.roleCancel}
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink">
                          {roleLabelOf(member.role)}
                        </span>
                      )}
                    </td>

                    <td className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm text-ink-muted md:table-cell md:px-4 md:py-3.5">
                      <span className="text-xs font-medium text-ink-muted md:hidden">{d.colLastLogin}</span>
                      <span className="text-xs text-ink-muted">
                        <ReaderTime value={lastLoginText} />
                      </span>
                    </td>

                    <td className="flex flex-wrap items-baseline justify-between gap-2 pt-1 text-sm md:table-cell md:px-4 md:py-3.5">
                      <span className="text-xs font-medium text-ink-muted md:hidden">{d.colStatus}</span>
                      <span
                        className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${
                          isSuspended ? 'border-warn/25 bg-warn-soft text-warn' : 'border-ok/25 bg-ok-soft text-ok'
                        }`}
                      >
                        {copy.memberStatuses[member.status]}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
