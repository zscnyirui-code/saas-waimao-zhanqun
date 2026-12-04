// 状态徽标：圆点加文字（不只靠颜色传达状态）。色调取自 globals.css 的状态令牌，与 Figma 询盘稿的状态胶囊一致。
import type * as React from 'react'
import { cn } from '@/lib/utils'

export type Tone = 'brand' | 'ok' | 'warn' | 'danger' | 'info' | 'neutral'

const TONE: Record<Tone, string> = {
  brand: 'bg-brand-soft text-brand',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
  neutral: 'bg-surface-muted text-ink-muted',
}

export function Badge({ tone = 'neutral', dot = true, className, children, ...props }: React.ComponentProps<'span'> & { tone?: Tone; dot?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', TONE[tone], className)} {...props}>
      {dot ? <span aria-hidden="true" className="size-1.5 rounded-full bg-current" /> : null}
      {children}
    </span>
  )
}
