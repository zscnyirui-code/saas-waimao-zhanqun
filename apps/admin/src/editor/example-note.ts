// Says in the editor which blocks and fields still hold example text; what counts as one is the publish's own rule.
import type { SiteLocale } from '@platform/core'
import { exampleMarks } from '@platform/renderer/unfilled-examples'
import type { EditorLocale } from './fields.tsx'

export const EXAMPLE_NOTE: Record<EditorLocale, string> = {
  en: 'Example, not published until you change it',
  'zh-CN': '示例内容，修改后才会发布',
}

/** The mark for one block as the editor holds it, or nothing when it publishes as written */
export function exampleMarkOf(type: string, props: Record<string, unknown>, contentLocale: SiteLocale) {
  // what the canvas adds to a block when it draws it is not part of the block
  const { puck: _puck, editMode: _editMode, ...own } = props
  const page = { root: { props: {} }, content: [{ type, props: own }] }
  return exampleMarks(page as never, contentLocale).find((mark) => mark.id === String(own.id))
}
