'use client'
// The box for formatted text in the settings of a section. It holds exactly what the schema can store: everything else
// TipTap knows is switched off, so nothing is shown as kept that is not.
import { isSafeUrl, linkSchema, type RichTextDoc } from '@platform/sitespec'
import { EditorContent, type Mark, type Node, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Bold, Heading3, Italic, List, ListOrdered, TextQuote } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { type RichTextProblem, richTextDocToTipTap, richTextProblem, SITE_HREF, tipTapToRichTextDoc } from './rich-text-tiptap.ts'

/** Where a pasted link says it goes on the site; a note that cannot be read is dropped and the address stays */
function siteOf(element: HTMLElement): unknown {
  if (element.getAttribute('href') !== SITE_HREF) return null
  try {
    const read = linkSchema.safeParse(JSON.parse(element.getAttribute('data-site-link') ?? 'null'))
    return read.success ? read.data : null
  } catch {
    return null
  }
}

const allowedLink = (url: string): boolean => url === SITE_HREF || isSafeUrl(url)

/** The box has no tables: each row of a pasted one becomes a line, with a mark between its cells. */
function tablesAsLines(page: Document): void {
  // inner tables first
  for (const table of [...page.querySelectorAll('table')].reverse()) {
    const lines = [...table.querySelectorAll('caption, tr')].map((row) => {
      const line = page.createElement('p')
      const cells = row.matches('caption') ? [row] : [...row.querySelectorAll(':scope > td, :scope > th')]
      cells.forEach((cell, at) => {
        if (at > 0) line.append(' | ')
        for (const part of cell.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, br')) part.replaceWith(' ', ...part.childNodes, ' ')
        cell.normalize()
        const first = cell.firstChild
        const last = cell.lastChild
        if (first?.nodeType === 3) first.textContent = (first.textContent ?? '').trimStart()
        if (last?.nodeType === 3) last.textContent = (last.textContent ?? '').trimEnd()
        line.append(...cell.childNodes)
      })
      return line
    })
    table.replaceWith(...lines)
  }
}

/** One line per quote and per list item, as the schema has it: so there are no lists in lists, and no start numbers. */
const SchemaKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((part) => {
      if (part.name === 'blockquote') return (part as Node).extend({ content: 'paragraph' })
      // Tab has nothing to put a list into: it moves the focus on, as anywhere else
      if (part.name === 'listItem')
        return (part as Node).extend({
          content: 'paragraph',
          addKeyboardShortcuts() {
            const { Tab: _sink, ...rest } = this.parent?.() ?? {}
            return rest
          },
        })
      if (part.name === 'orderedList') return (part as Node).extend({ addAttributes: () => ({}) })
      if (part.name === 'link')
        return (part as Mark).extend({
          addAttributes() {
            return {
              ...this.parent?.(),
              site: {
                default: null,
                parseHTML: (element: HTMLElement) => siteOf(element),
                renderHTML: (attrs: { site?: unknown }) => (attrs.site ? { 'data-site-link': JSON.stringify(attrs.site) } : {}),
              },
            }
          },
        })
      return part
    })
  },
}).configure({
  heading: { levels: [2, 3, 4] },
  code: false,
  codeBlock: false,
  strike: false,
  underline: false,
  horizontalRule: false,
  trailingNode: false,
  link: {
    openOnClick: false,
    autolink: false,
    linkOnPaste: false,
    isAllowedUri: allowedLink,
    HTMLAttributes: { target: null, rel: 'noopener noreferrer nofollow', class: null },
  },
})

const BUTTON =
  'ui-interactive inline-flex size-11 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40 aria-pressed:bg-brand-soft aria-pressed:text-brand'

/** Puck hears these anywhere on the page: undo would take back a step of the page, Delete would remove the section. */
const PUCK_KEYS = /^(?:Key[A-Z]|Control(?:Left|Right)|Meta(?:Left|Right)|Shift(?:Left|Right)|Delete|Backspace|AltRight)$/

export function RichTextBox({
  blockId,
  field,
  doc,
  onChange,
  editable,
  locale,
}: {
  blockId: string
  field: string
  doc: RichTextDoc
  onChange: (next: RichTextDoc) => void
  editable: boolean
  locale: EditorLocale
}) {
  const copy = locale === 'en' ? en : zhCN
  const refused = useEditorWindow()?.refused
  const [kept] = useState(() => {
    const draft = refused?.get(blockId, field)
    return draft?.base === JSON.stringify(doc) ? draft : undefined
  })
  const [problem, setProblem] = useState<RichTextProblem | null>(kept?.problem ?? null)
  const [linkLeftOut, setLinkLeftOut] = useState(false)
  /** what the paste that is being put in has left out; the next change takes the word about it away */
  const pastedLink = useRef(false)
  const around = useRef<HTMLDivElement>(null)
  const change = useRef(onChange)
  change.current = onChange
  /** the value the box holds: anything else that arrives was changed elsewhere, such as by undo */
  const held = useRef(JSON.stringify(doc))

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    extensions: [SchemaKit],
    content: kept?.content ?? richTextDocToTipTap(doc),
    editable,
    editorProps: {
      transformPastedHTML: (html) => {
        const page = new DOMParser().parseFromString(html, 'text/html')
        pastedLink.current = [...page.querySelectorAll('a[href]')].some((a) => !allowedLink(a.getAttribute('href') ?? ''))
        if (!page.querySelector('table')) return html
        tablesAsLines(page)
        return page.body.innerHTML
      },
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': copy.richText,
        class: 'ew-rich-text min-h-24 max-w-none px-3 py-2 text-sm leading-relaxed text-ink [overflow-wrap:anywhere] focus:outline-2 focus:outline-brand',
      },
    },
    onUpdate: ({ editor: box }) => {
      setLinkLeftOut(pastedLink.current)
      pastedLink.current = false
      const next = tipTapToRichTextDoc(box.getJSON())
      const found = richTextProblem(next)
      setProblem(found)
      if (found) {
        refused?.put({ blockId, field, base: held.current, content: box.getJSON(), problem: found })
        return
      }
      refused?.drop(blockId, field)
      held.current = JSON.stringify(next)
      change.current(next)
    },
  })

  useEffect(() => {
    editor?.setEditable(editable, false)
  }, [editor, editable])

  useEffect(() => {
    const now = JSON.stringify(doc)
    if (!editor || now === held.current) return
    held.current = now
    setProblem(null)
    setLinkLeftOut(false)
    const { from } = editor.state.selection
    editor
      .chain()
      .command(({ tr }) => {
        tr.setMeta('addToHistory', false)
        return true
      })
      .setContent(richTextDocToTipTap(doc), { emitUpdate: false })
      .setTextSelection(Math.min(from, editor.state.doc.content.size))
      .run()
  }, [editor, doc])

  useEffect(() => {
    const box = around.current
    const keep = (event: KeyboardEvent) => {
      if (PUCK_KEYS.test(event.code)) event.stopPropagation()
    }
    box?.addEventListener('keydown', keep)
    return () => box?.removeEventListener('keydown', keep)
  }, [])

  const tools = [
    { label: copy.rtBold, Icon: Bold, on: () => editor?.isActive('bold'), run: () => editor?.chain().focus().toggleBold().run() },
    { label: copy.rtItalic, Icon: Italic, on: () => editor?.isActive('italic'), run: () => editor?.chain().focus().toggleItalic().run() },
    {
      label: copy.rtHeading,
      Icon: Heading3,
      on: () => editor?.isActive('heading', { level: 3 }),
      run: () => editor?.chain().focus().toggleHeading({ level: 3 }).run(),
    },
    { label: copy.rtBullets, Icon: List, on: () => editor?.isActive('bulletList'), run: () => editor?.chain().focus().toggleBulletList().run() },
    { label: copy.rtNumbers, Icon: ListOrdered, on: () => editor?.isActive('orderedList'), run: () => editor?.chain().focus().toggleOrderedList().run() },
    { label: copy.rtQuote, Icon: TextQuote, on: () => editor?.isActive('blockquote'), run: () => editor?.chain().focus().toggleBlockquote().run() },
  ]

  return (
    <div ref={around} data-tiptap-editor="" className="rounded-[var(--radius-control)] border border-line bg-surface">
      <div role="toolbar" aria-label={copy.richText} className="flex flex-wrap items-center gap-1 border-b border-line bg-canvas p-1">
        {tools.map(({ label, Icon, on, run }) => (
          <button key={label} type="button" aria-label={label} title={label} aria-pressed={on() ?? false} disabled={!editable} onClick={run} className={BUTTON}>
            <Icon aria-hidden="true" size={16} />
          </button>
        ))}
      </div>
      <EditorContent editor={editor} />
      {problem ? (
        <p role="alert" className="sticky bottom-0 border-t border-line bg-surface px-3 py-2 text-xs font-medium text-danger">
          {{ html: copy.rtHtml, characters: copy.rtCharacters, tooLong: copy.rtTooLong }[problem]}
        </p>
      ) : null}
      {linkLeftOut ? (
        <p role="status" className="border-t border-line px-3 py-2 text-xs font-medium text-ink">
          {copy.rtLinkLeftOut}
        </p>
      ) : null}
    </div>
  )
}
