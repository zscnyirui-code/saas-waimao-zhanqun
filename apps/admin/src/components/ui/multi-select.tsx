'use client'

// Figma 0:1 节点 2287:476 Combobox（MultiSelect，default / open），浮层用 radix-ui Popover（定位与避让视口边缘），选项列表用 cmdk（方向键、Home / End、Enter 勾选）。
// 字段内展示已选胶囊标签（带移除按钮），浮层列表支持关键词过滤与勾选状态切换。
import { Command } from 'cmdk'
import { Popover as PopoverPrimitive } from 'radix-ui'
import * as React from 'react'
import { Icon } from '@/components/icons'
import { PaletteInput } from '@/components/ui/palette-input'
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
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)
  const listRef = React.useRef<HTMLDivElement>(null)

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
              onClick={() => {
                onChange(value.filter((v) => v !== opt.value))
                // 胶囊连同按钮一起消失，焦点交给下拉按钮，键盘用户不会掉回页面开头
                triggerRef.current?.focus()
              }}
              className="ui-interactive relative inline-flex size-5 items-center justify-center rounded-full text-ink-muted after:absolute after:-inset-3 after:content-[''] hover:bg-line hover:text-ink"
            >
              <Icon name="x" size={12} />
            </button>
          </span>
        ))}
        <PopoverPrimitive.Trigger asChild>
          <button
            ref={triggerRef}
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
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            ;(searchPlaceholder ? searchRef : listRef).current?.focus()
          }}
          className="z-50 w-80 rounded-[var(--radius-card)] border border-line bg-surface p-1.5 text-ink shadow-[var(--shadow-floating)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
        >
          <Command label={ariaLabel ?? placeholder} shouldFilter={false} loop vimBindings={false}>
            {searchPlaceholder ? (
              <PaletteInput
                ref={searchRef}
                value={query}
                onValueChange={setQuery}
                placeholder={searchPlaceholder}
                className="mb-1.5 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-2.5 py-2 text-sm text-ink placeholder:text-ink-subtle focus-visible:border-brand"
              />
            ) : null}
            <Command.List
              ref={listRef}
              label={ariaLabel ?? placeholder}
              aria-multiselectable="true"
              className="max-h-56 overflow-y-auto [&>[cmdk-list-sizer]]:flex [&>[cmdk-list-sizer]]:flex-col [&>[cmdk-list-sizer]]:gap-0.5"
            >
              {filteredOptions.length === 0 ? <p className="px-2.5 py-2 text-xs text-ink-muted">{emptyText}</p> : null}
              {filteredOptions.map((opt) => {
                const checked = selectedSet.has(opt.value)
                return (
                  <Command.Item key={opt.value} asChild value={opt.value} disabled={opt.disabled} onSelect={() => toggleValue(opt.value)}>
                    <button
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-checked={checked}
                      data-option-value={opt.value}
                      disabled={opt.disabled}
                      className={cn(
                        'ui-interactive flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2.5 py-2 text-left text-sm leading-[1.375rem] data-[selected=true]:bg-surface-hover disabled:pointer-events-none disabled:opacity-45',
                        checked
                          ? 'bg-brand-soft font-medium text-brand data-[selected=true]:ring-2 data-[selected=true]:ring-brand data-[selected=true]:ring-inset'
                          : 'text-ink',
                      )}
                    >
                      <span className="truncate">{opt.label}</span>
                      {checked ? <Icon name="check" size={16} className="shrink-0 text-brand" /> : null}
                    </button>
                  </Command.Item>
                )
              })}
            </Command.List>
          </Command>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
