'use client'

import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { type AssignableInviteRole, isValidInviteEmail, type MembersInviteMessages, type WorkspaceMemberRecord } from './members-invite-model'

export interface InviteMemberDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly copy: MembersInviteMessages
  readonly assignableRoles: readonly AssignableInviteRole[]
  readonly existingMembers: readonly WorkspaceMemberRecord[]
  readonly returnFocusRef?: RefObject<HTMLElement | null>
  readonly onSubmitInvite: (input: { email: string; role: AssignableInviteRole }) => Promise<{ ok: true } | { ok: false; errorMessage: string }>
}

export function InviteMemberDialog({ open, onOpenChange, copy, assignableRoles, existingMembers, returnFocusRef, onSubmitInvite }: InviteMemberDialogProps) {
  const dlg = copy.dialog
  const baseId = useId()
  const formTitleId = `${baseId}-form`
  const emailInputId = `${baseId}-email`
  const emailHintId = `${baseId}-email-hint`
  const emailErrorId = `${baseId}-email-error`

  const emailInputRef = useRef<HTMLInputElement>(null)
  const inFlightRef = useRef(false)

  const defaultRole: AssignableInviteRole = assignableRoles.includes('SALES') ? 'SALES' : (assignableRoles[0] ?? 'VIEWER')

  const [email, setEmail] = useState('')
  const [selectedRole, setSelectedRole] = useState<AssignableInviteRole>(defaultRole)
  const [emailTouched, setEmailTouched] = useState(false)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) {
      setEmail('')
      setSelectedRole(defaultRole)
      setEmailTouched(false)
      setEmailError(null)
      setSubmitError(null)
      setSubmitting(false)
      inFlightRef.current = false
      return
    }
    if (!assignableRoles.includes(selectedRole) && assignableRoles[0]) {
      setSelectedRole(assignableRoles[0])
    }
  }, [open, assignableRoles, defaultRole, selectedRole])

  const validateEmailField = (candidate: string): string | null => {
    if (!isValidInviteEmail(candidate)) {
      return dlg.emailInvalidError
    }
    const normalizedLower = candidate.toLowerCase()
    const existing = existingMembers.find((m) => m.email.toLowerCase() === normalizedLower)
    if (existing) {
      return existing.status === 'SUSPENDED' ? dlg.emailRemovedMemberError : dlg.emailDuplicateMemberError
    }
    return null
  }

  const handleEmailChange = (nextVal: string) => {
    setEmail(nextVal)
    if (submitError) setSubmitError(null)
    if (emailError && validateEmailField(nextVal) === null) {
      setEmailError(null)
    }
  }

  const handleEmailBlur = () => {
    if (!email.trim()) return
    setEmailTouched(true)
    setEmailError(validateEmailField(email))
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (inFlightRef.current || submitting) return

    setEmailTouched(true)
    const validationErr = validateEmailField(email)
    if (validationErr) {
      setEmailError(validationErr)
      emailInputRef.current?.focus()
      return
    }

    if (!assignableRoles.includes(selectedRole)) {
      setSubmitError(dlg.forbiddenError)
      return
    }

    inFlightRef.current = true
    setSubmitting(true)
    setEmailError(null)
    setSubmitError(null)

    try {
      const outcome = await onSubmitInvite({ email: email.toLowerCase(), role: selectedRole })
      if (!outcome.ok) {
        setSubmitError(outcome.errorMessage)
        return
      }
      onOpenChange(false)
    } finally {
      inFlightRef.current = false
      setSubmitting(false)
    }
  }

  const showEmailError = emailTouched && emailError !== null

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && submitting) return
        onOpenChange(nextOpen)
      }}
      title={dlg.title}
      description={dlg.description}
      closeLabel={dlg.closeLabel}
      preventDismiss={submitting}
      returnFocusRef={returnFocusRef}
    >
      <form id={formTitleId} method="POST" action="/api/members/invites" noValidate onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={emailInputId} className="block text-sm font-medium text-ink">
            {dlg.emailLabel} <span aria-hidden="true">*</span>
          </label>
          <p id={emailHintId} className="text-xs leading-5 text-ink-muted">
            {dlg.emailHint}
          </p>
          <input
            ref={emailInputRef}
            id={emailInputId}
            name="email"
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            disabled={submitting}
            value={email}
            placeholder={dlg.emailPlaceholder}
            aria-invalid={showEmailError ? 'true' : 'false'}
            aria-describedby={showEmailError ? `${emailHintId} ${emailErrorId}` : emailHintId}
            onChange={(event) => handleEmailChange(event.target.value)}
            onBlur={handleEmailBlur}
            className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle aria-[invalid=true]:border-danger aria-[invalid=true]:bg-danger-soft/40"
          />
          {showEmailError ? (
            <p id={emailErrorId} data-slot="invite-email-error" className="text-xs font-medium text-danger">
              {emailError}
            </p>
          ) : null}
        </div>

        <fieldset className="space-y-2.5">
          <legend className="text-sm font-medium text-ink">{dlg.roleLegend}</legend>
          <p className="text-xs text-ink-muted">{dlg.ownerNotAssignableHint}</p>

          <div className="space-y-2">
            {assignableRoles.map((role) => {
              const radioId = `${baseId}-role-${role.toLowerCase()}`
              const descId = `${radioId}-desc`
              const checked = selectedRole === role

              return (
                <div
                  key={role}
                  className={`flex min-h-11 items-start gap-3 rounded-[var(--radius-control)] border p-3 ${
                    checked ? 'border-brand bg-brand-soft/50' : 'border-line bg-canvas'
                  }`}
                >
                  <input
                    id={radioId}
                    type="radio"
                    name="role"
                    value={role}
                    checked={checked}
                    disabled={submitting}
                    aria-describedby={descId}
                    onChange={() => setSelectedRole(role)}
                    className="mt-1 size-4 shrink-0"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <label htmlFor={radioId} className="block cursor-pointer text-sm font-medium text-ink">
                      {copy.roles[role]}
                    </label>
                    <p id={descId} className="text-xs leading-5 text-ink-muted">
                      {copy.roleDescriptions[role]}
                    </p>
                  </div>
                </div>
              )
            })}
          </div>
        </fieldset>

        <div
          data-slot="invite-expiry-notice"
          className="rounded-[var(--radius-control)] border border-info/25 bg-info-soft/70 px-3.5 py-2.5 text-xs leading-5 text-ink"
        >
          {dlg.expiryNotice}
        </div>

        {submitError ? (
          <div
            role="alert"
            data-slot="invite-submit-error"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
          >
            {submitError}
          </div>
        ) : null}

        <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-end">
          <Button type="button" variant="outline" data-action="cancel-invite" disabled={submitting} onClick={() => onOpenChange(false)} className="min-h-11">
            {dlg.cancelButton}
          </Button>
          <Button
            type="submit"
            variant="default"
            data-action="submit-invite"
            disabled={submitting || assignableRoles.length === 0}
            aria-busy={submitting ? 'true' : undefined}
            className="ui-press-primary min-h-11"
          >
            {submitting ? dlg.submittingButton : dlg.submitButton}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
