// 表单控件的统一外观：标签在上、控件在下，焦点环与令牌一致（mwg: forms）。
import type * as React from 'react'
import { cn } from '@/lib/utils'

export const controlClass =
  'ui-interactive block w-full min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle user-invalid:border-danger'

export function Label({ className, ...props }: React.ComponentProps<'label'>) {
  // biome-ignore lint/a11y/noLabelWithoutControl: 通用包装组件，htmlFor 与文字由调用处传入
  return <label className={cn('mb-1 block text-xs font-medium text-ink-muted', className)} {...props} />
}

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return <input className={cn(controlClass, className)} {...props} />
}

export function Select({ className, ...props }: React.ComponentProps<'select'>) {
  return <select className={cn(controlClass, 'pr-8', className)} {...props} />
}

export function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return <textarea className={cn(controlClass, 'min-h-20', className)} {...props} />
}

export function Card({ className, ...props }: React.ComponentProps<'section'>) {
  return <section className={cn('rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]', className)} {...props} />
}
