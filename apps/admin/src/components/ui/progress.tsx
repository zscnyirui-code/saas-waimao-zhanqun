'use client'

// Figma FRZ09/Loading/Progress ×4（165:75449 / 165:75453）Progress 原语：
// 基于已安装的 radix-ui Progress 完整覆盖四态：
// - active（进行中，确定百分比）
// - complete（已完成，100%）
// - unavailable（服务/凭据不可用，不伪造 0%）
// - indicator（不确定活动态，aria-busy="true" + motion-safe:animate-pulse / motion-reduce:animate-none）
import { Progress as ProgressPrimitive } from 'radix-ui'
import type * as React from 'react'
import { cn } from '@/lib/utils'

export type ProgressState = 'active' | 'complete' | 'unavailable' | 'indicator'

export interface ProgressProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  state?: ProgressState
  value?: number | null
  max?: number
  label?: string
  valueText?: string
  hint?: string
}

function clampProgress(value: number, max: number): number {
  if (!Number.isFinite(value) || max <= 0) return 0
  return Math.max(0, Math.min(max, value))
}

export function Progress({ state = 'active', value, max = 100, label, valueText, hint, className, ...props }: ProgressProps) {
  const safeMax = max > 0 ? max : 100
  const resolvedValue = state === 'complete' ? safeMax : state === 'active' ? clampProgress(typeof value === 'number' ? value : 0, safeMax) : null
  const percent = resolvedValue !== null ? Math.round((resolvedValue / safeMax) * 100) : null
  const displayValueText = valueText ?? (percent !== null ? `${percent}%` : undefined)

  return (
    <div
      data-slot="progress-field"
      data-progress-state={state}
      aria-busy={state === 'indicator' ? 'true' : undefined}
      className={cn('flex min-w-0 flex-col gap-1.5', className)}
      {...props}
    >
      {label || displayValueText ? (
        <div className="flex items-baseline justify-between gap-2">
          {label ? <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{label}</span> : <span />}
          {displayValueText ? <span className="type-caption shrink-0 tabular-nums text-ink-muted">{displayValueText}</span> : null}
        </div>
      ) : null}

      <ProgressPrimitive.Root
        data-slot="progress"
        value={resolvedValue}
        max={safeMax}
        aria-label={label}
        aria-valuetext={displayValueText}
        className={cn(
          'relative h-2.5 w-full overflow-hidden rounded-[var(--radius-pill)]',
          state === 'unavailable' ? 'border border-dashed border-line-strong bg-surface-muted' : 'bg-surface-muted',
        )}
      >
        {state === 'unavailable' ? null : (
          <ProgressPrimitive.Indicator
            data-slot="progress-indicator"
            className={cn(
              'h-full rounded-[var(--radius-pill)] transition-transform duration-200 ease-out motion-reduce:transition-none',
              state === 'complete'
                ? 'w-full bg-ok'
                : state === 'indicator'
                  ? 'w-2/5 bg-brand motion-safe:animate-pulse motion-reduce:animate-none'
                  : 'w-full bg-brand',
            )}
            style={state === 'indicator' || percent === null ? undefined : { transform: `translateX(-${100 - percent}%)` }}
          />
        )}
      </ProgressPrimitive.Root>

      {hint ? <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{hint}</p> : null}
    </div>
  )
}
