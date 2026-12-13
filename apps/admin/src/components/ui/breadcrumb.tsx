// Figma 0:1 节点 2286:321 Breadcrumb（levels=2/3）：14px Body 浅色路径 + 14px Body/Strong 当前页。
import type * as React from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export function Breadcrumb({ className, ...props }: React.ComponentProps<'nav'>) {
  return <nav data-slot="breadcrumb" className={cn('text-sm leading-[1.375rem]', className)} {...props} />
}

export function BreadcrumbList({ className, ...props }: React.ComponentProps<'ol'>) {
  return <ol data-slot="breadcrumb-list" className={cn('flex flex-wrap items-center gap-1.5 text-ink-muted', className)} {...props} />
}

export function BreadcrumbItem({ className, ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="breadcrumb-item" className={cn('inline-flex items-center gap-1.5', className)} {...props} />
}

export function BreadcrumbLink({ className, ...props }: React.ComponentProps<'a'>) {
  return <a data-slot="breadcrumb-link" className={cn('ui-interactive rounded-[4px] font-normal text-ink-muted hover:text-ink', className)} {...props} />
}

export function BreadcrumbPage({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="breadcrumb-page" aria-current="page" className={cn('font-medium text-ink', className)} {...props} />
}

export function BreadcrumbSeparator({ className, children, ...props }: React.ComponentProps<'li'>) {
  return (
    <li
      data-slot="breadcrumb-separator"
      role="presentation"
      aria-hidden="true"
      className={cn('inline-flex items-center text-ink-subtle', className)}
      {...props}
    >
      {children ?? <Icon name="chevronRight" size={14} />}
    </li>
  )
}
