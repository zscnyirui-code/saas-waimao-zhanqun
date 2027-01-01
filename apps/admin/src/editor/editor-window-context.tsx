'use client'
// What the parts of the full-window editor share. The window (app/editor/editor-window.tsx) provides it around Puck, so it
// reaches what is drawn in the canvas too: React context follows Puck's portal into the canvas frame.
import { createContext, type ReactNode, useContext } from 'react'
import type { EditorLocale } from './fields.tsx'
import type { RefusedTexts } from './refused-text.ts'

/** The panels on the left. Only one is open at a time. */
export type EditorTool = 'add' | 'templates' | 'style' | 'motion'
export type EditorDevice = 'desktop' | 'phone'

/** Every part of the window gets these. */
export interface EditorPlaceProps {
  uiLocale: EditorLocale
  contentLocale: EditorLocale
  canEdit: boolean
  siteId: string | null
  pageId: string | null
  /** sections that may not be deleted or hidden, such as the inquiry form */
  requiredBlockIds: readonly string[]
}

/** Where the next section goes: after a section, at the top, or wherever suits it. */
export type InsertPlace = { afterId: string } | 'top' | 'sensible'

export interface EditorWindowState extends EditorPlaceProps {
  tool: EditorTool | null
  openTool: (tool: EditorTool | null) => void
  insertPlace: InsertPlace
  /** opens the library for one place in the page */
  openLibraryAt: (place: InsertPlace) => void
  device: EditorDevice
  /** saves the draft now; false when it could not be saved, and the window has already said why */
  saveNow: () => Promise<boolean>
  /** a short message to the user, such as "Section added" */
  notify: (message: string, tone?: 'success' | 'danger' | 'info') => void
  /** formatted texts that could not be stored (refused-text.ts) */
  refused?: RefusedTexts
}

const EditorWindowContext = createContext<EditorWindowState | null>(null)

export function EditorWindowProvider({ value, children }: { value: EditorWindowState; children: ReactNode }) {
  return <EditorWindowContext.Provider value={value}>{children}</EditorWindowContext.Provider>
}

/** null outside the full window, where the advanced editor shares some of the same parts */
export const useEditorWindow = (): EditorWindowState | null => useContext(EditorWindowContext)
