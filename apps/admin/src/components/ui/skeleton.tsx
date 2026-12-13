// Figma 0:1 节点 2287:483 Skeleton/Card 与 2287:515 Skeleton/Table。
// 动画仅挂在 motion-safe:animate-pulse 下（遵守 prefers-reduced-motion），向辅助技术暴露 role="status" 与可读加载说明。
import type * as React from 'react'
import { cn } from '@/lib/utils'

export function SkeletonLine({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      aria-hidden="true"
      data-slot="skeleton-line"
      className={cn('block h-3.5 rounded-full bg-surface-muted motion-safe:animate-pulse', className)}
      {...props}
    />
  )
}

export interface SkeletonCardProps extends React.ComponentProps<'div'> {
  lines?: number
  label?: string
}

const CARD_WIDTHS = ['w-2/5', 'w-2/3', 'w-5/6', 'w-3/5'] as const

function makeKeys(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`)
}

export function SkeletonCard({ lines = 4, label = '加载中', className, ...props }: SkeletonCardProps) {
  const lineKeys = makeKeys(lines, 'card-line')
  return (
    <div
      role="status"
      data-slot="skeleton-card"
      className={cn('flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-5', className)}
      {...props}
    >
      <span className="sr-only">{label}</span>
      {lineKeys.map((key, idx) => (
        <SkeletonLine key={key} className={CARD_WIDTHS[idx % CARD_WIDTHS.length]} />
      ))}
    </div>
  )
}

export interface SkeletonTableProps extends React.ComponentProps<'div'> {
  rows?: number
  columns?: number
  label?: string
}

export function SkeletonTable({ rows = 5, columns = 4, label = '加载中', className, ...props }: SkeletonTableProps) {
  const colKeys = makeKeys(columns, 'col')
  const rowKeys = makeKeys(rows, 'row')
  return (
    <div
      role="status"
      data-slot="skeleton-table"
      className={cn('overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface', className)}
      {...props}
    >
      <span className="sr-only">{label}</span>
      <div className="grid gap-6 bg-surface-muted px-4 py-3.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {colKeys.map((key) => (
          <SkeletonLine key={`head-${key}`} className="bg-line" />
        ))}
      </div>
      {rowKeys.map((rowKey) => (
        <div key={rowKey} className="grid gap-6 border-t border-line px-4 py-3.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {colKeys.map((colKey, c) => (
            <SkeletonLine key={`${rowKey}-${colKey}`} className={c === 0 ? 'w-3/4' : 'w-1/2'} />
          ))}
        </div>
      ))}
    </div>
  )
}
