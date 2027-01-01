// Moving a section of the canvas with the keyboard. Puck gives its canvas a pointer sensor only, so this is the other way:
// Space picks the focused section up, the arrows move it one place among its neighbours, Space or Enter drops it, Escape
// puts it back. While it is in the air only the canvas is rearranged and the page is not touched, so there is nothing to
// save or undo until the drop, which is the one `reorder` that the toolbar's Up and Down also use.
import type { useGetPuck } from '@puckeditor/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditorLocale } from './fields.tsx'

const COPY = {
  en: {
    picked: (at: string) => `Picked up. ${at} Arrow keys move it, Space or Enter drops it, Escape puts it back.`,
    at: (n: number, of: number) => `Position ${n} of ${of}.`,
    dropped: (at: string) => `Dropped. ${at}`,
    cancelled: (at: string) => `Cancelled. ${at}`,
  },
  'zh-CN': {
    picked: (at: string) => `已拿起。${at}方向键移动，空格或回车放下，Esc 放回原处。`,
    at: (n: number, of: number) => `第 ${n} 个，共 ${of} 个。`,
    dropped: (at: string) => `已放下。${at}`,
    cancelled: (at: string) => `已取消。${at}`,
  },
} as const

const STEPS: Record<string, -1 | 1> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }
const SECTION = '[data-puck-component]'

interface Held {
  readonly id: string
  readonly section: HTMLElement
  /** the section and its neighbours in the order the page stores */
  readonly stored: readonly HTMLElement[]
  readonly from: number
  to: number
  readonly release: () => void
}

/** Puts the canvas back in the stored order. The focused section itself is never taken out, so it keeps the focus. */
function putBack({ section, stored, from }: Held): void {
  const parent = section.parentElement
  if (!parent) return
  for (const other of stored.slice(0, from)) if (other.parentElement === parent) parent.insertBefore(other, section)
  for (const other of stored.slice(from + 1).reverse()) if (other.parentElement === parent) parent.insertBefore(other, section.nextSibling)
}

const bringIntoView = (section: Element): void => section.scrollIntoView?.({ block: 'nearest' })

/** Whether the focus is on nothing, or on this section: a place the user has gone to since is not taken from them */
function mayTakeFocus(section: Element): boolean {
  const doc = section.ownerDocument
  const idle = (at: Element | null, also: Element | null): boolean => at === null || at === at.ownerDocument.body || at === also
  // in the window, the frame of the canvas having the focus says only that it is somewhere in the canvas
  const inWindow = document.activeElement
  const canvasFrame = (inWindow as HTMLIFrameElement | null)?.contentDocument === doc ? inWindow : section
  return idle(inWindow, canvasFrame) && idle(doc.activeElement, section)
}

export function useSectionKeys({ locale, editing, getPuck }: { locale: EditorLocale; editing: boolean; getPuck: ReturnType<typeof useGetPuck> }): {
  /** what a screen reader is told */
  said: string
  /** listens on the document of the canvas; every block on it may ask, one listener is set */
  listen: (doc: Document) => () => void
  /** the page changed under a section that is in the air: it goes back */
  cancel: () => void
} {
  const [said, setSaid] = useState('')
  const held = useRef<Held | null>(null)
  const documents = useRef(new Map<Document, { count: number; stop: () => void }>())
  /** the last press of Enter was on a section, so its repeats are for nothing that has the focus since */
  const enterOnSection = useRef(false)

  const end = (drop: boolean): void => {
    const now = held.current
    if (!now) return
    held.current = null
    const { id, section, stored, from, to } = now
    now.release()
    section.removeAttribute('data-dnd-dragging')
    section.style.removeProperty('pointer-events')
    putBack(now)
    const c = COPY[latest.current.locale]
    const at = getPuck().getSelectorForId(id)
    if (!drop || at?.index !== from) {
      setSaid(c.cancelled(c.at(from + 1, stored.length)))
      return
    }
    setSaid(c.dropped(c.at(to + 1, stored.length)))
    if (to === from) return
    const { dispatch, selectedItem } = getPuck()
    const chosen = selectedItem ? String(selectedItem.props.id) : null
    dispatch({ type: 'reorder', sourceIndex: from, destinationIndex: to, destinationZone: at.zone })
    // Puck keeps the selection on the place, not on the section that was there
    const selector = chosen ? getPuck().getSelectorForId(chosen) : undefined
    if (selector) dispatch({ type: 'setUi', ui: { itemSelector: selector }, recordHistory: false })
    const doc = section.ownerDocument
    setTimeout(() => {
      const moved = doc.querySelector<HTMLElement>(`[data-puck-component="${CSS.escape(id)}"]`)
      if (!moved || !mayTakeFocus(moved)) return
      moved.focus({ preventScroll: true })
      bringIntoView(moved)
    }, 120)
  }

  const pickUp = (section: HTMLElement): boolean => {
    const id = section.dataset.puckComponent ?? ''
    const { getSelectorForId, getItemById, getPermissions } = getPuck()
    const at = getSelectorForId(id)
    const item = at && getItemById(id)
    // the same rule as the toolbar's Up and Down
    if (!item || getPermissions({ item: item as never }).drag === false) return false
    const stored = [...(section.parentElement?.children ?? [])].filter(
      (element): element is HTMLElement => element.matches(SECTION) && !element.hasAttribute('data-dnd-placeholder'),
    )
    const from = stored.indexOf(section)
    if (from !== at.index) return false
    const away = (): void => end(false)
    const windows = [window, section.ownerDocument.defaultView].filter((view) => view !== null)
    for (const view of windows) view.addEventListener('pointerdown', away, true)
    section.addEventListener('focusout', away)
    held.current = {
      id,
      section,
      stored,
      from,
      to: from,
      release: () => {
        for (const view of windows) view.removeEventListener('pointerdown', away, true)
        section.removeEventListener('focusout', away)
      },
    }
    // Puck's own mark of a section that is being dragged, which gives it the same look
    section.setAttribute('data-dnd-dragging', '')
    // which would let a press on it fall through to what lies behind
    section.style.setProperty('pointer-events', 'auto', 'important')
    const c = COPY[latest.current.locale]
    setSaid(c.picked(c.at(from + 1, stored.length)))
    bringIntoView(section)
    return true
  }

  const move = (by: -1 | 1): void => {
    const now = held.current
    const parent = now?.section.parentElement
    if (!now || !parent) return
    const to = Math.min(Math.max(now.to + by, 0), now.stored.length - 1)
    if (to !== now.to) {
      const shown = [...parent.children].filter((element) => now.stored.includes(element as HTMLElement))
      const other = shown[to] as Element
      // the neighbour changes places, so the focused section stays where the focus is
      parent.insertBefore(other, by < 0 ? now.section.nextSibling : now.section)
      now.to = to
    }
    const c = COPY[latest.current.locale]
    setSaid(c.at(to + 1, now.stored.length))
    bringIntoView(now.section)
  }

  /** A held Enter does nothing more: it opens no settings after a drop, and presses no button it has led to */
  const onRepeat = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter') return
    const onSection = (event.target as Element).matches?.(SECTION) === true
    if (!event.repeat) enterOnSection.current = onSection
    else if (onSection || enterOnSection.current) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }

  const onKey = (event: KeyboardEvent): void => {
    if (!latest.current.editing) return
    const target = event.target as HTMLElement
    const take = (): void => {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    if (held.current) {
      if (event.key === 'Tab') return
      // no other key does anything to a section in the air: it is not deleted, and its settings stay closed
      take()
      const step = STEPS[event.key]
      if (step) move(step)
      else if (!event.repeat && (event.key === ' ' || event.key === 'Enter')) end(true)
      else if (event.key === 'Escape') end(false)
      return
    }
    // only a section that has the focus itself: not its words, a button or a dialog
    if (event.key !== ' ' || event.ctrlKey || event.metaKey || event.altKey || !target.matches?.(SECTION)) return
    if (event.repeat || pickUp(target)) take()
  }

  const latest = useRef({ locale, editing, onKey, onRepeat, end })
  latest.current = { locale, editing, onKey, onRepeat, end }

  // the settings that Enter leads to are in the window, outside the canvas
  useEffect(() => {
    const keydown = (event: KeyboardEvent): void => latest.current.onRepeat(event)
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [])

  const listen = useCallback((doc: Document) => {
    const view = doc.defaultView
    if (!view) return () => {}
    let entry = documents.current.get(doc)
    if (!entry) {
      const keydown = (event: Event): void => {
        if (view !== window) latest.current.onRepeat(event as KeyboardEvent)
        if (!event.defaultPrevented) latest.current.onKey(event as KeyboardEvent)
      }
      // on the window, so before Puck and before Enter opens the settings
      view.addEventListener('keydown', keydown, true)
      entry = { count: 0, stop: () => view.removeEventListener('keydown', keydown, true) }
      documents.current.set(doc, entry)
    }
    entry.count++
    return () => {
      entry.count--
      if (entry.count > 0) return
      entry.stop()
      documents.current.delete(doc)
    }
  }, [])

  const cancel = useCallback(() => latest.current.end(false), [])
  useEffect(() => {
    if (!editing) cancel()
  }, [editing, cancel])
  useEffect(() => cancel, [cancel])

  return { said, listen, cancel }
}
