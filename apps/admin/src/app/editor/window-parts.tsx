// The places in the easy editor that other files fill: one line each once a part exists. A place without its part is left
// out of the window, or keeps what Puck shows there by itself.
import type { Config, Overrides } from '@puckeditor/core'
import type { ComponentType, ReactNode } from 'react'
import { CanvasClickEdit } from '@/editor/canvas-click-edit'
import type { EditorPlaceProps } from '@/editor/editor-window-context'
import { MotionPanel } from '@/editor/motion-panel'
import { SectionLibrary, SectionPlus } from '@/editor/section-library'
import { SectionToolbar } from '@/editor/section-toolbar'
import type { SiteRevision } from '@/server/site-saved-combinations'
import { TemplateStart } from './template-start'

interface WindowParts {
  /** the panel for adding a section */
  SectionLibrary?: ComponentType<EditorPlaceProps>
  /** the plus button on the edge of a section */
  SectionPlus?: ComponentType<{ sectionId: string }>
  /** stands around the canvas */
  CanvasClickEdit?: ComponentType<EditorPlaceProps & { children: ReactNode }>
  /** the bar on the selected section */
  SectionToolbar?: Overrides<Config>['actionBar']
  /** the panel with templates; onApplied loads the page again */
  TemplateStart?: ComponentType<EditorPlaceProps & { onApplied: () => void }>
  /** the panel with the site's motion */
  MotionPanel?: ComponentType<EditorPlaceProps & { onSiteChange?: (revision: SiteRevision) => void }>
}

export const WINDOW_PARTS: WindowParts = { SectionLibrary, SectionPlus, CanvasClickEdit, SectionToolbar, TemplateStart, MotionPanel }
