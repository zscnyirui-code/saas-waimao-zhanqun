'use client'

// shadcn/ui Sheet（源码拷入，MIT），基于 Radix Dialog：焦点陷阱、Esc 关闭、关闭后焦点回到触发按钮都由 Radix 提供。
// 动画只动 opacity / transform，且只在 prefers-reduced-motion: no-preference 下开启（mwg: motion）。
import { Dialog as DialogPrimitive } from 'radix-ui'
import type * as React from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export const Sheet = DialogPrimitive.Root
export const SheetTrigger = DialogPrimitive.Trigger
export const SheetClose = DialogPrimitive.Close
export const SheetPortal = DialogPrimitive.Portal

export function SheetOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-scrim motion-safe:data-[state=closed]:animate-[adm-fade-out_var(--motion-overlay-exit)_var(--motion-ease-exit)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
        className,
      )}
      {...props}
    />
  )
}

type Side = 'right' | 'left' | 'bottom'

const SIDE_CLASS: Record<Side, string> = {
  right:
    'inset-y-0 right-0 h-full w-3/4 max-w-sm border-l motion-safe:data-[state=closed]:animate-[adm-slide-out-right_var(--motion-overlay-exit)_var(--motion-ease-exit)] motion-safe:data-[state=open]:animate-[adm-slide-in-right_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
  left: 'inset-y-0 left-0 h-full w-3/4 max-w-sm border-r',
  bottom:
    'inset-x-0 bottom-0 max-h-[85dvh] rounded-t-[var(--radius-card)] border-t motion-safe:data-[state=closed]:animate-[adm-slide-out-bottom_var(--motion-overlay-exit)_var(--motion-ease-exit)] motion-safe:data-[state=open]:animate-[adm-slide-in-bottom_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
}

export function SheetContent({
  className,
  children,
  side = 'right',
  closeLabel,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { side?: Side; closeLabel: string }) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <DialogPrimitive.Content
        data-slot="sheet-content"
        className={cn('fixed z-50 flex flex-col gap-3 overflow-y-auto border-line bg-surface p-4 shadow-[var(--shadow-floating)]', SIDE_CLASS[side], className)}
        {...props}
      >
        {children}
        <DialogPrimitive.Close className="ui-interactive absolute right-3 top-3 inline-flex items-center justify-center rounded-[var(--radius-control)] border border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink">
          <Icon name="x" size={18} />
          <span className="sr-only">{closeLabel}</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </SheetPortal>
  )
}

export function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-header" className={cn('flex flex-col gap-1 pr-10', className)} {...props} />
}

export function SheetTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="sheet-title" className={cn('text-base font-semibold text-ink', className)} {...props} />
}

export function SheetDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description data-slot="sheet-description" className={cn('text-sm text-ink-muted', className)} {...props} />
}
