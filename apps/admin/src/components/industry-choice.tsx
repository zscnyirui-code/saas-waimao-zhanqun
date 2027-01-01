// The trades as native radio cards, shared by sign-up and the setup wizard: arrow keys and one tab stop come with the inputs.
import type { Ref } from 'react'
import { IndustryIcon } from '@/components/industry-icon'

export function IndustryCards({
  name,
  options,
  selected,
  onSelect,
  firstRef,
}: {
  readonly name: string
  readonly options: readonly { readonly code: string; readonly label: string }[]
  readonly selected: string | null
  readonly onSelect: (code: string) => void
  readonly firstRef?: Ref<HTMLInputElement>
}) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {options.map((option, index) => (
        <label
          key={option.code}
          className="ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink has-checked:border-brand has-checked:bg-brand-soft has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand"
        >
          <input
            ref={index === 0 ? firstRef : undefined}
            type="radio"
            name={name}
            value={option.code}
            checked={selected === option.code}
            onChange={() => onSelect(option.code)}
            className="size-4 shrink-0 accent-brand"
          />
          <IndustryIcon industry={option.code} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{option.label}</span>
        </label>
      ))}
    </div>
  )
}
