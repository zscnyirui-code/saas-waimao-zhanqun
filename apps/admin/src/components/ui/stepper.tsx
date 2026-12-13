// Figma 0:1 节点 2286:344 StepperItem（done / current / upcoming / error）与 2286:345 Stepper。
// 按 MWG forms §11：使用 <nav><ol> 与 aria-current="step" 表达当前步骤。
import * as React from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export type StepperItemState = 'done' | 'current' | 'upcoming' | 'error'

export interface StepperProps extends React.ComponentProps<'nav'> {
  children?: React.ReactNode
}

export function Stepper({ className, children, ...props }: StepperProps) {
  const items = React.Children.toArray(children)
  return (
    <nav data-slot="stepper" className={cn('w-full overflow-x-auto', className)} {...props}>
      <ol className="flex items-center gap-2">
        {items.map((child, idx) => {
          const isLast = idx === items.length - 1
          const state = React.isValidElement<{ state?: StepperItemState }>(child) ? child.props.state : undefined
          return (
            <React.Fragment key={React.isValidElement(child) && child.key != null ? child.key : idx}>
              {child}
              {!isLast ? (
                <li
                  aria-hidden="true"
                  data-slot="stepper-connector"
                  className={cn('h-0.5 w-12 shrink-0 rounded-full', state === 'done' ? 'bg-brand' : 'bg-line')}
                />
              ) : null}
            </React.Fragment>
          )
        })}
      </ol>
    </nav>
  )
}

export interface StepperItemProps extends Omit<React.ComponentProps<'li'>, 'children'> {
  step: number | string
  label: string
  state: StepperItemState
}

const DOT_CLASS: Record<StepperItemState, string> = {
  done: 'bg-brand text-on-brand border-brand',
  current: 'bg-brand-soft text-brand border-brand font-medium',
  upcoming: 'bg-surface-muted text-ink-muted border-line',
  error: 'bg-danger-soft text-danger border-danger font-medium',
}

const LABEL_CLASS: Record<StepperItemState, string> = {
  done: 'font-normal text-ink',
  current: 'font-medium text-ink',
  upcoming: 'font-normal text-ink-muted',
  error: 'font-medium text-danger',
}

export function StepperItem({ step, label, state, className, ...props }: StepperItemProps) {
  return (
    <li
      data-slot="stepper-item"
      data-state={state}
      aria-current={state === 'current' ? 'step' : undefined}
      className={cn('inline-flex shrink-0 items-center gap-2 text-sm leading-[1.375rem]', className)}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs leading-[1.125rem]', DOT_CLASS[state])}
      >
        {state === 'done' ? <Icon name="check" size={14} /> : state === 'error' ? '!' : step}
      </span>
      <span className={LABEL_CLASS[state]}>{label}</span>
    </li>
  )
}
