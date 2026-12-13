'use client'

// Figma 0:1 节点 2286:424 TableHeaderCell（sort=none / asc / desc）。
// 严格遵循 MWG sortable-table：排序按钮必须是 <th scope="col"> 内的原生 <button type="button">；
// 仅已排序列在 <th> 上设 aria-sort="ascending" 或 "descending"，未排序列不设 aria-sort（不写 aria-sort="none"）。
import type * as React from 'react'
import { cn } from '@/lib/utils'

export type SortDirection = 'none' | 'asc' | 'desc'

export interface SortableHeaderProps extends Omit<React.ComponentProps<'th'>, 'children'> {
  sort: SortDirection
  onSort: () => void
  children?: React.ReactNode
}

export function SortableHeader({ sort, onSort, children, className, ...props }: SortableHeaderProps) {
  const ariaSort = sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : undefined

  return (
    <th
      scope="col"
      data-slot="sortable-header"
      data-sort={sort}
      aria-sort={ariaSort}
      className={cn('bg-surface-muted p-0 text-left text-sm font-medium leading-[1.375rem]', className)}
      {...props}
    >
      <button
        type="button"
        onClick={onSort}
        className={cn(
          'ui-interactive inline-flex h-full min-h-[38px] w-full items-center gap-1 px-3 py-2 text-left font-medium hover:bg-surface-hover',
          sort === 'none' ? 'text-ink-muted hover:text-ink' : 'text-ink',
        )}
      >
        <span>{children}</span>
        <svg
          aria-hidden="true"
          focusable="false"
          viewBox="0 0 16 16"
          width={14}
          height={14}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0"
        >
          <path d="M5 6.5 8 3.5l3 3" className={sort === 'asc' ? 'text-ink opacity-100' : 'text-ink-subtle opacity-50'} />
          <path d="M5 9.5 8 12.5l3-3" className={sort === 'desc' ? 'text-ink opacity-100' : 'text-ink-subtle opacity-50'} />
        </svg>
      </button>
    </th>
  )
}
