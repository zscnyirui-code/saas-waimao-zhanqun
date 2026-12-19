'use client'

// Figma 0:1 节点 2287:423 DatePicker（default / open），基于 radix-ui Popover 实现。
// 日期值统一为无时区漂移的 ISO 日历串 YYYY-MM-DD（参考 MWG capture-location-agnostic-data）。
import { Popover as PopoverPrimitive } from 'radix-ui'
import * as React from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DEFAULT_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

function parseIsoDate(raw: string | undefined): { year: number; month: number; day: number } | null {
  if (!raw) return null
  const m = ISO_DATE_RE.exec(raw.trim())
  if (!m?.[1] || !m[2] || !m[3]) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year, month, day }
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** 周一为第一列（0..6） */
function firstWeekdayOffset(year: number, month: number): number {
  const dow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  return (dow + 6) % 7
}

export interface DatePickerProps {
  value?: string
  onChange?: (isoDate: string) => void
  placeholder?: string
  disabled?: boolean
  today?: string
  weekdays?: readonly string[]
  formatMonthTitle?: (year: number, month: number) => string
  prevMonthLabel?: string
  nextMonthLabel?: string
  className?: string
  'aria-label'?: string
}

export function DatePicker({
  value,
  onChange,
  placeholder = 'YYYY-MM-DD',
  disabled,
  today,
  weekdays = DEFAULT_WEEKDAYS,
  formatMonthTitle = (y, m) => `${y} 年 ${m} 月`,
  prevMonthLabel = '上个月',
  nextMonthLabel = '下个月',
  className,
  'aria-label': ariaLabel,
}: DatePickerProps) {
  const parsed = parseIsoDate(value)
  const parsedYear = parsed?.year
  const parsedMonth = parsed?.month
  const fallback = React.useMemo(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() + 1 }
  }, [])
  const [open, setOpen] = React.useState(false)
  const [view, setView] = React.useState(() => ({
    year: parsedYear ?? fallback.year,
    month: parsedMonth ?? fallback.month,
  }))

  React.useEffect(() => {
    if (parsedYear !== undefined && parsedMonth !== undefined) {
      setView({ year: parsedYear, month: parsedMonth })
    }
  }, [parsedYear, parsedMonth])

  const shiftMonth = (delta: number) => {
    setView((prev) => {
      const idx = prev.year * 12 + (prev.month - 1) + delta
      return { year: Math.floor(idx / 12), month: (idx % 12) + 1 }
    })
  }

  const totalDays = daysInMonth(view.year, view.month)
  const offset = firstWeekdayOffset(view.year, view.month)
  const cells: Array<{ key: string; iso: string | null }> = [
    ...Array.from({ length: offset }, (_, i) => ({ key: `pad-${view.year}-${view.month}-${i + 1}`, iso: null })),
    ...Array.from({ length: totalDays }, (_, i) => {
      const iso = formatIsoDate(view.year, view.month, i + 1)
      return { key: iso, iso }
    }),
  ]

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          data-slot="date-picker-trigger"
          disabled={disabled}
          aria-label={ariaLabel}
          className={cn(
            'ui-interactive inline-flex min-h-11 w-60 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm leading-[1.375rem] hover:border-line-strong disabled:pointer-events-none disabled:opacity-45',
            value ? 'text-ink' : 'text-ink-subtle',
            className,
          )}
        >
          <span className="truncate tabular-nums">{value || placeholder}</span>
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
            className="shrink-0 text-ink-muted"
          >
            <rect width="18" height="18" x="3" y="4" rx="2" />
            <path d="M16 2v4" />
            <path d="M8 2v4" />
            <path d="M3 10h18" />
          </svg>
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          data-slot="date-picker-calendar"
          align="start"
          sideOffset={6}
          className="z-50 w-[336px] max-w-[calc(100vw-1.5rem)] rounded-[var(--radius-card)] border border-line bg-surface p-3 text-ink shadow-[var(--shadow-floating)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <button
              type="button"
              aria-label={prevMonthLabel}
              onClick={() => shiftMonth(-1)}
              className="ui-interactive inline-flex size-11 min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <Icon name="chevronRight" size={16} className="rotate-180" />
            </button>
            <span className="text-sm font-medium leading-[1.375rem] text-ink">{formatMonthTitle(view.year, view.month)}</span>
            <button
              type="button"
              aria-label={nextMonthLabel}
              onClick={() => shiftMonth(1)}
              className="ui-interactive inline-flex size-11 min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <Icon name="chevronRight" size={16} />
            </button>
          </div>
          <div className="mb-1 grid grid-cols-7 text-center">
            {weekdays.map((wd) => (
              <span key={wd} className="flex h-6 items-center justify-center text-xs text-ink-muted">
                {wd}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-y-0.5">
            {cells.map(({ key, iso }) => {
              if (!iso) return <span key={key} className="size-11" />
              const isSelected = iso === value
              const isToday = iso === today
              const dayNum = Number(iso.slice(8, 10))
              return (
                <button
                  key={key}
                  type="button"
                  data-date={iso}
                  data-selected={isSelected ? 'true' : undefined}
                  data-today={isToday ? 'true' : undefined}
                  aria-pressed={isSelected}
                  onClick={() => {
                    onChange?.(iso)
                    setOpen(false)
                  }}
                  className={cn(
                    'ui-interactive inline-flex size-11 min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] text-sm tabular-nums',
                    isSelected
                      ? 'bg-brand font-medium text-on-brand hover:bg-brand-strong'
                      : isToday
                        ? 'border border-brand bg-brand-soft font-medium text-brand hover:bg-brand-soft'
                        : 'text-ink hover:bg-surface-hover',
                  )}
                >
                  {dayNum}
                </button>
              )
            })}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
