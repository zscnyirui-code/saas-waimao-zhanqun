'use client'

// Figma 0:1 节点 2286:304 Textarea（default / hover / focus / error / disabled）：沿用 Tokens v2 与 150ms ease-out。
// 按 MWG forms 规范：label 与 textarea 通过 id/htmlFor 关联，提示/错误经 aria-describedby 关联，错误时设 aria-invalid 与 role="alert"。
import * as React from 'react'
import { cn } from '@/lib/utils'

export interface TextareaProps extends React.ComponentProps<'textarea'> {
  label?: string
  hint?: string
  error?: string
  showCount?: boolean
  wrapperClassName?: string
}

export function Textarea({
  id,
  label,
  hint,
  error,
  showCount,
  maxLength,
  value,
  defaultValue,
  disabled,
  className,
  wrapperClassName,
  'aria-describedby': describedByProp,
  ...props
}: TextareaProps) {
  const autoId = React.useId()
  const fieldId = id ?? autoId
  const hintId = `${fieldId}-hint`
  const errorId = `${fieldId}-error`

  const describedBy = [describedByProp, error ? errorId : hint ? hintId : undefined].filter(Boolean).join(' ') || undefined

  const currentLength =
    typeof value === 'string' ? value.length : typeof value === 'number' ? String(value).length : typeof defaultValue === 'string' ? defaultValue.length : 0
  const shouldShowCount = showCount ?? typeof maxLength === 'number'

  return (
    <div data-slot="textarea-field" className={cn('flex flex-col gap-1.5', wrapperClassName)}>
      {label ? (
        <label htmlFor={fieldId} className={cn('text-sm font-medium leading-[1.375rem]', disabled ? 'text-ink-muted' : 'text-ink')}>
          {label}
        </label>
      ) : null}
      <textarea
        id={fieldId}
        data-slot="textarea"
        disabled={disabled}
        maxLength={maxLength}
        value={value}
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          'ui-interactive min-h-24 w-full resize-y rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm leading-[1.375rem] text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted aria-invalid:border-danger',
          className,
        )}
        {...props}
      />
      {error || hint || shouldShowCount ? (
        <div className="flex items-start justify-between gap-3 text-xs leading-[1.125rem]">
          {error ? (
            <p id={errorId} role="alert" className="text-danger">
              {error}
            </p>
          ) : hint ? (
            <p id={hintId} className="text-ink-muted">
              {hint}
            </p>
          ) : (
            <span />
          )}
          {shouldShowCount ? (
            <span className="shrink-0 tabular-nums text-ink-muted">{typeof maxLength === 'number' ? `${currentLength} / ${maxLength}` : currentLength}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
