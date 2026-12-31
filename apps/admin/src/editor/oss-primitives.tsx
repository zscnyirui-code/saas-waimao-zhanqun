'use client'

// Wave 1 PR-03 — Proven MIT/ISC OSS UI primitives for the Apple HIG editor shell:
// - FloatingPopover: @floating-ui/react collision-aware floating popover (offset + flip + shift + click/dismiss/focus)
// - ColorSwatchPopover: react-colorful HexColorPicker inside FloatingPopover with accessible hex input
// - RichTextMiniEditor: @tiptap/react + @tiptap/starter-kit + @tiptap/extension-link WYSIWYG rich-text editor
// - HorizontalCardCarousel: embla-carousel-react touch/trackpad horizontal card strip
// - ResponsiveBottomSheet: vaul bottom-sheet drawer for <1024px tablet & compact-window editor tools/settings
import {
  autoUpdate,
  FloatingFocusManager,
  FloatingPortal,
  flip,
  offset,
  type Placement,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from '@floating-ui/react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import useEmblaCarousel from 'embla-carousel-react'
import { Bold, ChevronLeft, ChevronRight, Italic, List, X } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { HexColorPicker } from 'react-colorful'
import { Drawer } from 'vaul'
import { cn } from '@/lib/utils'

export function FloatingPopover({
  trigger,
  label,
  placement = 'bottom-start',
  children,
  className,
}: {
  trigger: (props: { open: boolean }) => ReactNode
  label: string
  placement?: Placement
  children: (props: { close: () => void }) => ReactNode
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement,
    whileElementsMounted: autoUpdate,
    middleware: [offset(8), flip({ fallbackAxisSideDirection: 'end' }), shift({ padding: 12 })],
  })
  const click = useClick(context)
  const dismiss = useDismiss(context)
  const role = useRole(context, { role: 'dialog' })
  const { getReferenceProps, getFloatingProps } = useInteractions([click, dismiss, role])

  return (
    <>
      <span ref={refs.setReference} className="inline-flex" {...getReferenceProps()}>
        {trigger({ open })}
      </span>
      {open ? (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false}>
            <div
              ref={refs.setFloating}
              role="dialog"
              style={floatingStyles}
              aria-label={label}
              data-floating-popover=""
              className={cn(
                'z-50 rounded-[var(--radius-card)] border border-line bg-surface p-3 text-sm text-ink shadow-[var(--shadow-floating)] outline-none',
                className,
              )}
              {...getFloatingProps()}
            >
              {children({ close: () => setOpen(false) })}
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      ) : null}
    </>
  )
}

export function ColorSwatchPopover({ value, onChange, label }: { value: string; onChange: (hex: string) => void; label: string }) {
  const normalized = /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : '#4f46e5'
  return (
    <FloatingPopover
      label={label}
      trigger={({ open }) => (
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          data-color-swatch-trigger=""
          className="ui-interactive inline-flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          <span aria-hidden="true" className="size-5 rounded-full border border-line-strong" style={{ backgroundColor: normalized }} />
          <span className="font-mono text-xs uppercase text-ink-muted">{normalized}</span>
        </button>
      )}
    >
      {() => (
        <div className="space-y-2.5" data-color-picker-popover="">
          <HexColorPicker color={normalized} onChange={(next) => onChange(next.toLowerCase())} />
          <input
            type="text"
            aria-label={label}
            value={normalized}
            onChange={(e) => {
              const raw = e.target.value.trim()
              if (/^#[0-9a-fA-F]{6}$/.test(raw)) onChange(raw.toLowerCase())
            }}
            className="min-h-10 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-2.5 font-mono text-xs text-ink"
          />
        </div>
      )}
    </FloatingPopover>
  )
}

export function RichTextMiniEditor({ initialHtml, onChangeHtml, label }: { initialHtml: string; onChangeHtml: (html: string) => void; label: string }) {
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false, autolink: true } })],
    content: initialHtml,
    editorProps: {
      attributes: {
        'aria-label': label,
        class: 'prose prose-sm min-h-24 max-w-none px-3 py-2 text-ink focus:outline-none',
      },
    },
    onUpdate: ({ editor: instance }) => {
      onChangeHtml(instance.getHTML())
    },
  })

  return (
    <div data-tiptap-editor="" className="overflow-hidden rounded-[var(--radius-control)] border border-line bg-surface">
      <div role="toolbar" aria-label={label} className="flex items-center gap-1 border-b border-line bg-canvas px-2 py-1">
        <button
          type="button"
          aria-label="Bold"
          aria-pressed={editor?.isActive('bold') ?? false}
          onClick={() => editor?.chain().focus().toggleBold().run()}
          className="ui-interactive inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:bg-brand-soft aria-pressed:text-brand"
        >
          <Bold aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label="Italic"
          aria-pressed={editor?.isActive('italic') ?? false}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          className="ui-interactive inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:bg-brand-soft aria-pressed:text-brand"
        >
          <Italic aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label="Bullet list"
          aria-pressed={editor?.isActive('bulletList') ?? false}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          className="ui-interactive inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:bg-brand-soft aria-pressed:text-brand"
        >
          <List aria-hidden="true" size={16} />
        </button>
      </div>
      <EditorContent editor={editor} />
    </div>
  )
}

export function HorizontalCardCarousel({
  label,
  prevLabel = 'Previous',
  nextLabel = 'Next',
  items,
}: {
  label: string
  prevLabel?: string
  nextLabel?: string
  items: readonly { id: string; content: ReactNode }[]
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

  return (
    <section aria-label={label} data-embla-carousel="" className="space-y-2">
      <div className="flex items-center justify-end gap-1.5">
        <button
          type="button"
          aria-label={prevLabel}
          disabled={!canPrev}
          onClick={() => emblaApi?.scrollPrev()}
          className="ui-interactive inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-ink hover:bg-surface-hover disabled:opacity-40"
        >
          <ChevronLeft aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label={nextLabel}
          disabled={!canNext}
          onClick={() => emblaApi?.scrollNext()}
          className="ui-interactive inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-ink hover:bg-surface-hover disabled:opacity-40"
        >
          <ChevronRight aria-hidden="true" size={16} />
        </button>
      </div>
      <div ref={emblaRef} className="overflow-hidden">
        <div className="flex gap-3">
          {items.map((item) => (
            <div key={item.id} className="min-w-0 shrink-0 basis-64">
              {item.content}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

export function ResponsiveBottomSheet({
  open,
  onOpenChange,
  title,
  closeLabel,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  closeLabel: string
  children: ReactNode
}) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-50 bg-scrim" />
        <Drawer.Content
          data-vaul-editor-sheet=""
          aria-describedby={undefined}
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[78dvh] flex-col rounded-t-[var(--radius-card)] border-t border-line bg-surface text-ink shadow-[var(--shadow-floating)] outline-none"
        >
          <div aria-hidden="true" className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong" />
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <Drawer.Title className="text-base font-semibold text-ink">{title}</Drawer.Title>
            <button
              type="button"
              aria-label={closeLabel}
              onClick={() => onOpenChange(false)}
              className="ui-interactive inline-flex size-11 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X aria-hidden="true" size={18} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  )
}
