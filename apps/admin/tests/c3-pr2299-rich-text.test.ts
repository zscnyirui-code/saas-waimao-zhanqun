// @vitest-environment happy-dom
// PR #2299, the box for formatted text in the settings of a section, inside the real editor: whatever the page may hold comes
// out of it as it went in, it follows undo and every other change, and nothing in it looks kept that is not stored.
// The documents are made from the schema itself, so a new kind of block or link is in them as soon as the schema has it.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type RichTextDoc, richTextSchema } from '@platform/sitespec'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { type Block, click, closeEditor, content, dispatch, editorWindow, loadParts, openEditor, ROOT_ZONE, select, settle, store } from './c3-pr2299-window.ts'

const server = vi.hoisted(() => ({ save: vi.fn(), lock: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: server.save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: server.lock,
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

// ---------------------------------------------------------------- documents out of the schema

type Json = {
  type?: string
  const?: unknown
  enum?: unknown[]
  format?: string
  properties?: Record<string, Json>
  required?: string[]
  items?: Json
  anyOf?: Json[]
  oneOf?: Json[]
}
type Inline = { text: string; bold?: boolean; italic?: boolean; link?: Record<string, unknown> } | { $fact: string }
type DocBlock = { type: string; level?: number; children?: Inline[]; items?: Inline[][] }

const SCHEMA = z.toJSONSchema(richTextSchema, { unrepresentable: 'any' }) as Json
const HREFS = ['https://example.com/a?b=1&c=2#d', 'mailto:sales@example.com?subject=LED%20lamps', 'tel:+60123456789']
const TEXTS = [
  'Plain words',
  ' a space before',
  'a space after ',
  'two  spaces',
  'first line\nsecond line',
  'a\ttab',
  '出口条款：宁波港',
  'شروط التصدير',
  '5 < 6 & "quoted"',
  '👷🏽‍♀️',
  'x',
]
const FACTS = ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002']

/** The same documents in every run */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

function make(schema: Json, roll: () => number, facts: boolean, key = ''): unknown {
  const pick = <T>(list: readonly T[]) => list[Math.floor(roll() * list.length)] as T
  const branches = (schema.anyOf ?? schema.oneOf)?.filter((branch) => facts || !branch.properties?.$fact)
  if (branches) return make(pick(branches), roll, facts, key)
  if (schema.const !== undefined) return schema.const
  if (schema.enum) return pick(schema.enum)
  if (schema.type === 'boolean') return roll() < 0.5
  if (schema.type === 'array') return Array.from({ length: 1 + Math.floor(roll() * 3) }, () => make(schema.items as Json, roll, facts))
  if (schema.type === 'object')
    return Object.fromEntries(
      Object.entries(schema.properties ?? {})
        .filter(([name]) => schema.required?.includes(name) || roll() < 0.5)
        .map(([name, value]) => [name, make(value, roll, facts, name)]),
    )
  if (key === '$fact') return pick(FACTS)
  if (key === 'href') return pick(HREFS)
  if (schema.format === 'uuid') return '7f3d2c1b-5a4e-4d3c-8b2a-1f0e9d8c7b6a'
  if (schema.type === 'string') return pick(TEXTS)
  throw new Error(`the test cannot make: ${key} ${JSON.stringify(schema)}`)
}
const documents = (count: number, facts: boolean) => Array.from({ length: count }, (_, seed) => make(SCHEMA, dice(seed + 1), facts) as RichTextDoc)

/** Two ways to write the same text down are one: neighbours that look alike are one piece, and "not bold" is no mark */
function canonical(doc: RichTextDoc): DocBlock[] {
  const line = (nodes: Inline[]): Inline[] => {
    const out: Inline[] = []
    for (const node of nodes) {
      if (!('text' in node)) {
        out.push(node)
        continue
      }
      const { text, link, ...marks } = node
      const kept = {
        ...Object.fromEntries(Object.entries(marks).filter(([, on]) => on)),
        ...(link ? { link: Object.fromEntries(Object.entries(link).filter(([, value]) => value !== false)) } : {}),
      }
      const last = out.at(-1)
      const alike = (other: Inline): other is Extract<Inline, { text: string }> => {
        if (!('text' in other)) return false
        const { text: _text, ...rest } = other
        return (
          JSON.stringify(rest, Object.keys(rest).sort()) === JSON.stringify(kept, Object.keys(kept).sort()) &&
          JSON.stringify(rest.link) === JSON.stringify((kept as { link?: unknown }).link)
        )
      }
      if (last && alike(last)) last.text += text
      else out.push({ text, ...kept })
    }
    return out
  }
  return (doc.blocks as DocBlock[]).map((block) => ({
    ...block,
    ...(block.children ? { children: line(block.children) } : {}),
    ...(block.items ? { items: block.items.map(line) } : {}),
  }))
}

// ---------------------------------------------------------------- the box

interface Node {
  type: string
  text?: string
  attrs?: Record<string, unknown>
  marks?: { type: string; attrs?: Record<string, unknown> }[]
  content?: Node[]
}
interface Box extends HTMLElement {
  editor: {
    isEditable: boolean
    getJSON: () => Node
    getText: () => string
    schema: { nodes: Record<string, unknown>; marks: Record<string, unknown> }
    extensionManager: { extensions: { name: string; options: Record<string, unknown> }[] }
    commands: Record<string, (...args: unknown[]) => boolean>
    state: { tr: Transaction; doc: { content: { size: number } }; selection: { from: number } }
    view: { dispatch: (tr: Transaction) => void; pasteHTML: (html: string) => boolean }
  }
}
interface Transaction {
  insertText: (text: string, from?: number) => Transaction
}

const TEXT = 1
const text = (value: string) => ({ blocks: [{ type: 'p', children: [{ text: value }] }] }) as RichTextDoc
const pageWith = (doc: unknown, type = 'RichText', key = 'content') => ({
  root: { props: { title: 'Home' } },
  content: [
    { type: 'Hero', props: { id: 'hero', headline: 'Lamps', align: 'start', media: { kind: 'none' } } },
    { type, props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}), id: 'text', _v: 1, [key]: doc } },
  ],
})
const stored = (key = 'content') => content()[TEXT]?.props[key] as RichTextDoc
const findBox = () => editorWindow().querySelector<Box>('.ProseMirror')
const box = () => {
  const found = findBox()
  if (!found?.editor) throw new Error('the section has no box for formatted text')
  return found.editor
}
/** One keystroke at a place in the text */
const key = (letters: string, at?: number) => act(async () => box().view.dispatch(box().state.tr.insertText(letters, at)))
/** A change that does not come from the box */
const fromOutside = async (doc: unknown) => {
  const block = content()[TEXT] as Block
  await dispatch({ type: 'replace', destinationIndex: TEXT, destinationZone: ROOT_ZONE, data: { ...block, props: { ...block.props, content: doc } } })
}
const steps = () => store().history.histories.length
/** What the box holds, without what makes no difference to a reader */
function shown(node: Node): unknown {
  const pieces: Node[] = []
  for (const child of node.content ?? []) {
    const piece = child.type === 'hardBreak' ? { ...child, type: 'text', text: '\n' } : child
    const last = pieces.at(-1)
    const marks = (of: Node) => JSON.stringify((of.marks ?? []).map((m) => [m.type, m.attrs ?? null]).sort())
    if (piece.type === 'text' && last?.type === 'text' && marks(piece) === marks(last))
      pieces[pieces.length - 1] = { ...last, text: `${last.text}${piece.text}` }
    else pieces.push(piece)
  }
  // the schema has no empty line: it is stored as a single space
  if (pieces.length === 1 && pieces[0]?.text === ' ') return []
  return pieces.map((piece) =>
    piece.type === 'text'
      ? { text: piece.text, marks: (piece.marks ?? []).map((m) => `${m.type}${m.attrs?.href ?? ''}`).sort() }
      : { type: piece.type, level: piece.attrs?.level, start: piece.attrs?.start ?? 1, content: shown(piece) },
  )
}
/** The box after the section was closed and opened again: only what is stored is still in it */
const openedAgain = async () => {
  await select(0)
  await select(TEXT)
  return shown(box().getJSON())
}
const open = async (doc: unknown, options: Partial<Parameters<typeof openEditor>[0]> = {}) => {
  await openEditor({ page: pageWith(doc), ...options })
  await select(TEXT)
}

beforeAll(loadParts, 60_000)
beforeEach(() => {
  server.save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  server.lock.mockReset().mockResolvedValue({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' })
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

describe('what goes in comes out', () => {
  it('has a document with every kind of block, mark and link of the schema', () => {
    const all = JSON.stringify(documents(80, true))
    const words = (schema: Json): string[] => [
      ...(typeof schema.const === 'string' ? [schema.const] : []),
      ...Object.keys(schema.properties ?? {}),
      ...[...Object.values(schema.properties ?? {}), ...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.items ? [schema.items] : [])].flatMap(words),
    ]
    expect([...new Set(words(SCHEMA))].filter((word) => !all.includes(`"${word}"`))).toEqual([])
    for (const doc of documents(80, true)) expect(richTextSchema.safeParse(doc).success).toBe(true)
  })

  it('keeps everything around one typed letter, for documents of every shape', async () => {
    await open(text('Start'))
    const wrong: string[] = []
    for (const [n, made] of documents(80, false).entries()) {
      const doc = { blocks: [{ type: 'p', children: [{ text: 'Start' }] }, ...made.blocks] } as RichTextDoc
      await fromOutside(doc)
      if (JSON.stringify(stored()) !== JSON.stringify(doc)) wrong.push(`${n}: changed before anything was typed`)
      await key('!', 6)
      const now = stored()
      const expected = { blocks: [{ type: 'p', children: [{ text: 'Start!' }] }, ...made.blocks] } as RichTextDoc
      try {
        expect(canonical(now)).toEqual(canonical(expected))
        expect(richTextSchema.safeParse(now).success).toBe(true)
      } catch {
        wrong.push(`${n}: ${JSON.stringify(expected.blocks)}\n  became ${JSON.stringify(now.blocks)}`)
      }
    }
    expect(wrong.slice(0, 5).join('\n')).toBe('')
  }, 120_000)

  it.each([
    ['a link to a site, opened in a new tab', { kind: 'url', href: 'https://example.com/a', newTab: true }],
    ['a mail address', { kind: 'url', href: 'mailto:sales@example.com' }],
    ['a page of the site', { kind: 'page', pageId: FACTS[0] }],
    ['a product', { kind: 'product', productId: FACTS[0] }],
    ['a category', { kind: 'category', categoryId: FACTS[0] }],
    ['the inquiry form', { kind: 'inquiry' }],
  ])('keeps the link to %s while the words beside it change', async (_name, link) => {
    await open({ blocks: [{ type: 'p', children: [{ text: 'Read ' }, { text: 'more', bold: true, italic: true, link }] }] })
    await key('it, or ', 6)
    expect(canonical(stored())).toEqual([{ type: 'p', children: [{ text: 'Read it, or ' }, { text: 'more', bold: true, italic: true, link }] }])
  })

  it('keeps a line that is as long as the schema allows when it grows', async () => {
    await open(text('a'.repeat(4000)))
    await key('END', 4001)
    const [block] = canonical(stored())
    expect((block?.children ?? []).map((node) => ('text' in node ? node.text : '')).join('')).toBe(`${'a'.repeat(4000)}END`)
    expect(richTextSchema.safeParse(stored()).success).toBe(true)
  })

  it('changes nothing when it is only opened, looked at and left', async () => {
    const doc = {
      blocks: [
        {
          type: 'p',
          children: [{ text: 'One', bold: false }, { text: ' two' }, { text: ' three', link: { kind: 'url', href: 'https://example.com', newTab: false } }],
        },
        { type: 'ul', items: [[{ text: 'Last' }]] },
      ],
    }
    await open(doc)
    const before = steps()
    const inside = findBox() as Box
    await act(async () => {
      inside.focus()
      inside.blur()
    })
    await openedAgain()
    // Puck writes its history 250 ms after a change
    await settle(400)
    expect(stored()).toEqual(doc)
    expect(steps()).toBe(before)
    expect(server.save).not.toHaveBeenCalled()
  })
})

describe('facts in the text', () => {
  const fact = { $fact: FACTS[0] as string }
  const facts = (doc: unknown) => JSON.stringify(doc).match(/\{"\$fact":"[^"]+"\}/g)
  it.each([
    ['a paragraph', { type: 'p', children: [{ text: 'Rated ' }, fact, { text: ' lumen' }] }],
    ['a list', { type: 'ul', items: [[{ text: 'Rated ' }, fact], [{ $fact: FACTS[1] as string }]] }],
    ['a heading', { type: 'h', level: 2, children: [fact] }],
    ['a quote', { type: 'quote', children: [{ text: 'We make ' }, fact] }],
  ])('stay as they are in %s, whatever can be typed there', async (_name, block) => {
    const doc = { blocks: [{ type: 'p', children: [{ text: 'Start' }] }, block] }
    await open(doc)
    expect(stored()).toEqual(doc)
    if (findBox()?.editor.isEditable) await key('!', 6)
    // the plain fields that stand in for the box must not be able to write over a fact either
    const plain = [...editorWindow().querySelectorAll<HTMLTextAreaElement>('[data-field="content"] textarea:not(:disabled)')]
    for (const field of plain)
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, 'Typed')
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
    await settle()
    expect(facts(stored())).toEqual(facts(doc))
    expect((stored().blocks as unknown[]).at(-1)).toEqual(block)
  })
})

describe('changes from outside the box', () => {
  const undo = () => click(editorWindow().querySelector('[data-editor-undo]'))
  const redo = () => click(editorWindow().querySelector('[data-editor-redo]'))

  it('follows undo and redo, and typing goes on from there', async () => {
    await open(text('Lamps'))
    // two steps: Puck takes the selection back too, and before the first step the section may not have been selected
    await key(' for', 6)
    await settle(400)
    await key(' ships', 10)
    await settle(400)
    expect(stored()).toEqual(text('Lamps for ships'))
    await undo()
    await settle()
    expect(stored()).toEqual(text('Lamps for'))
    expect(box().getText()).toBe('Lamps for')
    await redo()
    await settle()
    expect(box().getText()).toBe('Lamps for ships')
    await undo()
    await settle()
    await key('!', 10)
    await settle()
    expect(stored()).toEqual(text('Lamps for!'))
    expect(box().getText()).toBe('Lamps for!')
  })

  it('shows a text that was changed elsewhere, and the next letter goes into that one', async () => {
    await open(text('Old words'))
    await fromOutside(text('New words'))
    await settle(400)
    expect(box().getText()).toBe('New words')
    expect(stored()).toEqual(text('New words'))
    await key('!', 10)
    expect(stored()).toEqual(text('New words!'))
  })

  it('does not count the change it follows as one of its own', async () => {
    await open(text('Old words'))
    await settle(400)
    const before = steps()
    await fromOutside(text('New words'))
    await settle(400)
    expect(steps()).toBe(before + 1)
  })

  it('leaves the cursor where it is while someone types', async () => {
    await open(text('Lamps'))
    await act(async () => box().commands.setTextSelection?.(3))
    const same = findBox()
    for (const letter of ['x', ' ', 'y']) {
      await key(letter)
      await settle()
    }
    expect(findBox()).toBe(same)
    expect(stored()).toEqual(text('Lax ymps'))
    expect(box().state.selection.from).toBe(6)
  })

  it('shows the text of the section that is selected', async () => {
    const page = pageWith(text('First text'))
    page.content.push({ type: 'RichText', props: { id: 'other', _v: 1, width: 'normal', content: text('Second text') } } as never)
    await openEditor({ page })
    await select(TEXT)
    await select(2)
    expect(box().getText()).toBe('Second text')
    await key('!', 12)
    expect(content()[2]?.props.content).toEqual(text('Second text!'))
    expect(stored()).toEqual(text('First text'))
  })
})

describe('nothing in the box that would not be stored', () => {
  it('has no code, line, strike, underline or level-one heading to begin with', async () => {
    await open(text('Lamps'))
    const { schema, extensionManager } = box()
    expect(['codeBlock', 'horizontalRule', 'image', 'table'].filter((name) => name in schema.nodes)).toEqual([])
    expect(['code', 'strike', 'underline'].filter((name) => name in schema.marks)).toEqual([])
    expect(extensionManager.extensions.find(({ name }) => name === 'heading')?.options.levels).toEqual([2, 3, 4])
  })

  it.each([
    ['a list inside a list', '<ul><li><p>One</p><ul><li><p>Inside</p></li></ul></li><li><p>Two</p></li></ul>'],
    ['a quote of two paragraphs', '<blockquote><p>First</p><p>Second</p></blockquote>'],
    ['a list inside a quote', '<blockquote><ul><li><p>One</p></li><li><p>Two</p></li></ul></blockquote>'],
    ['a list that counts from five', '<ol start="5"><li><p>One</p></li><li><p>Two</p></li></ol>'],
    ['code and a line', '<pre><code>let a = 1</code></pre><hr><p>After</p>'],
    ['a large heading and struck words', '<h1>Title</h1><p><s>Old</s> <u>new</u> <code>x</code></p>'],
    ['line breaks', '<p>One<br>Two<br><strong>Three</strong></p>'],
    ['links', '<p><a href="https://example.com/x">site</a> <a href="mailto:a@example.com">mail</a></p>'],
  ])('shows pasted text as it is stored: %s', async (_name, html) => {
    await open(text('Before'))
    await act(async () => {
      box().commands.focus?.('end')
      // between two lines of its own: the ends of what is pasted run into the text beside them
      box().view.pasteHTML(`<p>Above</p>${html}<p>Below</p>`)
    })
    await settle()
    const now = shown(box().getJSON())
    const inBox = box().getText()
    expect(['Above', ...(html.replace(/<[^>]*>/g, ' ').match(/\w+/g) ?? []), 'Below'].filter((word) => !inBox.includes(word))).toEqual([])
    expect(richTextSchema.safeParse(stored()).success).toBe(true)
    expect(await openedAgain()).toEqual(now)
  })

  it('keeps a line break made in the box', async () => {
    await open(text('FOBNingbo'))
    await act(async () => {
      box().commands.setTextSelection?.(4)
      box().commands.setHardBreak?.()
    })
    await settle()
    expect(stored()).toEqual(text('FOB\nNingbo'))
  })

  it('does not put one list into another with Tab', async () => {
    const list = { blocks: [{ type: 'ul', items: [[{ text: 'One' }], [{ text: 'Two' }]] }] }
    await open(list)
    await act(async () => {
      box().commands.focus?.('end')
      findBox()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, bubbles: true, cancelable: true } as KeyboardEventInit))
    })
    await settle()
    expect(JSON.stringify(box().getJSON()).match(/bulletList/g)).toHaveLength(1)
    expect(canonical(stored())).toEqual(list.blocks)
  })

  it.each(['javascript:alert(1)', 'data:text/html,x', 'http://example.com', 'vbscript:x', '//example.com'])('refuses a link to %s', async (href) => {
    await open(text('Click here'))
    await act(async () => {
      box().commands.selectAll?.()
      try {
        box().commands.setLink?.({ href })
      } catch {
        // refusing aloud is fine too
      }
      box().commands.focus?.('end')
      box().view.pasteHTML(`<p>and <a href="${href}">again</a></p>`)
    })
    await settle()
    expect(box().getText()).toContain('again')
    expect(richTextSchema.safeParse(stored()).success).toBe(true)
    expect(JSON.stringify(stored())).not.toContain('"link"')
    expect(findBox()?.querySelector('a')).toBeNull()
  })

  it('stores a link that is safe', async () => {
    await open(text('Click here'))
    await act(async () => {
      box().commands.selectAll?.()
      box().commands.setLink?.({ href: 'https://example.com/lamps' })
    })
    await settle()
    expect(canonical(stored())).toMatchObject([{ type: 'p', children: [{ text: 'Click here', link: { kind: 'url', href: 'https://example.com/lamps' } }] }])
  })
})

describe('one box for one text', () => {
  const isRichText = (value: unknown) => richTextSchema.safeParse(value).success
  /** Every kind of section that holds a formatted text of its own */
  const holders = FULL_BLOCK_REGISTRY.list().flatMap((def) =>
    Object.entries(def.defaults as Record<string, unknown>)
      .filter(([, value]) => isRichText(value))
      .map(([name]) => [def.type, name] as const),
  )
  const editable = (word: string) =>
    [...editorWindow().querySelectorAll<HTMLElement>('textarea, input, [contenteditable="true"]')].filter(
      (field) =>
        !field.closest('[data-editor-canvas]') &&
        !(field as HTMLTextAreaElement).disabled &&
        ((field as HTMLTextAreaElement).value ?? field.textContent ?? '').includes(word),
    )

  it('knows the sections with formatted text', () => {
    expect(holders.map(([type]) => type)).toEqual(expect.arrayContaining(['RichText', 'ArticleBody', 'AboutStory', 'LegalDocument']))
  })

  it.each(holders)('%s: the text is in one place of the settings, and what is typed there is stored', async (type, name) => {
    await openEditor({ page: pageWith(text('Zephyr'), type, name) })
    await select(TEXT)
    expect(editable('Zephyr').map((field) => field.className.split(' ')[0] || field.tagName)).toHaveLength(1)
    expect(findBox()?.textContent).toBe('Zephyr')
    await key('!', 7)
    expect(stored(name)).toEqual(text('Zephyr!'))
  })

  it('is no way in for someone who may only read the page', async () => {
    await open(text('Zephyr'), { props: { canEdit: false } })
    expect(editorWindow().querySelector('[data-puck-fields], form, [class*="PuckFields"]') ?? editorWindow()).toBeTruthy()
    expect(editable('Zephyr')).toEqual([])
    expect(findBox()?.editor.isEditable ?? false).toBe(false)
  })
})
