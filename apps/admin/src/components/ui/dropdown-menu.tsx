'use client'

// shadcn/ui DropdownMenu（源码拷入，MIT），基于 Radix DropdownMenu：Enter / Space / 方向键 / Esc、关闭后焦点回到触发按钮由 Radix 提供。
// 动画只动 opacity，且只在 prefers-reduced-motion: no-preference 下开启。
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import type * as React from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export const DropdownMenu = DropdownMenuPrimitive.Root
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger
export const DropdownMenuGroup = DropdownMenuPrimitive.Group
export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup

export function DropdownMenuContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn(
          'z-50 min-w-36 max-w-[var(--radix-dropdown-menu-content-available-width)] [overflow-wrap:anywhere] overflow-hidden rounded-[var(--radius-control)] border border-line bg-surface p-1 text-ink shadow-[var(--shadow-floating)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
}

const ITEM_CLASS =
  'relative flex min-h-11 cursor-default select-none items-center gap-2 rounded-[calc(var(--radius-control)-2px)] py-2 pl-8 pr-3 text-sm outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-hover data-[highlighted]:text-ink'

export function DropdownMenuItem({ className, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Item>) {
  return <DropdownMenuPrimitive.Item data-slot="dropdown-menu-item" className={cn(ITEM_CLASS, className)} {...props} />
}

export function DropdownMenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem data-slot="dropdown-menu-radio-item" className={cn(ITEM_CLASS, 'data-[state=checked]:font-medium', className)} {...props}>
      <span className="absolute left-2 flex size-4 items-center justify-center text-brand">
        <DropdownMenuPrimitive.ItemIndicator>
          <Icon name="check" size={14} />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  )
}

export function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Label>) {
  return <DropdownMenuPrimitive.Label data-slot="dropdown-menu-label" className={cn('px-3 py-1.5 text-xs font-medium text-ink-muted', className)} {...props} />
}

export function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return <DropdownMenuPrimitive.Separator data-slot="dropdown-menu-separator" className={cn('-mx-1 my-1 h-px bg-line', className)} {...props} />
}
