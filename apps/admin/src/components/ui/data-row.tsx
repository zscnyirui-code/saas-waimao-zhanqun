// Figma 0:1 节点 2274:16431 组件库 v2 · 数据展示：DataRow（312:169829，自动布局自适应高度键值行）与 ListItem（237:28587）。
import type * as React from 'react'
import { cn } from '@/lib/utils'

export interface DataRowProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  label: string
  value: React.ReactNode
  trailing?: React.ReactNode
}

export function DataRow({ label, value, trailing, className, ...props }: DataRowProps) {
  return (
    <div
      data-slot="data-row"
      className={cn('flex items-start justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5', className)}
      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-xs font-normal leading-[1.125rem] text-ink-muted">{label}</span>
        <span className="min-w-0 break-words text-sm font-medium leading-[1.375rem] text-ink">{value}</span>
      </div>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </div>
  )
}

export interface ListItemProps extends Omit<React.ComponentProps<'div'>, 'children' | 'title'> {
  title: React.ReactNode
  description?: React.ReactNode
  trailing?: React.ReactNode
}

export function ListItem({ title, description, trailing, className, ...props }: ListItemProps) {
  return (
    <div data-slot="list-item" className={cn('flex items-center justify-between gap-3 border-b border-line px-4 py-3 last:border-b-0', className)} {...props}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium leading-[1.375rem] text-ink">{title}</span>
        {description ? <span className="text-xs leading-[1.125rem] text-ink-muted">{description}</span> : null}
      </div>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </div>
  )
}
