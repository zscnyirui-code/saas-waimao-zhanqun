// The box for formatted text as a person uses it, for the tests of review round 1 of PR #2299: keys arrive as key events at
// the element that has the focus, and a paste arrives as a paste event with a clipboard.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { RichTextDoc } from '@platform/sitespec'
import { act } from 'react'
import { content, editorWindow, select, settle } from './c3-pr2299-window.ts'

interface Transaction {
  insertText: (text: string) => Transaction
}
interface Box extends HTMLElement {
  editor: {
    getText: (options?: { blockSeparator: string }) => string
    commands: Record<string, (...args: unknown[]) => boolean>
    state: { tr: Transaction }
    view: { dispatch: (tr: Transaction) => void }
  }
}

/** Longer than the pause after which both histories, the box's and the page's, begin a new step */
export const PAUSE = 700

export const text = (...lines: string[]) => ({ blocks: lines.map((line) => ({ type: 'p', children: [{ text: line }] })) }) as RichTextDoc
export const section = (type: string, id: string, doc: unknown, key = 'content') => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}), id, _v: 1, [key]: doc },
})
export const hero = { type: 'Hero', props: { id: 'hero', headline: 'Lamps', align: 'start', media: { kind: 'none' } } }
export const pageOf = (...blocks: unknown[]) => ({ root: { props: { title: 'Home' } }, content: blocks })

export const element = () => {
  const found = editorWindow().querySelector<Box>('.ProseMirror')
  if (!found?.editor) throw new Error('the section has no box for formatted text')
  return found
}
export const box = () => element().editor
export const boxText = () => box().getText({ blockSeparator: '\n' })
/** The text that is stored, one line per paragraph, heading, quote and item */
export const linesOf = (doc: unknown) =>
  ((doc as { blocks: { children?: { text?: string }[]; items?: { text?: string }[][] }[] }).blocks ?? [])
    .flatMap((block) => block.items ?? [block.children ?? []])
    .flatMap((line) =>
      line
        .map((piece) => piece.text ?? '')
        .join('')
        .split('\n'),
    )
export const stored = (at: number, key = 'content') => content()[at]?.props[key] as RichTextDoc

export const enter = async (place: 'start' | 'end' | 'all' = 'end') => {
  await act(async () => {
    element().focus()
    box().commands.focus?.(place)
  })
  await settle()
}

type Held = { ctrl?: boolean; meta?: boolean; shift?: boolean }
const CODES: Record<string, number> = { Backspace: 8, Delete: 46, Enter: 13, Escape: 27, Control: 17, Meta: 91, Shift: 16 }
/** One key, pressed and let go, with the keys held beside it, at an element; false when something took it */
export async function press(target: Element, key: string, { ctrl = false, meta = false, shift = false }: Held = {}) {
  const held = { ctrlKey: ctrl, metaKey: meta, shiftKey: shift }
  const send = (type: string, name: string, state: object) => {
    const letter = name.length === 1
    const code = letter ? `Key${name.toUpperCase()}` : ['Control', 'Meta', 'Shift'].includes(name) ? `${name}Left` : name
    const event = new KeyboardEvent(type, { key: letter && shift ? name.toUpperCase() : name, code, bubbles: true, cancelable: true, composed: true, ...state })
    // ProseMirror reads it, and happy-dom does not take it from the constructor
    Object.defineProperty(event, 'keyCode', { value: letter ? name.toUpperCase().charCodeAt(0) : CODES[name] })
    return target.dispatchEvent(event)
  }
  const beside = [ctrl && 'Control', meta && 'Meta', shift && 'Shift'].filter(Boolean) as string[]
  let free = true
  await act(async () => {
    for (const name of beside) send('keydown', name, held)
    free = send('keydown', key, held)
  })
  await act(async () => {
    send('keyup', key, held)
    for (const name of beside) send('keyup', name, {})
  })
  return free
}
/** Letters typed one after another, then a pause. happy-dom puts no letters in by itself, so what a browser does is done here. */
export async function type(words: string, pause = PAUSE) {
  for (const letter of words) {
    const free = /[a-z]/i.test(letter) ? await press(element(), letter.toLowerCase(), { shift: letter !== letter.toLowerCase() }) : true
    if (free) await act(async () => box().view.dispatch(box().state.tr.insertText(letter)))
  }
  await settle(pause)
}
/** The same letters in one go, with no pause between them on a machine of any speed: the page keeps them as one step */
export async function typeAtOnce(words: string, pause = PAUSE) {
  await act(async () => {
    for (const letter of words) {
      const key = { key: letter, bubbles: true, cancelable: true, composed: true }
      if (element().dispatchEvent(new KeyboardEvent('keydown', key))) box().view.dispatch(box().state.tr.insertText(letter))
      element().dispatchEvent(new KeyboardEvent('keyup', key))
    }
  })
  await settle(pause)
}
export async function paste(html: string, plain = '') {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  const parts: Record<string, string> = { 'text/html': html, 'text/plain': plain }
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (kind: string) => parts[kind] ?? '', types: Object.keys(parts).filter((kind) => parts[kind]), files: [], items: [] },
  })
  await act(async () => {
    element().dispatchEvent(event)
  })
  await settle()
}
/** Away from the section and back: what the box shows now is what the editor has kept */
export const reopen = async (at: number, by = 0) => {
  await select(by)
  await select(at)
}
