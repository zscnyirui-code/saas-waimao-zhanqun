'use client'
// Which of the two editors the page shows: the easy one that fills the window (>=768px with responsive vaul bottom sheets on
// 768px–1023px so tablets and split-screen laptops never hit a <1024px cliff), or the phone list editor (<768px).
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

/** Apple HIG Rule 4: lower full-editor threshold from 1024px to 768px; 768px–1023px uses vaul bottom sheets instead of dropping to SimpleMode. */
export const EASY_EDITOR_WIDTH = '(min-width: 768px)'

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
  useEffect(() => {
    const mql = window.matchMedia(EASY_EDITOR_WIDTH)
    setWide(mql.matches)
    const onChange = (event: MediaQueryListEvent) => setWide(event.matches)
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    return undefined
  }, [])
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
      <div data-editor-frame="" className="contents">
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
      </div>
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
