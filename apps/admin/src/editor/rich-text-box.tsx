'use client'
// The box for formatted text in the settings of a section. It holds exactly what the schema can store: everything else
// TipTap knows is switched off, so nothing is shown as kept that is not.
import { isSafeUrl, type RichTextDoc } from '@platform/sitespec'
import { EditorContent, type Mark, type Node, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Bold, Heading3, Italic, List, ListOrdered, TextQuote } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'
import type { EditorLocale } from './fields.tsx'
import { type RichTextProblem, richTextDocToTipTap, richTextProblem, SITE_HREF, tipTapToRichTextDoc } from './rich-text-tiptap.ts'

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
                parseHTML: (element: HTMLElement) => JSON.parse(element.getAttribute('data-site-link') ?? 'null') as unknown,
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
    isAllowedUri: (url: string) => url === SITE_HREF || isSafeUrl(url),
    HTMLAttributes: { target: null, rel: 'noopener noreferrer nofollow', class: null },
  },
})

const BUTTON =
  'ui-interactive inline-flex size-11 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40 aria-pressed:bg-brand-soft aria-pressed:text-brand'

export function RichTextBox({
  doc,
  onChange,
  editable,
  locale,
}: {
  doc: RichTextDoc
  onChange: (next: RichTextDoc) => void
  editable: boolean
  locale: EditorLocale
}) {
  const copy = locale === 'en' ? en : zhCN
  const [problem, setProblem] = useState<RichTextProblem | null>(null)
  const change = useRef(onChange)
  change.current = onChange
  /** the value the box holds: anything else that arrives was changed elsewhere, such as by undo */
  const held = useRef(JSON.stringify(doc))

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    extensions: [SchemaKit],
    content: richTextDocToTipTap(doc),
    editable,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': copy.richText,
        class: 'ew-rich-text min-h-24 max-w-none px-3 py-2 text-sm leading-relaxed text-ink [overflow-wrap:anywhere] focus:outline-2 focus:outline-brand',
      },
    },
    onUpdate: ({ editor: box }) => {
      const next = tipTapToRichTextDoc(box.getJSON())
      const found = richTextProblem(next)
      setProblem(found)
      if (found) return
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
    <div data-tiptap-editor="" className="rounded-[var(--radius-control)] border border-line bg-surface">
      <div role="toolbar" aria-label={copy.richText} className="flex flex-wrap items-center gap-1 border-b border-line bg-canvas p-1">
        {tools.map(({ label, Icon, on, run }) => (
          <button key={label} type="button" aria-label={label} title={label} aria-pressed={on() ?? false} disabled={!editable} onClick={run} className={BUTTON}>
            <Icon aria-hidden="true" size={16} />
          </button>
        ))}
      </div>
      <EditorContent editor={editor} />
      {problem ? (
        <p role="alert" className="border-t border-line px-3 py-2 text-xs font-medium text-danger">
          {{ html: copy.rtHtml, characters: copy.rtCharacters, tooLong: copy.rtTooLong }[problem]}
        </p>
      ) : null}
    </div>
  )
}
