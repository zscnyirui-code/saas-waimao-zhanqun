'use client'

// Figma 组件库 v2（79:69 / 2274:16431）Switch 原语：
// 基于已安装的 radix-ui Switch（role="switch" + aria-checked），默认提供 min-h-11（>=44px）触控包装，支持 Tokens v2 与 reduced-motion。
import { Switch as SwitchPrimitive } from 'radix-ui'
import * as React from 'react'
import { cn } from '@/lib/utils'

export interface SwitchProps extends React.ComponentProps<typeof SwitchPrimitive.Root> {
  label?: React.ReactNode
  description?: React.ReactNode
  touchTarget?: boolean
  wrapperClassName?: string
}

export function Switch({
  id,
  label,
  description,
  disabled,
  touchTarget = true,
  className,
  wrapperClassName,
  'aria-describedby': describedByProp,
  ...props
}: SwitchProps) {
  const autoId = React.useId()
  const fieldId = id ?? autoId
  const descId = `${fieldId}-desc`
  const describedBy = [describedByProp, description ? descId : undefined].filter(Boolean).join(' ') || undefined

  const control = (
    <SwitchPrimitive.Root
      id={fieldId}
      data-slot="switch"
      disabled={disabled}
      aria-describedby={describedBy}
      className={cn(
        'ui-interactive peer inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface-muted p-0.5 data-[state=checked]:border-brand data-[state=checked]:bg-brand disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-4 rounded-full bg-surface shadow-[var(--shadow-card)] transition-transform duration-150 ease-out data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0 motion-reduce:transition-none"
      />
    </SwitchPrimitive.Root>
  )

  if (!label && !description) return control

  return (
    <label
      htmlFor={fieldId}
      data-slot="switch-field"
      className={cn(
        'inline-flex min-w-0 cursor-pointer items-center gap-3',
        touchTarget ? 'min-h-11 py-1.5' : 'py-0.5',
        disabled ? 'cursor-not-allowed opacity-60' : undefined,
        wrapperClassName,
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
  )
}
