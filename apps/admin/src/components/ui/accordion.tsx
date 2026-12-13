'use client'

// Figma 0:1 节点 2286:381 Accordion（open=false / true），基于 radix-ui Accordion 实现。
// 遵循 Tokens v2、圆角 --radius-card（12px）与 150ms ease-out 箭头旋转（motion-safe）。
import { Accordion as AccordionPrimitive } from 'radix-ui'
import type * as React from 'react'
import { cn } from '@/lib/utils'

export function Accordion({ className, ...props }: React.ComponentProps<typeof AccordionPrimitive.Root>) {
  return <AccordionPrimitive.Root data-slot="accordion" className={cn('flex flex-col gap-2', className)} {...props} />
}

export function AccordionItem({ className, ...props }: React.ComponentProps<typeof AccordionPrimitive.Item>) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      className={cn('overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface', className)}
      {...props}
    />
  )
}

export function AccordionTrigger({ className, children, ...props }: React.ComponentProps<typeof AccordionPrimitive.Trigger>) {
  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          'ui-interactive group flex min-h-11 flex-1 items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium leading-[1.375rem] text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45',
          className,
        )}
        {...props}
      >
        <span>{children}</span>
        <svg
          aria-hidden="true"
          focusable="false"
          viewBox="0 0 24 24"
          width={16}
          height={16}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0 text-ink-muted motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out group-data-[state=open]:rotate-180"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

export function AccordionContent({ className, children, ...props }: React.ComponentProps<typeof AccordionPrimitive.Content>) {
  return (
    <AccordionPrimitive.Content
      data-slot="accordion-content"
      className={cn('border-t border-line px-4 py-3 text-sm leading-[1.375rem] text-ink-muted', className)}
      {...props}
    >
      {children}
    </AccordionPrimitive.Content>
  )
}
