'use client'

// The open-source parts the easy editor is built with:
// - ColorSwatchPopover: react-colorful inside the Radix popover the admin already uses
// - HorizontalCardCarousel: embla-carousel-react strip with arrows and arrow keys
// - the converter of the formatted-text box (rich-text-tiptap.ts)
import useEmblaCarousel from 'embla-carousel-react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useState } from 'react'
import { HexColorPicker } from 'react-colorful'
import { cn } from '@/lib/utils'

export { richTextDocToTipTap, tipTapToRichTextDoc } from './rich-text-tiptap.ts'

const HEX = /^#[0-9a-f]{6}$/i

export function ColorSwatchPopover({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: string
  onChange: (hex: string) => void
  label: string
  disabled?: boolean
}) {
  const shown = HEX.test(value) ? value.toLowerCase() : '#000000'
  // what is being typed, which is a colour only once all six digits are there
  const [draft, setDraft] = useState<string | null>(null)
  const take = (raw: string) => {
    setDraft(raw)
    if (HEX.test(raw)) onChange(raw.toLowerCase())
  }
  return (
    <PopoverPrimitive.Root onOpenChange={() => setDraft(null)}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={label}
          data-color-swatch-trigger=""
          className="ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-40"
        >
          <span aria-hidden="true" className="size-5 shrink-0 rounded-full border border-line-strong" style={{ backgroundColor: shown }} />
          <span className="font-mono text-xs uppercase text-ink-muted">{shown}</span>
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          aria-label={label}
          data-color-picker-popover=""
          data-editor-portal=""
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-surface p-3 text-sm text-ink shadow-[var(--shadow-floating)] outline-none"
        >
          <HexColorPicker color={shown} onChange={(next) => take(next.toLowerCase())} />
          <input
            type="text"
            aria-label={label}
            autoComplete="off"
            spellCheck={false}
            maxLength={7}
            value={draft ?? shown}
            onChange={(e) => take(e.target.value.trim())}
            onBlur={() => setDraft(null)}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-2.5 font-mono text-xs text-ink"
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

const prefersLessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const ARROW =
  'ui-interactive inline-flex size-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-ink hover:bg-surface-hover disabled:opacity-40'

export function HorizontalCardCarousel({
  label,
  prevLabel = 'Previous',
  nextLabel = 'Next',
  items,
  itemClassName = 'basis-44',
}: {
  label: string
  prevLabel?: string
  nextLabel?: string
  items: readonly { id: string; content: ReactNode }[]
  itemClassName?: string
}) {
  const [emblaRef, emblaApi] = useEmblaCarousel({ align: 'start', containScroll: 'trimSnaps' })
  const [canPrev, setCanPrev] = useState(false)
  const [canNext, setCanNext] = useState(false)

  const syncButtons = useCallback(() => {
    if (!emblaApi) return
    setCanPrev(emblaApi.canScrollPrev())
    setCanNext(emblaApi.canScrollNext())
  }, [emblaApi])

  useEffect(() => {
    if (!emblaApi) return
    syncButtons()
    emblaApi.on('select', syncButtons)
    emblaApi.on('reInit', syncButtons)
    return () => {
      emblaApi.off('select', syncButtons)
      emblaApi.off('reInit', syncButtons)
    }
  }, [emblaApi, syncButtons])

  /** Left and right move between the cards; the strip scrolls with the focus */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    const cards = [...event.currentTarget.querySelectorAll<HTMLElement>('button')]
    const at = cards.indexOf(event.target as HTMLElement)
    const next = cards[at + step]
    if (at < 0 || !next) return
    event.preventDefault()
    next.focus({ preventScroll: true })
    emblaApi?.scrollTo(at + step, prefersLessMotion())
  }

  return (
    <section aria-label={label} data-embla-carousel="" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink-muted">{label}</span>
        <div className="flex items-center gap-1">
          <button type="button" aria-label={prevLabel} disabled={!canPrev} onClick={() => emblaApi?.scrollPrev(prefersLessMotion())} className={ARROW}>
            <ChevronLeft aria-hidden="true" size={16} />
          </button>
          <button type="button" aria-label={nextLabel} disabled={!canNext} onClick={() => emblaApi?.scrollNext(prefersLessMotion())} className={ARROW}>
            <ChevronRight aria-hidden="true" size={16} />
          </button>
        </div>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only hands the arrow keys of the cards in it */}
      <div ref={emblaRef} className="overflow-hidden" onKeyDown={onKeyDown}>
        <div className="flex gap-2">
          {items.map((item) => (
            <div key={item.id} className={cn('min-w-0 shrink-0', itemClassName)}>
              {item.content}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
