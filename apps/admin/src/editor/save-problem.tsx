'use client'
// What a page that cannot be saved for a text that is too long says, and the way to that text. The page is only searched when
// a save has been refused. Every limit comes from the schemas.
import type { BlockRegistry, PageData } from '@platform/sitespec'
import { createUsePuck, useGetPuck } from '@puckeditor/core'
import { createContext, type ReactElement, useContext, useEffect, useState } from 'react'
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'
import { Button } from '@/components/ui/button'
import { type PropPath, tooLongTexts } from './inline-edit.ts'
import { propLabel, rootLimit } from './puck-config.ts'
import { walkAll } from './tree.ts'

type Locale = 'zh-CN' | 'en'

export interface LongText {
  /** null: a setting of the page itself */
  blockId: string | null
  type: string
  path: PropPath
  text: string
}

/** Every text of the page that is longer than its field allows, in page order */
export function findTooLong(data: unknown, registry: BlockRegistry): LongText[] {
  const page = data as PageData
  const out: LongText[] = []
  const root = (page.root as { props?: Record<string, unknown> } | undefined)?.props ?? {}
  for (const key of ['title', 'description'] as const) {
    const text = root[key]
    if (typeof text === 'string' && text.length > (rootLimit(key) ?? Number.POSITIVE_INFINITY)) out.push({ blockId: null, type: '', path: [key], text })
  }
  walkAll(page.content as unknown[], (block) => {
    const def = registry.get(block.type)
    if (!def) return
    const props = Object.fromEntries(Object.entries(block.props).filter(([key]) => key !== 'id' && key !== 'hidden' && !key.startsWith('_')))
    for (const { path } of tooLongTexts(def, props)) {
      // a section inside a section is looked at when the walk gets there
      if ((def.slots ?? []).includes(String(path[0]))) continue
      const text = path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], props) as string
      out.push({ blockId: String(block.props.id), type: block.type, path, text })
    }
  })
  return out
}

/** One sentence: the first such text by section and field, and how many more there are */
export function tooLongSentence(long: readonly LongText[], locale: Locale, sectionName: (type: string) => string): string {
  const t = locale === 'en' ? en : zhCN
  const [first] = long as [LongText]
  const field = first.path.map((key) => (typeof key === 'number' ? String(key + 1) : propLabel(key, locale))).join(' ')
  const said = t.tooLongOne.replace('{section}', () => (first.blockId === null ? t.tooLongPage : sectionName(first.type))).replace('{field}', () => field)
  const more = long.length - 1
  if (more === 0) return said
  return `${said} ${(more === 1 ? t.tooLongMoreOne : t.tooLongMore).replace('{count}', String(more))}`
}

export function SaveProblem({ words, locale, onGo }: { words: string; locale: Locale; onGo: () => void }): ReactElement {
  return (
    <div data-save-problem="" role="alert" className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2">
      <p className="min-w-0 flex-1 text-sm font-medium text-danger">{words}</p>
      <Button type="button" variant="outline" className="min-h-11 min-w-11" onClick={onGo}>
        {(locale === 'en' ? en : zhCN).tooLongGo}
      </Button>
    </div>
  )
}

/** One press of the button */
export interface Jump {
  to: LongText
  done?: boolean
}
export const JumpContext = createContext<Jump | null>(null)

/** Focuses the field that holds the text, once it has been drawn; a folded entry of a list is opened on the way */
export function focusText(to: LongText, tries = 40, opened = false): void {
  const form = document.querySelector('form[class*="PuckFields"]')
  const field = [...(form?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea') ?? [])].find((one) => one.value === to.text)
  if (field) {
    for (let fold = field.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true
    field.focus()
    field.scrollIntoView?.({ block: 'center' })
    return
  }
  const entry = to.path.find((key) => typeof key === 'number')
  const rows = form?.querySelectorAll<HTMLElement>(`[data-field="${String(to.path[0])}"] [data-dnd-container] > div`)
  const row = entry === undefined || opened ? undefined : rows?.[entry]
  ;(row?.firstElementChild as HTMLElement | undefined)?.click()
  if (tries > 0) setTimeout(() => focusText(to, tries - 1, opened || row !== undefined), 25)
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
