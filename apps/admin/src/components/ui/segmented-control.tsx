'use client'

// Figma 0:1 节点 2286:407 SegmentedControl（selected=1/2/3）：基于 radix-ui ToggleGroup（单选模式）。
// 外框 bg-surface-muted、圆角 --radius-control、内边距 3px；选中项白底 + --shadow-card，150ms ease-out。
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui'
import type * as React from 'react'
import { cn } from '@/lib/utils'

export interface SegmentedControlProps
  extends Omit<React.ComponentProps<typeof ToggleGroupPrimitive.Root>, 'type' | 'value' | 'defaultValue' | 'onValueChange'> {
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
}

export function SegmentedControl({ className, value, defaultValue, onValueChange, ...props }: SegmentedControlProps) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      data-slot="segmented-control"
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => {
        // 分段切换始终保留一个选中项，再次点击当前项时不清空
        if (next && onValueChange) onValueChange(next)
      }}
      className={cn('inline-flex items-center gap-0.5 rounded-[var(--radius-control)] bg-surface-muted p-[3px]', className)}
      {...props}
    />
  )
}

export function SegmentedControlItem({ className, ...props }: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="segmented-control-item"
      className={cn(
        'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-sm font-normal leading-[1.375rem] text-ink-muted hover:text-ink disabled:pointer-events-none disabled:opacity-45 data-[state=on]:bg-surface data-[state=on]:font-medium data-[state=on]:text-ink data-[state=on]:shadow-[var(--shadow-card)]',
        className,
      )}
      {...props}
    />
  )
}
