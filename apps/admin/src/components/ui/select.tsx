'use client'

// Figma 组件库 v2（79:69 / 2274:16431）Select 原语：
// 基于已安装的 radix-ui Select 实现完整键盘导航（ArrowDown / ArrowUp / Enter / Escape）与 combobox/listbox 语义，
// 全量走 Tokens v2、>=44px 触控高度与 prefers-reduced-motion 降级。
import { Select as SelectPrimitive } from 'radix-ui'
import * as React from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export const Select = SelectPrimitive.Root
export const SelectGroup = SelectPrimitive.Group
export const SelectValue = SelectPrimitive.Value

export function SelectTrigger({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        'ui-interactive inline-flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-left text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted aria-invalid:border-danger motion-reduce:transition-none',
        className,
      )}
      {...props}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <SelectPrimitive.Icon asChild>
        <Icon name="chevronRight" size={16} className="shrink-0 rotate-90 text-ink-muted" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

export function SelectContent({ className, children, position = 'popper', sideOffset = 4, ...props }: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        position={position}
        sideOffset={sideOffset}
        className={cn(
          'z-50 max-h-72 min-w-[8rem] overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface p-1 text-ink shadow-[var(--shadow-floating)] motion-reduce:animate-none motion-reduce:transition-none',
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport className="w-full p-0.5">{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

export function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return <SelectPrimitive.Label data-slot="select-label" className={cn('px-3 py-1.5 type-caption font-medium text-ink-muted', className)} {...props} />
}

export function SelectItem({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        'ui-interactive relative flex min-h-11 w-full cursor-pointer select-none items-center gap-2 rounded-[var(--radius-control)] py-2 pr-8 pl-3 text-sm text-ink outline-none data-[highlighted]:bg-surface-hover data-[state=checked]:bg-brand-soft data-[state=checked]:font-medium data-[state=checked]:text-brand data-[disabled]:pointer-events-none data-[disabled]:opacity-50 motion-reduce:transition-none',
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <span className="pointer-events-none absolute right-2.5 inline-flex size-4 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Icon name="check" size={14} className="text-brand" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  )
}

export function SelectSeparator({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return <SelectPrimitive.Separator data-slot="select-separator" className={cn('my-1 h-px bg-line', className)} {...props} />
}

export interface SelectFieldProps {
  id?: string
  label?: string
  hint?: string
  error?: string
  placeholder?: string
  value?: string
  defaultValue?: string
  disabled?: boolean
  onValueChange?: (value: string) => void
  children: React.ReactNode
  wrapperClassName?: string
}

export function SelectField({
  id,
  label,
  hint,
  error,
  placeholder,
  value,
  defaultValue,
  disabled,
  onValueChange,
  children,
  wrapperClassName,
}: SelectFieldProps) {
  const autoId = React.useId()
  const fieldId = id ?? autoId
  const labelId = `${fieldId}-label`
  const hintId = `${fieldId}-hint`
  const errorId = `${fieldId}-error`
  const describedBy = error ? errorId : hint ? hintId : undefined

  return (
    <div data-slot="select-field" className={cn('flex min-w-0 flex-col gap-1.5', wrapperClassName)}>
      {label ? (
        <span id={labelId} className={cn('type-body-strong', disabled ? 'text-ink-muted' : 'text-ink')}>
          {label}
        </span>
      ) : null}
      <Select value={value} defaultValue={defaultValue} disabled={disabled} onValueChange={onValueChange}>
        <SelectTrigger id={fieldId} aria-labelledby={label ? labelId : undefined} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>{children}</SelectContent>
      </Select>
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
