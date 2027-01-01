// RichTextDoc (the sitespec schema) <-> the JSON of the TipTap box. Pure: nothing of the editor is loaded here.
// The schema holds one line of inlines per paragraph, heading, quote and list item, so the box is set up to hold no more
// (see rich-text-box.tsx). Facts are not handled: a text with facts stays in the protected view (fields.tsx).
import { isSafeUrl, linkSchema, type RichTextDoc, richTextSchema } from '@platform/sitespec'
import type { JSONContent } from '@tiptap/react'

/** The address a link to a page, product, category or the inquiry form carries inside the box; `site` says where it goes. */
export const SITE_HREF = '#site'
/** The longest piece of text the schema takes; a longer line is written as several pieces */
export const PIECE = 4000

type Link = ReturnType<typeof linkSchema.parse>
type Piece = { text: string; bold?: boolean; italic?: boolean; link?: Link }
type Block = RichTextDoc['blocks'][number]

function marksOf(piece: Piece): NonNullable<JSONContent['marks']> {
  const marks: NonNullable<JSONContent['marks']> = []
  if (piece.bold) marks.push({ type: 'bold' })
  if (piece.italic) marks.push({ type: 'italic' })
  const link = piece.link
  if (link) {
    const url = link.kind === 'url'
    marks.push({ type: 'link', attrs: { href: url ? link.href : SITE_HREF, target: url && link.newTab ? '_blank' : null, site: link } })
  }
  return marks
}

function paragraph(inlines: readonly unknown[], type = 'paragraph', attrs?: Record<string, unknown>): JSONContent {
  const nodes = inlines as readonly Piece[]
  const content: JSONContent[] = []
  // the schema has no empty line: one is stored as a single plain space
  const empty = nodes.length === 1 && nodes[0]?.text === ' ' && marksOf(nodes[0]).length === 0
  for (const piece of empty ? [] : nodes) {
    const marks = marksOf(piece)
    const extra = marks.length > 0 ? { marks } : {}
    piece.text.split('\n').forEach((text, at) => {
      if (at > 0) content.push({ type: 'hardBreak', ...extra })
      if (text) content.push({ type: 'text', text, ...extra })
    })
  }
  return { type, ...(attrs ? { attrs } : {}), content }
}

export function richTextDocToTipTap(doc: RichTextDoc): JSONContent {
  const content = doc.blocks.map((block): JSONContent => {
    if (block.type === 'p') return paragraph(block.children)
    if (block.type === 'h') return paragraph(block.children, 'heading', { level: block.level })
    if (block.type === 'quote') return { type: 'blockquote', content: [paragraph(block.children)] }
    return {
      type: block.type === 'ul' ? 'bulletList' : 'orderedList',
      content: block.items.map((item) => ({ type: 'listItem', content: [paragraph(item)] })),
    }
  })
  return { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] }
}

function linkOf(attrs: Record<string, unknown> | undefined): Link | undefined {
  const href = typeof attrs?.href === 'string' ? attrs.href : ''
  const site = linkSchema.safeParse(attrs?.site)
  if (site.success && (site.data.kind === 'url' ? site.data.href === href : href === SITE_HREF)) return site.data
  if (!isSafeUrl(href)) return undefined
  return { kind: 'url', href, ...(attrs?.target === '_blank' ? { newTab: true } : {}) }
}

/** Cuts a long line into pieces the schema takes, without splitting a character in two */
export function pieces(text: string): string[] {
  const out: string[] = []
  for (let from = 0; from < text.length; ) {
    let to = Math.min(from + PIECE, text.length)
    const last = text.charCodeAt(to - 1)
    if (to < text.length && last >= 0xd800 && last <= 0xdbff) to -= 1
    out.push(text.slice(from, to))
    from = to
  }
  return out
}

function inlines(node: JSONContent): Piece[] {
  const out: Piece[] = []
  let key = ''
  for (const child of node.content ?? []) {
    const text = child.type === 'hardBreak' ? '\n' : (child.text ?? '')
    if (!text) continue
    const names = new Set((child.marks ?? []).map((mark) => mark.type))
    const link = linkOf(child.marks?.find((mark) => mark.type === 'link')?.attrs)
    const marks = { ...(names.has('bold') ? { bold: true } : {}), ...(names.has('italic') ? { italic: true } : {}), ...(link ? { link } : {}) }
    const next = JSON.stringify(marks)
    const last = out.at(-1)
    if (last && next === key) last.text += text
    else out.push({ text, ...marks })
    key = next
  }
  const cut = out.flatMap((piece) => pieces(piece.text).map((text) => ({ ...piece, text })))
  return cut.length > 0 ? cut : [{ text: ' ' }]
}

export function tipTapToRichTextDoc(root: JSONContent): RichTextDoc {
  const blocks = (root.content ?? []).flatMap((node): Block[] => {
    if (node.type === 'paragraph') return [{ type: 'p', children: inlines(node) }]
    if (node.type === 'heading') return [{ type: 'h', level: node.attrs?.level as 2 | 3 | 4, children: inlines(node) }]
    if (node.type === 'blockquote') return (node.content ?? []).map((line) => ({ type: 'quote', children: inlines(line) }))
    const items = (node.content ?? []).flatMap((item) => (item.content ?? []).map(inlines))
    return items.length > 0 ? [{ type: node.type === 'orderedList' ? 'ol' : 'ul', items }] : []
  })
  return { blocks }
}

export type RichTextProblem = 'html' | 'characters' | 'tooLong'

/** Why the schema would refuse this text, or null. Nothing is cut to make it fit: the box says so instead. */
export function richTextProblem(doc: RichTextDoc): RichTextProblem | null {
  const parsed = richTextSchema.safeParse(doc)
  if (parsed.success) return null
  const said = JSON.stringify(parsed.error.issues)
  return said.includes('HTML is not allowed') ? 'html' : said.includes('control characters') ? 'characters' : 'tooLong'
}
