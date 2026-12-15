'use client'

// Figma 组件库 v2（79:69 / 2274:16431）Checkbox 原语：
// 基于已安装的 radix-ui Checkbox，默认提供 min-h-11（>=44px）可点击触控标签包装，支持错误提示、Tokens v2 与 reduced-motion。
import { Checkbox as CheckboxPrimitive } from 'radix-ui'
import * as React from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export interface CheckboxProps extends React.ComponentProps<typeof CheckboxPrimitive.Root> {
  label?: React.ReactNode
  description?: React.ReactNode
  error?: string
  touchTarget?: boolean
  wrapperClassName?: string
}

export function Checkbox({
  id,
  label,
  description,
  error,
  disabled,
  touchTarget = true,
  className,
  wrapperClassName,
  'aria-describedby': describedByProp,
  ...props
}: CheckboxProps) {
  const autoId = React.useId()
  const fieldId = id ?? autoId
  const descId = `${fieldId}-desc`
  const errorId = `${fieldId}-error`
  const describedBy = [describedByProp, description ? descId : undefined, error ? errorId : undefined].filter(Boolean).join(' ') || undefined

  const control = (
    <CheckboxPrimitive.Root
      id={fieldId}
      data-slot="checkbox"
      disabled={disabled}
      aria-invalid={error ? 'true' : undefined}
      aria-describedby={describedBy}
      className={cn(
        'ui-interactive peer inline-flex size-5 shrink-0 items-center justify-center rounded-[4px] border border-line-strong bg-surface text-on-brand hover:border-brand focus-visible:border-brand data-[state=checked]:border-brand data-[state=checked]:bg-brand data-[state=indeterminate]:border-brand data-[state=indeterminate]:bg-brand disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger motion-reduce:transition-none',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator data-slot="checkbox-indicator" className="inline-flex items-center justify-center text-current">
        <Icon name="check" size={14} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )

  if (!label && !description && !error) return control

  return (
    <div data-slot="checkbox-field" className={cn('flex min-w-0 flex-col gap-1', wrapperClassName)}>
      <label
        htmlFor={fieldId}
        className={cn(
          'inline-flex cursor-pointer items-center gap-3',
          touchTarget ? 'min-h-11 py-1.5' : 'py-0.5',
          disabled ? 'cursor-not-allowed opacity-60' : undefined,
        )}
      >
        {control}
        <span className="min-w-0 flex-1 space-y-0.5">
          {label ? <span className="type-body block text-ink [overflow-wrap:anywhere]">{label}</span> : null}
          {description ? (
            <span id={descId} className="type-caption block text-ink-muted [overflow-wrap:anywhere]">
              {description}
            </span>
          ) : null}
        </span>
      </label>
      {error ? (
        <p id={errorId} role="alert" className="type-caption text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
