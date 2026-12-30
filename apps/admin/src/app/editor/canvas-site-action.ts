'use server'
// Read after the editor is open, like the photo list: a slow read never holds up editing.
import type { CanvasSite } from '@/editor/storefront-block'
import { readCanvasSite } from '@/server/canvas-site'
import { requireSession } from '@/server/session'

export async function canvasSiteAction(locale: unknown): Promise<CanvasSite | null> {
  return readCanvasSite(await requireSession(), locale === 'en' ? 'en' : 'zh-CN')
}
