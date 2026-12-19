// shadcn/ui Button（源码拷入，MIT）。颜色全部取自 globals.css 的令牌。
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import type * as React from 'react'
import { cn } from '@/lib/utils'

const ACTIVE_GUARD = '[&:enabled:active:not([aria-disabled=true]):not([aria-busy=true])]'

export const buttonVariants = cva(
  'ui-interactive inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] border text-sm font-medium disabled:pointer-events-none disabled:opacity-45 aria-[disabled=true]:pointer-events-none aria-[disabled=true]:opacity-45 aria-[busy=true]:opacity-85',
  {
    variants: {
      variant: {
        default: `border-brand bg-brand text-on-brand hover:bg-brand-strong ${ACTIVE_GUARD}:bg-brand-strong ${ACTIVE_GUARD}:shadow-none`,
        secondary: `border-transparent bg-surface-muted text-ink hover:bg-line ${ACTIVE_GUARD}:border-line-strong ${ACTIVE_GUARD}:bg-surface-muted ${ACTIVE_GUARD}:text-ink ${ACTIVE_GUARD}:shadow-none`,
        ghost: `border-transparent bg-transparent text-ink-muted hover:bg-surface-hover hover:text-ink ${ACTIVE_GUARD}:bg-surface-muted ${ACTIVE_GUARD}:text-ink ${ACTIVE_GUARD}:shadow-none`,
        outline: `border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink ${ACTIVE_GUARD}:border-line-strong ${ACTIVE_GUARD}:bg-surface-muted ${ACTIVE_GUARD}:text-ink ${ACTIVE_GUARD}:shadow-none`,
        danger: `border-danger bg-danger text-on-brand hover:bg-danger/90 ${ACTIVE_GUARD}:bg-danger/90 ${ACTIVE_GUARD}:shadow-none`,
      },
      size: {
        sm: 'min-h-11 px-3 py-1.5 text-xs',
        default: 'min-h-11 px-4 py-2',
        icon: 'size-11 min-h-11 min-w-11 p-0',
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
