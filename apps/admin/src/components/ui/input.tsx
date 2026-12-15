'use client'

// Figma 组件库 v2（79:69 / 2274:16431）Input 原语：
// 遵循 MWG forms / accessibility：label 与 input 经 id/htmlFor 关联，错误与提示经 aria-describedby 关联，
// 错误态设 aria-invalid 与 role="alert"，具备 >=44px 触控高度、Tokens v2 与 prefers-reduced-motion 降级。
import * as React from 'react'
import { cn } from '@/lib/utils'

export interface InputProps extends Omit<React.ComponentProps<'input'>, 'prefix'> {
  label?: string
  hint?: string
  error?: string
  prefix?: React.ReactNode
  suffix?: React.ReactNode
  wrapperClassName?: string
}

export function Input({
  id,
  label,
  hint,
  error,
  prefix,
  suffix,
  disabled,
  className,
  wrapperClassName,
  'aria-describedby': describedByProp,
  ...props
}: InputProps) {
  const autoId = React.useId()
  const fieldId = id ?? autoId
  const hintId = `${fieldId}-hint`
  const errorId = `${fieldId}-error`

  const describedBy = [describedByProp, error ? errorId : hint ? hintId : undefined].filter(Boolean).join(' ') || undefined

  return (
    <div data-slot="input-field" className={cn('flex min-w-0 flex-col gap-1.5', wrapperClassName)}>
      {label ? (
        <label htmlFor={fieldId} className={cn('type-body-strong', disabled ? 'text-ink-muted' : 'text-ink')}>
          {label}
        </label>
      ) : null}
      <div className="relative flex min-w-0 items-center">
        {prefix ? (
          <span aria-hidden="true" className="pointer-events-none absolute left-3 inline-flex items-center text-ink-muted">
            {prefix}
          </span>
        ) : null}
        <input
          id={fieldId}
          data-slot="input"
          disabled={disabled}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
          className={cn(
            'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted aria-invalid:border-danger motion-reduce:transition-none',
            prefix ? 'pl-9' : undefined,
            suffix ? 'pr-9' : undefined,
            className,
          )}
          {...props}
        />
        {suffix ? (
          <span aria-hidden="true" className="pointer-events-none absolute right-3 inline-flex items-center text-ink-muted">
            {suffix}
          </span>
        ) : null}
      </div>
      {error ? (
        <p id={errorId} role="alert" className="type-caption text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="type-caption text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  )
}
