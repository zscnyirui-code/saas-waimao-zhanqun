'use client'
// Which of the two editors the page shows: the easy one that fills the window, or the advanced one with every tool on the page.
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react'

export type EditorView = 'easy' | 'advanced'

interface EditorFrameState {
  view: EditorView
  /** null until the page is in the browser */
  wide: boolean | null
  setView: (view: EditorView) => void
}

const EditorFrameContext = createContext<EditorFrameState | null>(null)

/** null where the editor stands alone, such as in a test: then it is the advanced one */
export const useEditorFrame = (): EditorFrameState | null => useContext(EditorFrameContext)

/** The width from which the easy editor fills the window; a narrower screen gets the list with buttons. */
export const EASY_EDITOR_WIDTH = '(min-width: 1024px)'

export function EditorFrame({
  initialView,
  hasCanvas,
  closeLabel,
  children,
}: {
  initialView: EditorView
  /** false for a page that only says why it cannot be edited here */
  hasCanvas: boolean
  closeLabel: string
  children: ReactNode
}) {
  const [view, show] = useState<EditorView>(hasCanvas ? initialView : 'advanced')
  const [wide, setWide] = useState<boolean | null>(null)
  useEffect(() => setWide(window.matchMedia(EASY_EDITOR_WIDTH).matches), [])
  const state = useMemo<EditorFrameState>(
    () => ({
      view,
      wide,
      setView: (next) => {
        show(next)
        const address = new URL(window.location.href)
        if (next === 'advanced') address.searchParams.set('view', 'advanced')
        else address.searchParams.delete('view')
        window.history.replaceState(window.history.state, '', address)
      },
    }),
    [view, wide],
  )
  return (
    <EditorFrameContext.Provider value={state}>
      {hasCanvas ? null : (
        <a
          href="/site"
          className="ui-interactive mb-3 inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          onClick={(event) => {
            if (!window.opener) return
            event.preventDefault()
            window.close()
          }}
        >
          {closeLabel}
        </a>
      )}
      {children}
    </EditorFrameContext.Provider>
  )
}

/** What the advanced editor shows above the canvas. The easy one keeps it out of sight. */
export function EditorTools({ children }: { children: ReactNode }) {
  const frame = useEditorFrame()
  return (
    <div data-editor-tools="" hidden={frame?.view === 'easy' && frame.wide !== false}>
      {children}
    </div>
  )
}
