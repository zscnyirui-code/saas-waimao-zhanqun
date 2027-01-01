'use server'
// A link followed inside the editor's preview: the page behind it, from the same saved version. And whether the draft was
// stored only because Preview was pressed, which "Save draft" asks before it stores nothing new.
import { isSiteLocale, toAppError } from '@platform/core'
import { themeOverridesSchema } from '@platform/sitespec'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { draftState, savedPreviewPage } from '@/server/editor-saved-preview'
import { requireSession } from '@/server/session'

export type PreviewLinkResult = { ok: true; html: string } | { ok: false; reason: 'no_page' | 'failed' }

const input = z.object({
  pageId: z.guid(),
  version: z.number().int().positive(),
  locale: z.string().refine(isSiteLocale),
  overrides: themeOverridesSchema,
  address: z.string().max(500).startsWith('/'),
  add: z.string().max(200).optional(),
})

export async function previewLinkAction(raw: unknown): Promise<PreviewLinkResult> {
  const session = await requireSession()
  const parsed = input.safeParse(raw)
  if (!parsed.success) return { ok: false, reason: 'failed' }
  const { address, add, ...preview } = parsed.data
  try {
    const html = await savedPreviewPage(await getDb(), session, preview, address, add)
    return html === null ? { ok: false, reason: 'no_page' } : { ok: true, html }
  } catch (e) {
    console.error('[editor preview] a linked page could not be drawn:', toAppError(e).message)
    return { ok: false, reason: 'failed' }
  }
}

/**
 * 'kept' when the draft is still this version and clearing never takes it; 'preview' when only Preview stored it; 'other'
 * when the draft has moved on or cannot be told, so that the editor saves as usual.
 */
export async function draftStateAction(pageId: unknown, version: unknown): Promise<'kept' | 'preview' | 'other'> {
  const session = await requireSession()
  const parsed = z.object({ pageId: z.guid(), version: z.number().int().positive() }).safeParse({ pageId, version })
  if (!parsed.success) return 'other'
  try {
    return await draftState(await getDb(), session, parsed.data.pageId, parsed.data.version)
  } catch (e) {
    console.error('[editor] the kind of the draft could not be read:', toAppError(e).message)
    return 'other'
  }
}
