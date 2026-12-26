'use client'

// Figma 0:1 节点 2287:423 DatePicker（default / open）：radix-ui Popover 里放 react-day-picker 日历。
// 日期值统一为无时区漂移的 ISO 日历串 YYYY-MM-DD（参考 MWG capture-location-agnostic-data），
// 日历内部只用本地时区的年月日构造和读取 Date，不经过 UTC 换算。
import { Popover as PopoverPrimitive } from 'radix-ui'
import * as React from 'react'
import { type DayButtonProps, DayPicker } from 'react-day-picker'
import { enUS, zhCN } from 'react-day-picker/locale'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function parseIsoDate(raw: string | undefined): Date | undefined {
  const m = ISO_DATE_RE.exec(raw?.trim() ?? '')
  if (!m) return undefined
  const [year, month, day] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])]
  const date = new Date(2000, month, day, 12)
  date.setFullYear(year)
  return date.getMonth() === month && date.getDate() === day ? date : undefined
}

function formatIsoDate(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const NAV_BUTTON_CLASS =
  'ui-interactive inline-flex size-11 min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink aria-disabled:opacity-45'

function DayButton({ day, modifiers, className, ...props }: DayButtonProps) {
  const ref = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus()
  }, [modifiers.focused])
  return (
    <button
      ref={ref}
      {...props}
      data-date={day.isoDate}
      data-selected={modifiers.selected ? 'true' : undefined}
      data-today={modifiers.today ? 'true' : undefined}
      className={cn(
        'ui-interactive inline-flex size-11 min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] text-sm tabular-nums disabled:pointer-events-none disabled:opacity-45',
        modifiers.selected
          ? 'bg-brand font-medium text-on-brand hover:bg-brand-strong'
          : modifiers.today
            ? 'border border-brand bg-brand-soft font-medium text-brand hover:bg-brand-soft'
            : 'text-ink hover:bg-surface-hover',
      )}
    />
  )
}

function Chevron({ orientation }: { orientation?: string }) {
  return <Icon name="chevronRight" size={16} className={orientation === 'left' ? 'rotate-180' : undefined} />
}

export interface DatePickerProps {
  value?: string
  onChange?: (isoDate: string) => void
  placeholder?: string
  disabled?: boolean
  today?: string
  /** 可选日期范围（含两端），YYYY-MM-DD */
  min?: string
  max?: string
  /** 周一起排列的七个星期名；不传时按页面语言 */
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
  min,
  max,
  weekdays,
  formatMonthTitle,
  prevMonthLabel,
  nextMonthLabel,
  className,
  'aria-label': ariaLabel,
}: DatePickerProps) {
  const selected = parseIsoDate(value)
  const first = parseIsoDate(min)
  const last = parseIsoDate(max)
  const [open, setOpen] = React.useState(false)
  const [month, setMonth] = React.useState<Date>()

  // 日历只在客户端展开时渲染，语言取页面 <html lang>。
  const locale = open && document.documentElement.lang.startsWith('zh') ? zhCN : enUS
  const monthTitle = new Intl.DateTimeFormat(locale.code, { year: 'numeric', month: 'long' })

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setMonth(selected ?? parseIsoDate(today) ?? new Date())
        setOpen(next)
      }}
    >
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
          // 焦点落在已选日或今天上，方向键即可移动。必须等浮层的焦点范围登记后再移：
          // 放在模态抽屉里时，更早的 focus() 会被抽屉的焦点范围拉回触发按钮。
          onOpenAutoFocus={(event) => {
            const day = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('button[data-date][tabindex="0"]')
            if (!day) return
            event.preventDefault()
            day.focus()
          }}
          className="z-50 w-[336px] max-w-[calc(100vw-1.5rem)] rounded-[var(--radius-card)] border border-line bg-surface p-3 text-ink shadow-[var(--shadow-floating)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
        >
          <DayPicker
            mode="single"
            required
            autoFocus
            navLayout="around"
            locale={locale}
            selected={selected}
            onSelect={(next: Date) => {
              onChange?.(formatIsoDate(next))
              setOpen(false)
            }}
            month={month}
            onMonthChange={setMonth}
            today={parseIsoDate(today)}
            startMonth={first}
            endMonth={last}
            disabled={[...(first ? [{ before: first }] : []), ...(last ? [{ after: last }] : [])]}
            formatters={{
              formatCaption: (date) => (formatMonthTitle ? formatMonthTitle(date.getFullYear(), date.getMonth() + 1) : monthTitle.format(date)),
              ...(weekdays ? { formatWeekdayName: (date: Date) => weekdays[(date.getDay() + 6) % 7] ?? '' } : {}),
            }}
            labels={{
              ...(prevMonthLabel ? { labelPrevious: () => prevMonthLabel } : {}),
              ...(nextMonthLabel ? { labelNext: () => nextMonthLabel } : {}),
            }}
            components={{
              DayButton,
              Chevron,
            }}
            classNames={{
              month: 'grid grid-cols-[auto_1fr_auto] items-center gap-y-2',
              button_previous: NAV_BUTTON_CLASS,
              button_next: NAV_BUTTON_CLASS,
              month_caption: 'text-center text-sm font-medium leading-[1.375rem] text-ink',
              month_grid: 'col-span-3 w-full border-collapse',
              weekday: 'h-6 text-center text-xs font-normal text-ink-muted',
              day: 'p-0 text-center',
            }}
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
