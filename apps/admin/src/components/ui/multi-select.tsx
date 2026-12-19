'use client'

// Figma 0:1 节点 2287:476 Combobox（MultiSelect，default / open），基于 radix-ui Popover 实现。
// 字段内展示已选胶囊标签（带移除按钮），浮层列表支持关键词过滤与勾选状态切换。
import { Popover as PopoverPrimitive } from 'radix-ui'
import * as React from 'react'
import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'

export interface MultiSelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface MultiSelectProps {
  options: readonly MultiSelectOption[]
  value: readonly string[]
  onChange: (next: string[]) => void
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  removeLabel?: (label: string) => string
  disabled?: boolean
  className?: string
  'aria-label'?: string
}

export function MultiSelect({
  options,
  value,
  onChange,
  placeholder = '选择…',
  searchPlaceholder,
  emptyText = '无匹配项',
  removeLabel = (label) => `移除 ${label}`,
  disabled,
  className,
  'aria-label': ariaLabel,
}: MultiSelectProps) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')

  const selectedSet = React.useMemo(() => new Set(value), [value])
  const selectedOptions = React.useMemo(() => options.filter((o) => selectedSet.has(o.value)), [options, selectedSet])
  const filteredOptions = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q))
  }, [options, query])

  const toggleValue = (target: string) => {
    if (selectedSet.has(target)) {
      onChange(value.filter((v) => v !== target))
    } else {
      onChange([...value, target])
    }
  }

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <div
        data-slot="multi-select"
        className={cn(
          'ui-interactive flex min-h-11 w-80 flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1 hover:border-line-strong',
          disabled && 'pointer-events-none opacity-45',
          className,
        )}
      >
        {selectedOptions.map((opt) => (
          <span
            key={opt.value}
            data-slot="multi-select-tag"
            className="inline-flex min-h-7 items-center gap-1.5 rounded-full bg-surface-muted px-2.5 py-0.5 text-xs leading-[1.125rem] text-ink"
          >
            <span>{opt.label}</span>
            <button
              type="button"
              aria-label={removeLabel(opt.label)}
              disabled={disabled}
              onClick={() => onChange(value.filter((v) => v !== opt.value))}
              className="ui-interactive relative inline-flex size-5 items-center justify-center rounded-full text-ink-muted after:absolute after:-inset-3 after:content-[''] hover:bg-line hover:text-ink"
            >
              <Icon name="x" size={12} />
            </button>
          </span>
        ))}
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            data-slot="multi-select-trigger"
            disabled={disabled}
            aria-label={ariaLabel ?? placeholder}
            className="ui-interactive inline-flex min-h-11 flex-1 items-center justify-between gap-2 rounded-[4px] px-1 text-left text-sm leading-[1.375rem] text-ink-subtle hover:text-ink"
          >
            <span className="truncate">{placeholder}</span>
            <svg
              aria-hidden="true"
              focusable="false"
              viewBox="0 0 24 24"
              width={14}
              height={14}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0 text-ink-muted"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </PopoverPrimitive.Trigger>
      </div>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          data-slot="multi-select-options"
          align="start"
          sideOffset={4}
          className="z-50 w-80 rounded-[var(--radius-card)] border border-line bg-surface p-1.5 text-ink shadow-[var(--shadow-floating)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
        >
          {searchPlaceholder ? (
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="mb-1.5 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-2.5 py-2 text-sm text-ink placeholder:text-ink-subtle focus-visible:border-brand"
            />
          ) : null}
          <div role="listbox" aria-multiselectable="true" className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
            {filteredOptions.length === 0 ? (
              <p className="px-2.5 py-2 text-xs text-ink-muted">{emptyText}</p>
            ) : (
              filteredOptions.map((opt) => {
                const selected = selectedSet.has(opt.value)
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-option-value={opt.value}
                    disabled={opt.disabled}
                    onClick={() => toggleValue(opt.value)}
                    className={cn(
                      'ui-interactive flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2.5 py-2 text-left text-sm leading-[1.375rem] hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45',
                      selected ? 'bg-brand-soft font-medium text-brand' : 'text-ink',
                    )}
                  >
                    <span className="truncate">{opt.label}</span>
                    {selected ? <Icon name="check" size={16} className="shrink-0 text-brand" /> : null}
                  </button>
                )
              })
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
