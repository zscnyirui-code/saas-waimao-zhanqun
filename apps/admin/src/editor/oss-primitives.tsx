'use client'

// Wave 1 PR-03 — Proven MIT/ISC OSS UI primitives wired into the Apple HIG editor shell:
// - FloatingPopover: @floating-ui/react collision-aware floating popover (offset + flip + shift + click/dismiss/focus)
// - ColorSwatchPopover: react-colorful HexColorPicker inside FloatingPopover with accessible hex input
// - RichTextMiniEditor: @tiptap/react + @tiptap/starter-kit structured SiteSpec RichTextDoc WYSIWYG editor
// - HorizontalCardCarousel: embla-carousel-react touch/trackpad horizontal card strip
// - ResponsiveBottomSheet: vaul bottom-sheet drawer for 768px–1023px tablet & compact-window editor tools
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
import type { RichTextDoc } from '@platform/sitespec'
import { EditorContent, type JSONContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import useEmblaCarousel from 'embla-carousel-react'
import { Bold, ChevronLeft, ChevronRight, Heading3, Italic, List, X } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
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
              data-editor-portal=""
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
  const normalized = /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : '#4f46e5'
  return (
    <FloatingPopover
      label={label}
      trigger={({ open }) => (
        <button
          type="button"
          disabled={disabled}
          aria-label={label}
          aria-expanded={open}
          data-color-swatch-trigger=""
          className="ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-40"
        >
          <span aria-hidden="true" className="size-5 shrink-0 rounded-full border border-line-strong" style={{ backgroundColor: normalized }} />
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

type SiteInline = { text: string; bold?: boolean; italic?: boolean }

function inlinesToTipTap(nodes: readonly unknown[]): JSONContent[] {
  const out: JSONContent[] = []
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object' || !('text' in raw)) continue
    const node = raw as { text?: unknown; bold?: unknown; italic?: unknown }
    const text = typeof node.text === 'string' ? node.text : ''
    if (!text) continue
    const marks: { type: string }[] = []
    if (node.bold === true) marks.push({ type: 'bold' })
    if (node.italic === true) marks.push({ type: 'italic' })
    out.push(marks.length > 0 ? { type: 'text', text, marks } : { type: 'text', text })
  }
  return out.length > 0 ? out : [{ type: 'text', text: ' ' }]
}

export function richTextDocToTipTap(doc: RichTextDoc): JSONContent {
  const content: JSONContent[] = []
  for (const blk of doc.blocks) {
    if (blk.type === 'p') {
      content.push({ type: 'paragraph', content: inlinesToTipTap(blk.children) })
    } else if (blk.type === 'h') {
      content.push({ type: 'heading', attrs: { level: blk.level }, content: inlinesToTipTap(blk.children) })
    } else if (blk.type === 'quote') {
      content.push({ type: 'blockquote', content: [{ type: 'paragraph', content: inlinesToTipTap(blk.children) }] })
    } else if (blk.type === 'ul' || blk.type === 'ol') {
      content.push({
        type: blk.type === 'ul' ? 'bulletList' : 'orderedList',
        content: blk.items.map((item) => ({
          type: 'listItem',
          content: [{ type: 'paragraph', content: inlinesToTipTap(item) }],
        })),
      })
    }
  }
  return {
    type: 'doc',
    content: content.length > 0 ? content : [{ type: 'paragraph', content: [{ type: 'text', text: ' ' }] }],
  }
}

function tipTapNodesToInlines(nodes: readonly JSONContent[] | undefined): SiteInline[] {
  const out: SiteInline[] = []
  for (const node of nodes ?? []) {
    if (node.type === 'text' && typeof node.text === 'string') {
      const cleaned = node.text.slice(0, 4000)
      if (!cleaned) continue
      const marks = node.marks ?? []
      const bold = marks.some((m) => m.type === 'bold')
      const italic = marks.some((m) => m.type === 'italic')
      out.push({
        text: cleaned,
        ...(bold ? { bold: true } : {}),
        ...(italic ? { italic: true } : {}),
      })
    } else if (node.content) {
      out.push(...tipTapNodesToInlines(node.content))
    }
  }
  return out.length > 0 ? out : [{ text: ' ' }]
}

export function tipTapToRichTextDoc(root: JSONContent): RichTextDoc {
  const blocks: RichTextDoc['blocks'] = []
  for (const node of root.content ?? []) {
    if (node.type === 'paragraph') {
      blocks.push({ type: 'p', children: tipTapNodesToInlines(node.content) })
    } else if (node.type === 'heading') {
      const rawLevel = Number(node.attrs?.level ?? 3)
      const level: 2 | 3 | 4 = rawLevel === 2 ? 2 : rawLevel === 4 ? 4 : 3
      blocks.push({ type: 'h', level, children: tipTapNodesToInlines(node.content) })
    } else if (node.type === 'blockquote') {
      blocks.push({ type: 'quote', children: tipTapNodesToInlines(node.content) })
    } else if (node.type === 'bulletList' || node.type === 'orderedList') {
      const items = (node.content ?? []).map((li) => tipTapNodesToInlines(li.content)).slice(0, 100)
      if (items.length > 0) {
        blocks.push({ type: node.type === 'bulletList' ? 'ul' : 'ol', items })
      }
    }
  }
  return {
    blocks: blocks.length > 0 ? blocks.slice(0, 400) : [{ type: 'p', children: [{ text: ' ' }] }],
  }
}

export function RichTextMiniEditor({
  doc,
  onChangeDoc,
  initialHtml,
  onChangeHtml,
  label,
  zh = false,
}: {
  doc?: RichTextDoc
  onChangeDoc?: (next: RichTextDoc) => void
  initialHtml?: string
  onChangeHtml?: (html: string) => void
  label: string
  zh?: boolean
}) {
  const onDocRef = useRef(onChangeDoc)
  onDocRef.current = onChangeDoc
  const onHtmlRef = useRef(onChangeHtml)
  onHtmlRef.current = onChangeHtml

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [StarterKit.configure({ heading: { levels: [2, 3, 4] }, link: { openOnClick: false, autolink: true } })],
    content: doc ? richTextDocToTipTap(doc) : (initialHtml ?? '<p></p>'),
    editorProps: {
      attributes: {
        'aria-label': label,
        class: 'min-h-24 max-w-none px-3 py-2 text-sm leading-relaxed text-ink focus:outline-none',
      },
    },
    onUpdate: ({ editor: instance }) => {
      onHtmlRef.current?.(instance.getHTML())
      onDocRef.current?.(tipTapToRichTextDoc(instance.getJSON()))
    },
  })

  return (
    <div data-tiptap-editor="" className="overflow-hidden rounded-[var(--radius-control)] border border-line bg-surface">
      <div role="toolbar" aria-label={label} className="flex items-center gap-1 border-b border-line bg-canvas px-2 py-1">
        <button
          type="button"
          aria-label={zh ? '加粗' : 'Bold'}
          aria-pressed={editor?.isActive('bold') ?? false}
          onClick={() => editor?.chain().focus().toggleBold().run()}
          className="ui-interactive inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:bg-brand-soft aria-pressed:text-brand"
        >
          <Bold aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label={zh ? '斜体' : 'Italic'}
          aria-pressed={editor?.isActive('italic') ?? false}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          className="ui-interactive inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:bg-brand-soft aria-pressed:text-brand"
        >
          <Italic aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label={zh ? '小标题' : 'Heading'}
          aria-pressed={editor?.isActive('heading', { level: 3 }) ?? false}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
          className="ui-interactive inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink aria-pressed:bg-brand-soft aria-pressed:text-brand"
        >
          <Heading3 aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label={zh ? '列表' : 'Bullet list'}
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

  return (
    <section aria-label={label} data-embla-carousel="" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink-muted">{label}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={prevLabel}
            disabled={!canPrev}
            onClick={() => emblaApi?.scrollPrev()}
            className="ui-interactive inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-ink hover:bg-surface-hover disabled:opacity-40"
          >
            <ChevronLeft aria-hidden="true" size={15} />
          </button>
          <button
            type="button"
            aria-label={nextLabel}
            disabled={!canNext}
            onClick={() => emblaApi?.scrollNext()}
            className="ui-interactive inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-ink hover:bg-surface-hover disabled:opacity-40"
          >
            <ChevronRight aria-hidden="true" size={15} />
          </button>
        </div>
      </div>
      <div ref={emblaRef} className="overflow-hidden">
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
        <Drawer.Overlay data-editor-portal="" className="fixed inset-0 z-50 bg-scrim" />
        <Drawer.Content
          data-vaul-editor-sheet=""
          data-editor-portal=""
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
