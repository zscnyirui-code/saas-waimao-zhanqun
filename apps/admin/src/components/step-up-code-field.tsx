'use client'

import { useId } from 'react'
import offboardEn from '@/app/team/member-offboard/messages.en.json'
import offboardZh from '@/app/team/member-offboard/messages.zh-CN.json'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'

export function stepUpCopy(locale: string) {
  return (locale === 'en' ? offboardEn : offboardZh).dialog
}

/** The authenticator code asked before a dangerous action, worded as on /team/member-offboard. */
export function StepUpCodeField({
  locale,
  value,
  error,
  disabled,
  onChange,
}: {
  readonly locale: string
  readonly value: string
  readonly error: string | null
  readonly disabled?: boolean
  readonly onChange: (value: string) => void
}) {
  const copy = stepUpCopy(locale)
  const id = useId()
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block type-body-strong text-ink">
        {copy.codeLabel}
      </label>
      <OneTimeCodeInput
        id={id}
        name="verificationCode"
        data-stepup-code-input="true"
        enterKeyHint="done"
        required
        disabled={disabled}
        placeholder={copy.codePlaceholder}
        value={value}
        aria-invalid={error ? 'true' : 'false'}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={onChange}
      />
      {error ? (
        <p
          id={`${id}-error`}
          role="alert"
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 type-caption font-medium text-danger"
        >
          {error}
        </p>
      ) : null}
    </div>
  )
}
