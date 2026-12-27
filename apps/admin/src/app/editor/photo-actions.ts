'use server'
// C3-03: the photos the page editor offers. Read after the editor is open, so a slow or failed list never holds up editing.
import { isSiteLocale } from '@platform/core'
import type { EditorMediaAsset } from '@/editor/factual-photo-guard'
import { getDb } from '@/server/db'
import { listEditorPhotos } from '@/server/merchant-assets'
import { requireSession } from '@/server/session'

/** null: the list could not be read. */
export async function editorPhotosAction(locale: unknown): Promise<EditorMediaAsset[] | null> {
  const session = await requireSession()
  try {
    return await listEditorPhotos(await getDb(), session, isSiteLocale(locale) ? locale : 'en')
  } catch {
    return null
  }
}
