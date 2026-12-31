// The places in the easy editor that other files fill. Each part is a file of its own, loaded once the window shows it: the
// advanced editor and phones need none of them.
import type { Config, Overrides } from '@puckeditor/core'
import { type ComponentType, lazy, type ReactNode } from 'react'
import type { EditorPlaceProps } from '@/editor/editor-window-context'
import type { SiteRevision } from '@/server/site-saved-combinations'

interface WindowParts {
  /** the panel for adding a section */
  SectionLibrary: ComponentType<EditorPlaceProps>
  /** the plus button on the edge of a section */
  SectionPlus: ComponentType<{ sectionId: string }>
  /** stands around the canvas */
  CanvasClickEdit: ComponentType<EditorPlaceProps & { children: ReactNode }>
  /** the bar on the selected section */
  SectionToolbar: ComponentType<Parameters<NonNullable<Overrides<Config>['actionBar']>>[0]>
  /** the panel with templates; onApplied loads the page again */
  TemplateStart: ComponentType<EditorPlaceProps & { onApplied: () => void }>
  /** the panel with the site's motion */
  MotionPanel: ComponentType<EditorPlaceProps & { onSiteChange?: (revision: SiteRevision) => void }>
}

const library = () => import('@/editor/section-library')

export const WINDOW_PARTS: WindowParts = {
  SectionLibrary: lazy(async () => ({ default: (await library()).SectionAddPanel })),
  SectionPlus: lazy(async () => ({ default: (await library()).SectionPlus })),
  CanvasClickEdit: lazy(async () => ({ default: (await import('@/editor/canvas-click-edit')).CanvasClickEdit })),
  SectionToolbar: lazy(async () => ({ default: (await import('@/editor/section-toolbar')).SectionToolbar })),
  TemplateStart: lazy(async () => ({ default: (await import('./template-start')).TemplateStart })),
  MotionPanel: lazy(async () => ({ default: (await import('@/editor/motion-panel')).MotionPanel })),
}
