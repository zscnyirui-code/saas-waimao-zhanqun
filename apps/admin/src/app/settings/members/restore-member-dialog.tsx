'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, type RefObject, useId, useState } from 'react'
import { StepUpCodeField, stepUpCopy } from '@/components/step-up-code-field'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { type AssignableInviteRole, isAssignableInviteRole, type MembersInviteMessages, type WorkspaceMemberRecord } from './members-invite-model'

export interface RestoreMemberDialogProps {
  readonly locale: EnabledAdminLocale
  readonly copy: MembersInviteMessages
  readonly member: WorkspaceMemberRecord
  readonly assignableRoles: readonly AssignableInviteRole[]
  readonly stepUpRequired: boolean
  readonly returnFocusRef: RefObject<HTMLButtonElement | null>
  readonly onClose: () => void
  /** `mail` is the server's word on the message to the member; anything else counts as not said */
  readonly onRestored: (name: string, mail: unknown) => void
}

/** Asks for the role (and the two-factor code) before a removed member gets access again. */
export function RestoreMemberDialog({ locale, copy, member, assignableRoles, stepUpRequired, returnFocusRef, onClose, onRestored }: RestoreMemberDialogProps) {
  const t = copy.restore
  const roleId = useId()
  const name = member.name || member.email
  const before = isAssignableInviteRole(member.role) && assignableRoles.includes(member.role) ? member.role : assignableRoles[0]
  const [role, setRole] = useState<AssignableInviteRole>(before ?? 'VIEWER')
  const [askCode, setAskCode] = useState(stepUpRequired)
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setError(null)
    if (askCode && !/^\d{6}$/.test(code.trim())) {
      setCodeError(stepUpCopy(locale).codeInvalidError)
      return
    }
    setBusy(true)
    try {
      const response = await fetch(`/api/team/members/${encodeURIComponent(member.targetId)}/restore`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          role: role.toLowerCase(),
          ...(member.version ? { expectedVersion: member.version } : {}),
          ...(askCode ? { stepUpCode: code.trim() } : {}),
        }),
      })
      if (response.ok) return onRestored(name, ((await response.json().catch(() => null)) as { readonly mail?: unknown } | null)?.mail)
      // the two-factor code was refused, or one is needed that the page did not know about
      if (response.status === 401 || response.status === 429) {
        setAskCode(true)
        setCode('')
        setCodeError(stepUpCopy(locale).codeRejectedError)
        return
      }
      const refused = (await response.json().catch(() => null)) as { readonly code?: unknown } | null
      setError(refused?.code === 'SEAT_LIMIT_REACHED' ? t.seatError : refused?.code === 'STALE_VERSION' ? t.staleError : t.failedError)
    } catch {
      setError(t.failedError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
      title={t.title.replace('{name}', name)}
      description={t.description}
      closeLabel={t.closeLabel}
      preventDismiss={busy}
      returnFocusRef={returnFocusRef}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={roleId} className="block text-sm font-medium text-ink">
            {t.roleLabel}
          </label>
          <select
            id={roleId}
            data-restore-role=""
            value={role}
            onChange={(event) => {
              if (isAssignableInviteRole(event.currentTarget.value)) setRole(event.currentTarget.value)
            }}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink sm:text-sm"
          >
            {assignableRoles.map((option) => (
              <option key={option} value={option}>
                {copy.roles[option]}
              </option>
            ))}
          </select>
        </div>
        {askCode ? (
          <StepUpCodeField
            locale={locale}
            value={code}
            error={codeError}
            disabled={busy}
            onChange={(value) => {
              setCode(value)
              setCodeError(null)
            }}
          />
        ) : null}
        {error ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose} className="min-h-11">
            {t.cancel}
          </Button>
          <Button type="submit" data-action="confirm-restore" disabled={busy} className="ui-press-primary min-h-11">
            {t.confirm}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
