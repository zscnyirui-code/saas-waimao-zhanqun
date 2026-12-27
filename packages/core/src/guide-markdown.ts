// The Markdown that help articles use, parsed into plain data so each app renders its own elements: no HTML is ever
// built from the text. Headings, bold, links, lists, same-site screenshots; one paragraph per line.

export type GuideInline =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'strong'; readonly children: readonly GuideInline[] }
  | { readonly type: 'link'; readonly href: string; readonly children: readonly GuideInline[] }

export type GuideBlock =
  | { readonly type: 'heading'; readonly level: number; readonly children: readonly GuideInline[] }
  | { readonly type: 'paragraph'; readonly children: readonly GuideInline[] }
  | { readonly type: 'list'; readonly ordered: boolean; readonly items: readonly (readonly GuideInline[])[] }
  | { readonly type: 'image'; readonly src: string | null; readonly alt: string }

const IMAGE_LINE_RE = /^!\[([^\]]*)\]\((\/[^)\s]*)\)$/
const HEADING_RE = /^(#{1,6})\s+(.*)$/
const BULLET_RE = /^[-*+]\s+(.*)$/
const NUMBERED_RE = /^\d{1,3}[.)]\s+(.*)$/
const INLINE_RE = /\*\*(.+?)\*\*|(?<!!)\[([^\]]+)\]\(([^)\s]+)\)/

// One leading slash, so no scheme and no //host; no backslashes or dot-dot segments.
function isSameSitePath(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return false
  return !path.split(/[/?#]/).some((segment) => segment.replace(/%2e/gi, '.') === '..')
}

export function parseGuideInline(text: string): GuideInline[] {
  const match = INLINE_RE.exec(text)
  if (!match) return text ? [{ type: 'text', text }] : []
  const [whole, bold, label, href] = match
  const found: GuideInline[] =
    bold !== undefined
      ? [{ type: 'strong', children: parseGuideInline(bold) }]
      : /^https?:\/\//i.test(href as string) || isSameSitePath(href as string)
        ? [{ type: 'link', href: href as string, children: parseGuideInline(label as string) }]
        : parseGuideInline(label as string)
  return [...parseGuideInline(text.slice(0, match.index)), ...found, ...parseGuideInline(text.slice(match.index + whole.length))]
}

export function parseGuideMarkdown(source: string): GuideBlock[] {
  const blocks: GuideBlock[] = []
  for (const line of source.split(/\r?\n/).map((raw) => raw.trim())) {
    if (!line) continue
    const image = IMAGE_LINE_RE.exec(line)
    const heading = HEADING_RE.exec(line)
    const bullet = BULLET_RE.exec(line)
    const item = bullet ?? NUMBERED_RE.exec(line)
    if (image) {
      const src = image[2] as string
      blocks.push({ type: 'image', src: isSameSitePath(src) ? src : null, alt: image[1]?.trim() ?? '' })
    } else if (heading) {
      blocks.push({ type: 'heading', level: heading[1]?.length ?? 1, children: parseGuideInline(heading[2] as string) })
    } else if (item) {
      const ordered = !bullet
      const last = blocks.at(-1)
      const entry = parseGuideInline(item[1] as string)
      if (last?.type === 'list' && last.ordered === ordered) blocks[blocks.length - 1] = { ...last, items: [...last.items, entry] }
      else blocks.push({ type: 'list', ordered, items: [entry] })
    } else {
      blocks.push({ type: 'paragraph', children: parseGuideInline(line) })
    }
  }
  return blocks
}

const inlineText = (nodes: readonly GuideInline[]): string => nodes.map((n) => (n.type === 'text' ? n.text : inlineText(n.children))).join('')

/** The words alone, for excerpts and page descriptions */
export function guidePlainText(source: string): string {
  return parseGuideMarkdown(source)
    .map((b) => (b.type === 'image' ? b.alt : b.type === 'list' ? b.items.map(inlineText).join(' ') : inlineText(b.children)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}
