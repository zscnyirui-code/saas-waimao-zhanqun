'use client'
// What a page that cannot be saved for a text that is too long says, and the way to that text. The page is only searched when
// a save has been refused. Every limit comes from the schemas.
import type { BlockRegistry, PageData } from '@platform/sitespec'
import { createUsePuck, useGetPuck } from '@puckeditor/core'
import { createContext, type ReactElement, useContext, useEffect, useState } from 'react'
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'
import { Button } from '@/components/ui/button'
import { addressWord, buttonWord, partWords, planWords } from './fields.tsx'
import { type PropPath, tooLongTexts, valueAt, withValueAt } from './inline-edit.ts'
import { LimitedField } from './limited-field.tsx'
import { propLabel, rootLimit } from './puck-config.ts'
import { readFactRefusal } from './puck-data.ts'
import { findBlockById, walkAll } from './tree.ts'

type Locale = 'zh-CN' | 'en'

export interface LongText {
  /** null: a setting of the page itself */
  blockId: string | null
  type: string
  path: PropPath
  text: string
  /** the most characters the field takes */
  max: number
}

/** Every text of the page that is longer than its field allows, in page order */
export function findTooLong(data: unknown, registry: BlockRegistry): LongText[] {
  const page = data as PageData
  const out: LongText[] = []
  const root = (page.root as { props?: Record<string, unknown> } | undefined)?.props ?? {}
  for (const key of ['title', 'description'] as const) {
    const text = root[key]
    const max = rootLimit(key) ?? Number.POSITIVE_INFINITY
    if (typeof text === 'string' && text.length > max) out.push({ blockId: null, type: '', path: [key], text, max })
  }
  walkAll(page.content as unknown[], (block) => {
    const def = registry.get(block.type)
    if (!def) return
    const props = Object.fromEntries(Object.entries(block.props).filter(([key]) => key !== 'id' && key !== 'hidden' && !key.startsWith('_')))
    for (const { path, max } of tooLongTexts(def, props)) {
      // a section inside a section is looked at when the walk gets there
      if ((def.slots ?? []).includes(String(path[0]))) continue
      out.push({ blockId: String(block.props.id), type: block.type, path, text: valueAt(props, path) as string, max })
    }
  })
  return out
}

/** What the page holds at that place now */
export function textNow(data: unknown, to: LongText): string {
  const page = data as PageData
  const props = to.blockId === null ? (page.root as { props?: Record<string, unknown> } | undefined)?.props : findBlockById(page, to.blockId)?.props
  const text = valueAt(props, to.path)
  return typeof text === 'string' ? text : ''
}

/** Those whose section, and whose place in it, the page still has */
export function stillThere(data: unknown, long: readonly LongText[]): LongText[] {
  const page = data as PageData
  return long.filter((one) => {
    if (one.blockId === null) return true
    return typeof valueAt(findBlockById(page, one.blockId)?.props, one.path) === 'string'
  })
}

/** A copy of the page with that text written anew */
export function withText<T>(data: T, to: LongText, text: string): T {
  const page = data as { root: { props?: Record<string, unknown> }; content: unknown[] }
  if (to.blockId === null) return { ...page, root: { ...page.root, props: withValueAt(page.root.props ?? {}, to.path, text) } } as T
  const walk = (items: unknown[]): unknown[] =>
    items.map((item) => {
      const block = item as { props?: Record<string, unknown> } | null
      if (!block?.props) return item
      if (block.props.id === to.blockId) return { ...block, props: withValueAt(block.props, to.path, text) }
      return { ...block, props: Object.fromEntries(Object.entries(block.props).map(([key, value]) => [key, Array.isArray(value) ? walk(value) : value])) }
    })
  return { ...page, content: walk(page.content) } as T
}

/** The words of the settings for each step of the way; never a name of the code */
const fieldName = (path: PropPath, locale: Locale): string =>
  path
    .map((key, at) => {
      if (typeof key === 'number') return String(key + 1)
      // “Button label” already says which button
      if (/action$/i.test(String(key)) && path[at + 1] === 'label') return ''
      // a link's address
      if (key === 'href' && /link$/i.test(String(path[at - 1]))) return addressWord(locale)
      // the button of a block or of a plan
      if (key === 'label' && /action$/i.test(String(path[at - 1]))) return buttonWord(locale)
      if (path[at - 2] === 'tiers' && Object.hasOwn(planWords(locale), key)) return planWords(locale)[key]
      if (key === 'alt' || (typeof path[at - 1] === 'number' && Object.hasOwn(partWords(locale), key))) return partWords(locale)[key]
      return propLabel(key, locale)
    })
    .filter(Boolean)
    .join(' ')

const sectionOf = (long: LongText, locale: Locale, sectionName: (type: string) => string): string =>
  long.blockId === null ? (locale === 'en' ? en : zhCN).tooLongPage : sectionName(long.type)

/** What a refusal for a confirmed fact says to the merchant; any other issue stays as it is */
export function factSentence(issue: string, data: unknown, locale: Locale, sectionName: (type: string) => string): string {
  const found = readFactRefusal(issue)
  const type = found && findBlockById(data as PageData, found.blockId)?.type
  if (!found || !type) return issue
  return (locale === 'en' ? en : zhCN).factHeld.replace('{section}', () => sectionName(type)).replace('{field}', () => propLabel(found.field, locale))
}

/** The field of a text by section and name */
export const textLabel = (long: LongText, locale: Locale, sectionName: (type: string) => string): string =>
  `${sectionOf(long, locale, sectionName)}: ${fieldName(long.path, locale)}`

/** One sentence: the first such text by section and field, and how many more there are */
export function tooLongSentence(long: readonly LongText[], locale: Locale, sectionName: (type: string) => string): string {
  const t = locale === 'en' ? en : zhCN
  const [first] = long as [LongText]
  const said = t.tooLongOne.replace('{section}', () => sectionOf(first, locale, sectionName)).replace('{field}', () => fieldName(first.path, locale))
  const more = long.length - 1
  if (more === 0) return said
  return `${said} ${(more === 1 ? t.tooLongMoreOne : t.tooLongMore).replace('{count}', String(more))}`
}

/**
 * The message of a page that cannot be saved. It leads to the text with a button; where there is no field to lead to (the
 * editor for phones), `edit` puts the text into the message itself.
 */
export function SaveProblem({
  words,
  locale,
  onGo,
  edit,
  said = true,
}: {
  /** false: the words only name the field, and are not read out as news */
  said?: boolean
  words: string
  locale: Locale
  onGo?: () => void
  edit?: { to: LongText; value: string; sectionName: (type: string) => string; onChange: (text: string) => void; onHold: (held: boolean) => void }
}): ReactElement {
  return (
    // red on white reads at 4.8:1; on the pink of `danger-soft` it would not reach 4.5:1
    <div data-save-problem="" className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border border-danger bg-surface px-3 py-2">
      <p role={said ? 'alert' : undefined} className="min-w-0 flex-1 text-sm font-medium text-danger">
        {words}
      </p>
      {edit ? (
        <div className="w-full">
          <LimitedField
            key={`${edit.to.blockId} ${edit.to.path.join('.')}`}
            multiline
            figures
            limit={edit.to.max}
            locale={locale}
            value={edit.value}
            onChange={edit.onChange}
            box={{ rows: 4, 'aria-label': textLabel(edit.to, locale, edit.sectionName), onFocus: () => edit.onHold(true), onBlur: () => edit.onHold(false) }}
          />
        </div>
      ) : onGo ? (
        <Button type="button" variant="outline" className="min-h-11 min-w-11" onClick={onGo}>
          {(locale === 'en' ? en : zhCN).tooLongGo}
        </Button>
      ) : null}
    </div>
  )
}

/** One press of the button */
export interface Jump {
  to: LongText
  done?: boolean
}
export const JumpContext = createContext<Jump | null>(null)

const LINE = '[data-dnd-container] > div'
/** The lines of the list that stands in this part, not those of a list inside one of its lines */
const linesOf = (scope: Element): HTMLElement[] =>
  [...scope.querySelectorAll<HTMLElement>(LINE)].filter((line) => {
    const outer = line.parentElement?.closest(LINE)
    return !outer || outer === scope || !scope.contains(outer)
  })

/**
 * Focuses the field of that path, in the settings of its section; a folded entry of a list is opened on the way. `from` had
 * the focus at the press: once the merchant has gone on to something else, nothing is taken from them.
 */
export function focusText(to: LongText, tries = 120, opened = new Set<Element>(), from = document.activeElement): void {
  if (document.activeElement !== from && document.activeElement !== document.body) return
  const form = document.querySelector('form[class*="PuckFields"]')
  const name = String(to.path[0])
  // down the path: an entry of our own lists, a field of it, or a line of Puck's list
  let scope: Element | null | undefined = form?.querySelector(`[data-field="${name}"]`)
  let row: HTMLElement | undefined
  for (const key of to.path.slice(1)) {
    if (typeof key !== 'number') scope = scope?.querySelector(`[data-prop="${key}"]`) ?? scope
    else {
      const own: HTMLElement | null | undefined = scope?.querySelector<HTMLElement>(`[data-entry="${key}"]`)
      const line: HTMLElement | undefined = own || !scope ? undefined : linesOf(scope)[key]
      // a line inside a folded line is not there yet: the outer one stays the one to open
      row = line ?? row
      scope = own ?? line ?? scope
    }
  }
  const boxes = [...((scope ?? form)?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea') ?? [])]
  // a plain field bears the name of its property; one inside a list or a group is told apart by what it holds
  // an input shows no line breaks, and a textarea shows every kind as one
  const plain = (text: string) => text.replace(/[\r\n]+/g, '')
  const holding = boxes.filter((one) => plain(one.value) === plain(to.text))
  const field = holding.find((one) => one.name === name) ?? holding[0]
  if (field) {
    for (let fold = field.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true
    field.focus()
    // a panel that is still on its way in is not visible yet, and a browser then focuses nothing: asked again
    if (document.activeElement === field) {
      field.scrollIntoView?.({ block: 'center' })
      return
    }
  } else if (row && !opened.has(row)) {
    // each folded line on the way is opened once
    opened.add(row)
    ;(row.firstElementChild as HTMLElement | null)?.click()
  }
  if (tries > 0) setTimeout(() => focusText(to, tries - 1, opened, from), 25)
}

/** Stands inside Puck: selects the section of the text and goes to its field */
export function JumpInside(): ReactElement | null {
  const jump = useContext(JumpContext)
  // nothing of Puck is asked for until the button is pressed
  return jump ? <Jumper jump={jump} /> : null
}

function Jumper({ jump }: { jump: Jump }): null {
  const getPuck = useGetPuck()
  const [usePuck] = useState(() => createUsePuck())
  const ready = usePuck((s) => s.appState.data.content !== undefined)
  useEffect(() => {
    if (jump.done || !ready) return
    jump.done = true
    const { dispatch, getSelectorForId } = getPuck()
    const { blockId } = jump.to
    const itemSelector = blockId === null ? null : getSelectorForId(blockId)
    if (itemSelector === undefined) return
    dispatch({ type: 'setUi', ui: { itemSelector, rightSideBarVisible: true }, recordHistory: false })
    focusText(jump.to)
  }, [jump, ready, getPuck])
  return null
}
