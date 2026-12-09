// shadcn/ui Button（源码拷入，MIT）。颜色全部取自 globals.css 的令牌。
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import type * as React from 'react'
import { cn } from '@/lib/utils'

export const buttonVariants = cva(
  'ui-interactive inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] border text-sm font-medium disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'border-brand bg-brand text-on-brand hover:bg-brand-strong',
        secondary: 'border-transparent bg-surface-muted text-ink hover:bg-line',
        ghost: 'border-transparent bg-transparent text-ink-muted hover:bg-surface-hover hover:text-ink',
        outline: 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
      },
      size: {
        sm: 'px-2.5 py-1 text-xs',
        default: 'px-4 py-2',
        icon: 'size-9 p-0',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button'
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />
}
