'use server'
// The product and category pickers of the page editor. Read after the editor is open, like its photos.
import { isSiteLocale } from '@platform/core'
import type { EditorCatalogChoices } from '@/editor/catalog-choices'
import { getDb } from '@/server/db'
import { listEditorCatalogChoices } from '@/server/editor-catalog-choices'
import { requireSession } from '@/server/session'

/** null: the lists could not be read. */
export async function editorCatalogChoicesAction(locale: unknown): Promise<EditorCatalogChoices | null> {
  const session = await requireSession()
  try {
    return await listEditorCatalogChoices(await getDb(), session, isSiteLocale(locale) ? locale : 'en')
  } catch {
    return null
  }
}
