'use client'

// Figma 组件库 v2（79:69 / 2274:16431）Tabs 原语：
// 基于已安装的 radix-ui Tabs，遵循 MWG tabs 规范：单行横向滚动 tablist、左右方向键与 Home/End 切换、
// 非纯色激活标识（border-b-2，WCAG 1.4.1）、>=44px 触控高度与 prefers-reduced-motion 降级。
import { Tabs as TabsPrimitive } from 'radix-ui'
import type * as React from 'react'
import { cn } from '@/lib/utils'

export function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot="tabs" className={cn('flex min-w-0 flex-col gap-3', className)} {...props} />
}

export function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn('flex w-full min-w-0 items-center gap-1 overflow-x-auto border-b border-line pb-1 motion-reduce:transition-none', className)}
      {...props}
    />
  )
}

/** Radix moves focus on a timer after the key press; doing it here keeps fast key presses in order. */
function moveFocus(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const current = event.currentTarget
  const list = current.closest('[role="tablist"]')
  if (!list || list.getAttribute('aria-orientation') === 'vertical') return
  const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'))
  const forward = current.closest('[dir]')?.getAttribute('dir') === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
  const back = forward === 'ArrowRight' ? 'ArrowLeft' : 'ArrowRight'
  const at = tabs.indexOf(current)
  const next =
    event.key === forward
      ? tabs[(at + 1) % tabs.length]
      : event.key === back
        ? tabs.at(at - 1)
        : event.key === 'Home'
          ? tabs[0]
          : event.key === 'End'
            ? tabs.at(-1)
            : undefined
  if (!next) return
  event.preventDefault()
  next.focus()
}

export function TabsTrigger({ className, onKeyDown, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      onKeyDown={(event) => {
        onKeyDown?.(event)
        moveFocus(event)
      }}
      className={cn(
        'ui-interactive inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-t-[var(--radius-control)] border-b-2 border-transparent px-3.5 py-2 text-sm font-medium whitespace-nowrap text-ink-muted hover:bg-surface-hover hover:text-ink data-[state=active]:border-brand data-[state=active]:bg-brand-soft data-[state=active]:text-brand disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content data-slot="tabs-content" className={cn('min-w-0 focus-visible:outline-none', className)} {...props} />
}
