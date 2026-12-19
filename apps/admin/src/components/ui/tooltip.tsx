'use client'

// Figma 0:1 节点 2287:433 Popover（气泡说明）及简短 Tooltip，基于 radix-ui Tooltip 与 Popover 实现。
// 按 MWG interest-triggered-tooltips：短提示用 Tooltip，较长说明/含操作按钮用点击可开的 InfoPopover（Toggletip）。
import { Popover as PopoverPrimitive, Tooltip as TooltipPrimitive } from 'radix-ui'
import type * as React from 'react'
import { cn } from '@/lib/utils'

export const TooltipProvider = TooltipPrimitive.Provider
export const Tooltip = TooltipPrimitive.Root
export const TooltipTrigger = TooltipPrimitive.Trigger

export function TooltipContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          'z-50 max-w-64 rounded-[var(--radius-control)] border border-line bg-sidebar px-2.5 py-1.5 text-xs leading-[1.125rem] text-on-brand shadow-[var(--shadow-floating)] motion-safe:data-[state=delayed-open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  )
}

export const Popover = PopoverPrimitive.Root
export const PopoverTrigger = PopoverPrimitive.Trigger

export function PopoverContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        sideOffset={sideOffset}
        className={cn(
          'z-50 w-[280px] rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3.5 text-sm leading-[1.375rem] text-ink shadow-[var(--shadow-floating)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

export interface InfoPopoverProps {
  triggerLabel: string
  title: string
  body: string
  actions?: React.ReactNode
  triggerClassName?: string
}

/** 对齐 Figma 2287:433 气泡说明（标题 + 正文 + 可选操作区） */
export function InfoPopover({ triggerLabel, title, body, actions, triggerClassName }: InfoPopoverProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="info-popover-trigger"
          aria-label={triggerLabel}
          className={cn(
            'ui-interactive group inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-xs font-medium text-ink-muted hover:text-ink',
            triggerClassName,
          )}
        >
          <span
            aria-hidden="true"
            className="inline-flex size-6 items-center justify-center rounded-full border border-line bg-surface group-hover:border-line-strong group-hover:bg-surface-hover"
          >
            ?
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start">
        <div className="flex flex-col gap-2.5">
          <p className="text-sm font-medium leading-[1.375rem] text-ink">{title}</p>
          <p className="text-sm leading-[1.375rem] text-ink-muted">{body}</p>
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
